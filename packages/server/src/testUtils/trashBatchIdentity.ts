import {expect} from 'vitest';
import {emptyPageSnapshot} from '@book.dev/sdk';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {runMigrations} from '../migrations';
import {createBarrier, withQueryBarrier} from './concurrency';
export const batchMigration = '0032_trash_batch_identity';
const stamp = '2001-01-01T00:00:00.000Z';
export async function legacyBatchIdentity(db: Db): Promise<void> {
  const store = new PageStore(db);
  const page = (parentId?: string) => store.upsertPage({data: emptyPageSnapshot(), parentId});
  const root = await page(), child = await page(root.id), grandchild = await page(child.id), unrelated = await page();
  const host = await page(), database = await store.createDatabase({pageId: host.id});
  const row = await store.createRow(database.id), earlier = await store.createRow(database.id), nested = await page(row.id);
  const nestedRow = await store.createRow((await store.createDatabase({pageId: nested.id})).id);
  const a = await page(), b = await page(a.id);
  await db.query('UPDATE pages SET parent_id = $1 WHERE id = $2', [b.id, a.id]);
  // An actual pre-upgrade schema, not merely current rows with an injected stamp.
  await db.query('ALTER TABLE pages DROP COLUMN trash_batch_id');
  await db.query('DELETE FROM _migrations WHERE name = $1', [batchMigration]);
  await db.query('UPDATE pages SET deleted_at = $1', [stamp]);
  await db.query('UPDATE pages SET deleted_at = \'2000-01-01\' WHERE id = $1', [earlier.id]);
  const stamps = await db.query('SELECT id, deleted_at FROM pages ORDER BY id');
  await runMigrations(db);
  const rows = await db.query<{id: string; trash_batch_id: string}>('SELECT id, trash_batch_id FROM pages ORDER BY id');
  const batches = new Map(rows.map(r => [r.id, r.trash_batch_id]));
  for (const group of [[root.id, child.id, grandchild.id], [host.id, row.id, nested.id, nestedRow.id], [unrelated.id], [earlier.id], [a.id, b.id]]) {
    expect(new Set(group.map(id => batches.get(id))).size).toBe(1);
  }
  expect(new Set(rows.map(r => r.trash_batch_id)).size).toBe(5);
  expect(rows.every(r => /^[0-9a-f-]{36}$/.test(r.trash_batch_id))).toBe(true);
  expect(await db.query('SELECT id, deleted_at FROM pages ORDER BY id')).toEqual(stamps);
  await runMigrations(db);
  await db.query('DELETE FROM _migrations WHERE name = $1', [batchMigration]);
  await runMigrations(db); // Reapplying the migration never replaces known UUIDs.
  expect(await db.query('SELECT id, trash_batch_id FROM pages ORDER BY id')).toEqual(rows);
  const fresh = new PageStore(db);
  await fresh.restorePage(root.id);
  expect(await fresh.getPage(child.id)).not.toBeNull(); // Deliberate legacy ambiguity.
  expect(await fresh.getPage(unrelated.id)).toBeNull();
  await fresh.restorePage(host.id);
  expect(await fresh.getPage(nestedRow.id)).not.toBeNull();
  expect(await fresh.getPage(earlier.id)).toBeNull();
  expect(await fresh.purgePage(unrelated.id)).toBe(true);
  expect(await fresh.restorePage(a.id)).not.toBeNull();
  expect(await fresh.getPage(b.id)).not.toBeNull();
}

async function until(check: () => Promise<boolean>, label: string) {
  const end = Date.now() + 10000;
  while (!await check()) {if (Date.now() > end) throw new Error(`Timeout: ${label}`); await new Promise(r => setTimeout(r, 5));}
}
export async function forcedTrashRace(db: Db, peers: Db[], childFirst: boolean, database: boolean, postgres = false): Promise<void> {
  const store = new PageStore(db);
  const root = await store.upsertPage({data: emptyPageSnapshot()});
  const child = database ? await store.createRow((await store.createDatabase({pageId: root.id})).id)
    : await store.upsertPage({parentId: root.id, data: emptyPageSnapshot()});
  const grandchild = await store.upsertPage({parentId: child.id, data: emptyPageSnapshot()});
  const barrier = createBarrier(2), faults: unknown[] = [];
  let requested = false, returned = false, secondFinished = false;
  const force = (inner: Db, second: boolean, outer = true): Db => ({
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> => {
      if (second && outer) requested = true;
      const rows = await inner.query<T>(sql.replace('deleted_at = now()', `deleted_at = '${stamp}'::timestamptz`), params);
      if (second && outer) returned = true;
      return rows;
    },
    begin: (fn, options) => {if (second && outer) requested = true; return inner.begin(tx => fn(force(tx, second, false)), options);},
    close: () => inner.close(),
  });
  let held = false;
  const firstDb = withQueryBarrier(force(peers[0], false), {barrier, harnessFaults: faults, rendezvous: 'after-query', rendezvousTimeoutMs: 15000,
    matches: sql => {if (held || !sql.startsWith('UPDATE pages SET deleted_at = now()')) return false; held = true; return true;},
  });
  const secondDb = force(peers[1], true);
  const pid = postgres ? (await peers[1].query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid : 0;
  const trash = async (writer: Db, id: string) => {
    try {return await new PageStore(writer).deletePage(id) ? 204 : 404;}
    catch (error) {if ((error as {code?: string}).code === 'page-trashed') return 409; throw error;}
  };
  const first = trash(firstDb, childFirst ? child.id : root.id);
  let second: Promise<number> | undefined;
  try {
    await until(async () => barrier.arrived === 1, 'first trash stamped, not committed');
    second = trash(secondDb, childFirst ? root.id : child.id).finally(() => {secondFinished = true;});
    if (postgres) {
      await until(async () => secondFinished || (await db.query<{n: number}>('SELECT cardinality(pg_blocking_pids($1)) AS n', [pid]))[0].n > 0, 'competing trash waits for a lock');
      expect(secondFinished).toBe(false);
    } else {
      await until(async () => requested, 'competing trash queued on PGlite mutex');
      expect(returned).toBe(false); expect(secondFinished).toBe(false);
    }
  } finally {
    while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();
    await Promise.allSettled([first, ...(second ? [second] : [])]);
  }
  expect(await first).toBe(204); expect(await second).toBe(childFirst ? 204 : 409);
  expect(faults).toEqual([]);
  const rows = await db.query<{id: string; trash_batch_id: string; stamp: string}>('SELECT id, trash_batch_id, deleted_at::text AS stamp FROM pages WHERE id = ANY($1) ORDER BY id', [[root.id, child.id, grandchild.id]]);
  expect(new Set(rows.map(r => r.stamp)).size).toBe(1);
  expect(new Set(rows.map(r => r.trash_batch_id)).size).toBe(childFirst ? 2 : 1);
  const fresh = new PageStore(db);
  await fresh.restorePage(root.id);
  expect(Boolean(await fresh.getPage(child.id))).toBe(!childFirst);
  expect(Boolean(await fresh.getPage(grandchild.id))).toBe(!childFirst);
  if (childFirst) await fresh.restorePage(child.id);
  expect(await fresh.getPage(grandchild.id)).not.toBeNull();
  expect(await db.query('SELECT id FROM pages WHERE id = ANY($1) AND trash_batch_id IS NOT NULL', [[root.id, child.id, grandchild.id]])).toEqual([]);
}
