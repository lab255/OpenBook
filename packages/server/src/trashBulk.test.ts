import {afterAll, beforeAll, expect, test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {emptyPageSnapshot} from '@book.dev/sdk';
let db: PgliteDb;
let store: PageStore;
beforeAll(async () => {db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate();});
afterAll(async () => {await db.close();});
test('bulk purge uses one transaction, counts pages and preserves an entire blocked root', async () => {
  const blocked = await store.upsertPage({data: emptyPageSnapshot(), name: 'Blocked'});
  const live = await store.upsertPage({parentId: blocked.id, data: emptyPageSnapshot()});
  const kept = await store.upsertPage({parentId: blocked.id, data: emptyPageSnapshot()});
  await store.deletePage(blocked.id);
  await db.query('UPDATE pages SET deleted_at = NULL WHERE id = $1', [live.id]);
  const root = await store.upsertPage({data: emptyPageSnapshot()});
  await store.upsertPage({parentId: root.id, data: emptyPageSnapshot()});
  await store.deletePage(root.id);
  for (let i = 0; i < 5; i++) {const p = await store.upsertPage({data: emptyPageSnapshot()}); await store.deletePage(p.id);}
  let transactions = 0;
  const bulk = new PageStore({query: db.query.bind(db), close: db.close.bind(db), begin: fn => {transactions++; return db.begin(fn);}});
  const result = await bulk.purgeTrash();
  expect(transactions).toBe(1);
  expect(result.purged).toBe(7);
  expect(result.blocked).toEqual([{id: blocked.id, name: 'Blocked'}]);
  expect(await db.query('SELECT id FROM pages WHERE id = ANY($1)', [[blocked.id, live.id, kept.id]])).toHaveLength(3);
  await new PageStore(db).restorePage(blocked.id);
  expect(await new PageStore(db).getPage(kept.id)).not.toBeNull();
});

test('a trashed parent cycle is listed and recoverable without permitting ordinary dependent restore', async () => {
  const a = await store.upsertPage({data: emptyPageSnapshot()});
  const b = await store.upsertPage({parentId: a.id, data: emptyPageSnapshot()});
  await store.deletePage(a.id);
  await db.query('UPDATE pages SET parent_id = $1 WHERE id = $2', [b.id, a.id]);
  const ids = (await store.listTrash()).map(p => p.id);
  expect(ids.some(id => id === a.id || id === b.id)).toBe(true);
  const listed = ids.find(id => id === a.id || id === b.id)!;
  expect(await store.restorePage(listed)).not.toBeNull();
  const fresh = new PageStore(db);
  expect(await fresh.getPage(a.id)).not.toBeNull();
  expect(await fresh.getPage(b.id)).not.toBeNull();
});

for (const size of [2000, 10000, 30000]) test(`${size} separate roots purge in at most 5x main, with a fixed ceiling`, async () => {
  // A new, isolated store so unrelated blocked fixtures are not in the timing.
  const perf = await PgliteDb.create('memory://');
  try {
    const pages = new PageStore(perf); await pages.migrate();
    const seed = async () => {await perf.query('INSERT INTO pages (id, deleted_at) SELECT gen_random_uuid(), now() FROM generate_series(1, $1)', [size]); await perf.query('ANALYZE pages');};
    await seed();
    let start = performance.now();
    expect(await perf.query('DELETE FROM pages WHERE deleted_at IS NOT NULL RETURNING id')).toHaveLength(size);
    const main = performance.now() - start;
    await seed(); start = performance.now();
    expect((await pages.purgeTrash()).purged).toBe(size);
    const ms = performance.now() - start;
    process.stdout.write(`Separate roots ${size}: main ${main.toFixed(1)}ms; current ${ms.toFixed(1)}ms\n`);
    expect(ms).toBeLessThan(main * 5);
    // Recorded CI maxima across three runs: 342.89/1302.8/3715.4 ms.
    // Keep 2x headroom; the independent 5x same-run baseline above remains.
    expect(ms).toBeLessThan(({2000:343,10000:1303,30000:3716}[size] ?? 0) * 2);
    expect(await perf.query('SELECT id FROM pages')).toEqual([]);
  } finally {await perf.close();}
}, 120000);

test('bulk purge preserves overlapping roots when either contains a live page', async () => {
  const host = await store.upsertPage({data: emptyPageSnapshot()});
  const parent = await store.upsertPage({data: emptyPageSnapshot()});
  const database = await store.createDatabase({pageId: host.id});
  const row = await store.createRow(database.id);
  const live = await store.upsertPage({parentId: parent.id, data: emptyPageSnapshot()});
  await store.deletePage(host.id);
  await store.deletePage(parent.id);
  // Legacy data can give a database row a second containment edge.
  await db.query('UPDATE pages SET parent_id = $1 WHERE id = $2', [parent.id, row.id]);
  await db.query('UPDATE pages SET deleted_at = NULL WHERE id = $1', [live.id]);
  const result = await store.purgeTrash();
  expect(result.blocked.map(p => p.id)).toEqual(expect.arrayContaining([host.id, parent.id]));
  expect(await db.query('SELECT id FROM pages WHERE id = ANY($1)', [[host.id, parent.id, row.id, live.id]])).toHaveLength(4);
  await new PageStore(db).restorePage(parent.id);
  await new PageStore(db).restorePage(host.id);
  expect(await new PageStore(db).getPage(row.id)).not.toBeNull();
});
