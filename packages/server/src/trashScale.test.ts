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
beforeAll(async () => {
  db = await PgliteDb.create('memory://');
  store = new PageStore(db);
  await store.migrate();
  await db.query('INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1, 3000)');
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
// Absolute latency ceiling, independent of machine-specific ratios. These are
// store operations: HTTP adds serialization and per-dependent event delivery.
for (const operation of ['trash', 'list', 'restore', 'purge', 'sweep', 'migration'] as const) {
  test(`AA1 ${operation}: 10,000 rows + 3,000 plain pages after ANALYZE, under 500ms`, async () => {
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
    expect(ms).toBeLessThan(500);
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
