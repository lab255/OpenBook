import type {Db} from './dbCore';
import {afterAll, beforeAll, expect, test} from 'vitest';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';
import {PageStore} from './store';
import {LocalDataClient} from './localClient';
let f: AccessFixture;
beforeAll(async () => {f = await accessFixture();});
afterAll(async () => {await f.close();});
async function tree() {
  const host = await f.page();
  const database = await f.store.createDatabase({pageId: host.id});
  const row = await f.store.createRow(database.id);
  const child = await f.store.upsertPage({parentId: row.id, data: snapshot});
  const nested = await f.store.createDatabase({pageId: child.id});
  const nestedRow = await f.store.createRow(nested.id);
  const leaf = await f.store.upsertPage({parentId: nestedRow.id, data: snapshot});
  return {host, database, row, child, nested, nestedRow, leaf};
}
for (const operation of ['save', 'rename', 'comment', 'trash', 'nested-database'] as const) {
  test(`W1 transitive row/host/parent ancestry refuses ${operation}`, async () => {
    const t = await tree();
    await f.store.deletePage(t.host.id);
    await f.db.query('UPDATE pages SET deleted_at = NULL WHERE id = ANY($1)', [await f.store.dependentPageIds(t.child.id)]); // legacy independently restored subtree
    expect(await f.store.getPage(t.leaf.id)).not.toBeNull();
    const fresh = new PageStore(f.db);
    const before = await f.db.query('SELECT * FROM pages ORDER BY id');
    const writes = {
      save: () => fresh.upsertPage({id: t.leaf.id, data: snapshot}),
      rename: () => fresh.renamePage(t.leaf.id, 'late'),
      comment: () => fresh.createComment({pageId: t.leaf.id, authorName: 'late', body: []}),
      trash: () => fresh.deletePage(t.leaf.id),
      'nested-database': () => fresh.updateDatabase(t.nested.id, {name: 'late'}),
    };
    await expect(writes[operation]()).rejects.toThrow('page is in trash');
    expect(await f.db.query('SELECT * FROM pages ORDER BY id')).toEqual(before);
  });
}
for (const operation of ['purgePage', 'emptyTrash', 'purgeExpired'] as const) {
  test(`W1 ${operation} cannot cascade into unstamped rows or sub-pages`, async () => {
    const t = await tree();
    await f.store.deletePage(t.host.id);
    await f.db.query('UPDATE pages SET deleted_at = NULL WHERE id = $1', [t.leaf.id]); // legacy live cascade target
    if (operation === 'purgePage') await expect(f.store.purgePage(t.host.id)).rejects.toMatchObject({code: 'trash-blocked', reason: 'live-descendant'});
    else if (operation === 'emptyTrash') await f.store.emptyTrash();
    else await f.store.purgeExpired(0);
    expect(await new PageStore(f.db).getPage(t.leaf.id)).not.toBeNull();
    expect(await f.store.getDatabase(t.database.id)).not.toBeNull();
  });
}
test('W4 relay admission uses a plain read without transaction or row locks', async () => {
  const t = await tree();
  const queries: string[] = [];
  const store = new PageStore({...f.db, query: async (sql: string, params?: unknown[]) => {queries.push(sql); return f.db.query(sql, params);}, begin: async () => {throw new Error('relay transaction');}} as never);
  await store.assertPageWritable(t.leaf.id);
  expect(queries.join(' ')).not.toMatch(/FOR\s+(UPDATE|KEY SHARE)/);
  await f.store.deletePage(t.host.id);
  await expect(store.assertPageWritable(t.leaf.id)).rejects.toThrow('page is in trash');
});
test('W8 local upload refusal leaves neither reference nor orphan blob', async () => {
  const page = await f.page();
  await f.store.deletePage(page.id);
  const before = await f.db.query('SELECT * FROM assets');
  await expect(new LocalDataClient(f.store).putAsset(new Uint8Array([96, 97, 98]), 'image/png', page.id)).rejects.toThrow();
  expect(await f.db.query('SELECT * FROM assets')).toEqual(before);
});
test('W3 HTTP trash/restore notifies nested row descendants', async () => {
  const t = await tree();
  const events: string[] = [];
  const unsubscribe = f.hub.subscribePage(t.leaf.id, event => {events.push(event.type);});
  try {
    const app = f.app();
    expect((await app.request(`/api/pages/${t.host.id}`, {method: 'DELETE', headers: f.headers.owner})).status).toBe(204);
    expect(events).toContain('deleted');
    expect((await app.request(`/api/pages/${t.host.id}/restore`, {method: 'POST', headers: f.headers.owner})).status).toBe(200);
    expect(events).toContain('page');
  } finally {unsubscribe();}
});
test('W6 comments pin page liveness with KEY SHARE, without an UPDATE lock', async () => {
  const page = await f.page();
  const queries: string[] = [];
  const wrap = (db: Db): Db => ({...db,
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {queries.push(sql); return db.query<T>(sql, params);},
    begin: fn => db.begin(tx => fn(wrap(tx))),
  });
  await new PageStore(wrap(f.db)).createComment({pageId: page.id, authorName: 'writer', body: []});
  expect(queries.some(sql => sql.includes('FOR KEY SHARE'))).toBe(true);
  expect(queries.some(sql => sql.includes('FOR UPDATE'))).toBe(false);
});
test('W7 effect snapshot detects a refused route that nevertheless writes ACL rows', async () => {
  const {trashEffects} = await import('./testUtils/trashEffects');
  const {PageTrashedError} = await import('@book.dev/sdk');
  const page = await f.page();
  await f.store.deletePage(page.id);
  const original = f.store.setPageVisibility.bind(f.store);
  f.store.setPageVisibility = async () => {
    await f.db.query('UPDATE page_acl SET level = \'write\' WHERE page_id = $1', [page.id]);
    throw new PageTrashedError();
  };
  try {
    const before = await trashEffects(f.db);
    const response = await f.app().request(`/api/pages/${page.id}/visibility`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...f.headers.owner}, body: JSON.stringify({visibility: 'public'})});
    expect(response.status).toBe(409);
    const after = await trashEffects(f.db);
    expect(after.pages).toEqual(before.pages); // the former pages-only sweep misses this mutation
    expect(() => expect(after).toEqual(before)).toThrow();
  } finally {f.store.setPageVisibility = original;}
});
test('W1 host trash/restore preserves prior trash, then a fully stamped host can be purged', async () => {
  const t = await tree();
  const prior = await f.store.createRow(t.database.id, {name: 'previously trashed'});
  await f.store.deletePage(prior.id);
  // Distinct batches: timestamp-collision semantics remain the separate existing W4 finding.
  await f.db.query('UPDATE pages SET deleted_at = \'2000-01-01\' WHERE id = $1', [prior.id]);
  await f.store.deletePage(t.host.id);
  expect(await f.store.getPage(t.leaf.id)).toBeNull();
  await f.store.restorePage(t.host.id);
  const fresh = new PageStore(f.db);
  expect(await fresh.getPage(t.leaf.id)).not.toBeNull();
  expect(await fresh.getPage(prior.id)).toBeNull();
  await fresh.deletePage(t.host.id);
  expect(await fresh.purgePage(t.host.id)).toBe(true);
  expect(await f.db.query('SELECT id FROM pages WHERE id = ANY($1)', [[t.row.id, t.child.id, t.nestedRow.id, t.leaf.id, prior.id]])).toEqual([]);
  expect(await fresh.getDatabase(t.database.id)).toBeNull();
});
test('W3 local trash/restore notifies nested row descendants', async () => {
  const t = await tree();
  const local = new LocalDataClient(f.store, f.hub);
  const events: string[] = [];
  const unsubscribe = f.hub.subscribePage(t.leaf.id, event => {events.push(event.type);});
  try {await local.deletePage(t.host.id); await local.restorePage(t.host.id); expect(events).toEqual(['deleted', 'page']);}
  finally {unsubscribe();}
});
