import {afterAll, beforeAll, expect, test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {createApp} from './app';
import {CLIENT_HEADER} from '@book.dev/sdk';
import {runMigrations} from './migrations';
import {checkTrashPlan} from './testUtils/trashPlan';
let db: PgliteDb;
let store: PageStore;
let host: string;
let database: string;
let latencyBound: number;
beforeAll(async () => {
  db = await PgliteDb.create('memory://');
  store = new PageStore(db);
  await store.migrate();
  await db.query('INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1, 3000)');
  latencyBound = Math.min(1000, 5 * await mainSubtreeReference());
  process.stdout.write(`AA1 latency bound: ${latencyBound.toFixed(1)}ms (5x main subtree reference, capped at 1000ms; target 500ms)\n`);
});
afterAll(async () => {await db.close();});
async function seed() {
  await db.query('DELETE FROM pages WHERE database_id IS NOT NULL');
  await db.query('DELETE FROM databases');
  if (host) await db.query('DELETE FROM pages WHERE id = $1', [host]);
  [{id: host}] = await db.query<{id: string}>('INSERT INTO pages (id) VALUES (gen_random_uuid()) RETURNING id');
  [{id: database}] = await db.query<{id: string}>(`INSERT INTO databases (id, page_id, schema) VALUES (gen_random_uuid(), $1,
    '{"properties":[],"views":[],"autoExpiry":{"enabled":true,"days":1,"basis":"created"}}') RETURNING id`, [host]);
  await db.query(`INSERT INTO pages (id, database_id, created_at)
    SELECT gen_random_uuid(), $1, '2000-01-01'::timestamptz FROM generate_series(1, 10000)`, [database]);
  await db.query('ANALYZE pages');
  await db.query('ANALYZE databases');
}
// Normalize bulk storage cost to main on the same runner. The local target is
// 500ms; the hard bound is 5x main's equal-sized subtree trash, at most 1000ms.
// Page notifications are excluded; the list case includes the HTTP route.
for (const operation of ['trash', 'list', 'restore', 'purge', 'sweep', 'migration'] as const) {
  test(`AA1 ${operation}: 10,000 rows + 3,000 plain pages after ANALYZE, within calibrated bound`, async () => {
    await seed();
    if (['list', 'restore', 'purge'].includes(operation)) await db.query('UPDATE pages SET deleted_at = now() WHERE id = $1 OR database_id = $2', [host, database]);
    if (operation === 'migration') {
      await db.query('UPDATE pages SET deleted_at = now() WHERE id = $1', [host]);
      await db.query('DELETE FROM _migrations WHERE name = \'0031_trash_dependency_batches\'');
    }
    const start = performance.now();
    if (operation === 'trash') expect(await store.deletePage(host)).toBe(true);
    if (operation === 'list') {
      const response = await createApp(store).request('/api/trash', {headers: {[CLIENT_HEADER]: '1'}});
      expect(response.status).toBe(200);
      expect((await response.json()).map((p: {id: string}) => p.id)).toEqual([host]);
    }
    if (operation === 'restore') expect(await store.restorePage(host)).not.toBeNull();
    if (operation === 'purge') expect(await store.purgePage(host)).toBe(true);
    if (operation === 'sweep') expect(await store.sweepExpiredRows()).toBe(10000);
    if (operation === 'migration') await runMigrations(db);
    const ms = performance.now() - start;
    process.stdout.write(`AA1 ${operation}: ${ms.toFixed(1)}ms\n`);
    expect(ms).toBeLessThan(latencyBound);
    const counts = await db.query<{n: number; live: number}>('SELECT count(*)::int n, count(*) FILTER (WHERE deleted_at IS NULL)::int live FROM pages WHERE database_id = $1', [database]);
    expect(counts[0]).toEqual({n: operation === 'purge' ? 0 : 10000, live: operation === 'restore' ? 10000 : 0});
  }, 90000);
}

test('AA1 indexed recursive expansion and required indexes after ANALYZE', async () => {
  // Match the real-Postgres fixture exactly, without prior benchmark databases
  // changing cardinalities and making a one-time cached hash scan preferable.
  const planDb = await PgliteDb.create('memory://');
  try {
    await new PageStore(planDb).migrate();
    await checkTrashPlan(planDb);
  } finally {await planDb.close();}
});

/** Main's unchanged parent-only trash SQL, on an equal-sized plain subtree.
 * This normalizes storage/CPU speed, not the old database-host semantics that
 * avoided writing its rows entirely. Never benchmark the implementation under test. */
async function mainSubtreeReference(): Promise<number> {
  const reference = await PgliteDb.create('memory://');
  try {
    await new PageStore(reference).migrate();
    const [{id}] = await reference.query<{id: string}>('INSERT INTO pages (id) VALUES (gen_random_uuid()) RETURNING id');
    await reference.query('INSERT INTO pages (id, parent_id) SELECT gen_random_uuid(), $1 FROM generate_series(1, 10000)', [id]);
    await reference.query('INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1, 3000)');
    await reference.query('ANALYZE pages');
    const start = performance.now();
    const rows = await reference.query(`WITH RECURSIVE subtree AS (
      SELECT id FROM pages WHERE id = $1
      UNION ALL SELECT p.id FROM pages p JOIN subtree s ON p.parent_id = s.id
    ) UPDATE pages SET deleted_at = now()
      WHERE id IN (SELECT id FROM subtree) AND deleted_at IS NULL RETURNING id`, [id]);
    const elapsed = performance.now() - start;
    expect(rows).toHaveLength(10001);
    process.stdout.write(`AA1 main 10,000-page subtree reference: ${elapsed.toFixed(1)}ms\n`);
    return elapsed;
  } finally {await reference.close();}
}
