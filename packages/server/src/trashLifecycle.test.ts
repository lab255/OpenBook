import {afterAll, beforeAll, expect, test} from 'vitest';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';
import {legacyTrash} from './testUtils/legacyTrash';
import {PageStore} from './store';
let f: AccessFixture;
beforeAll(async () => {f = await accessFixture();});
afterAll(async () => {await f.close();});
async function tree() {
  const host = await f.page();
  const database = await f.store.createDatabase({pageId: host.id});
  const rows = await Promise.all([1, 2, 3].map(() => f.store.createRow(database.id)));
  const child = await f.store.upsertPage({parentId: rows[0]!.id, data: snapshot});
  return {host, database, rows, child};
}
test('Z1 only a trash root is listed; dependent rows and sub-pages cannot be restored or purged alone', async () => {
  const t = await tree();
  await f.store.deletePage(t.host.id);
  const listed = (await f.store.listTrash()).map(p => p.id);
  expect(listed).toContain(t.host.id);
  for (const id of [...t.rows.map(r => r.id), t.child.id]) {
    expect(listed).not.toContain(id);
    await expect(f.store.restorePage(id)).rejects.toMatchObject({code: 'trash-blocked'});
    await expect(f.store.purgePage(id)).rejects.toMatchObject({code: 'trash-blocked'});
  }
});
for (const action of ['restore', 'purge', 'repeat'] as const) {
  test(`Z2 legacy host migration is idempotent and supports ${action}`, () => legacyTrash(f.db, action));
}
test('Z2 repeat delete never stamps live dependents of an already trashed root', async () => {
  const t = await tree();
  await f.db.query('UPDATE pages SET deleted_at = \'2001-01-01\' WHERE id = $1', [t.host.id]);
  const before = await f.db.query('SELECT * FROM pages ORDER BY id');
  expect(await f.store.deletePage(t.host.id)).toBe(false);
  const response = await f.app().request(`/api/pages/${t.host.id}`, {method: 'DELETE', headers: f.headers.owner});
  expect(response.status).toBe(404);
  expect(await f.db.query('SELECT * FROM pages ORDER BY id')).toEqual(before);
});
for (const method of ['emptyTrash', 'purgeExpired'] as const) {
  test(`Z3 ${method} keeps every member of a blocked root`, async () => {
    const t = await tree();
    await f.store.deletePage(t.host.id);
    // Legacy independently restored descendant; new restore entry points refuse this state.
    await f.db.query('UPDATE pages SET deleted_at = NULL WHERE id = $1', [t.child.id]);
    const ids = await f.store.dependentPageIds(t.host.id);
    const before = await f.db.query('SELECT * FROM pages WHERE id = ANY($1) ORDER BY id', [ids]);
    if (method === 'emptyTrash') await f.store.emptyTrash(); else await f.store.purgeExpired(0);
    expect(await f.db.query('SELECT * FROM pages WHERE id = ANY($1) ORDER BY id', [ids])).toEqual(before);
    await new PageStore(f.db).restorePage(t.host.id);
    expect(await f.store.listRows(t.database.id)).toHaveLength(3);
  });
}
test('Z3 refused purge explains the live descendant, without calling it missing', async () => {
  const t = await tree();
  await f.store.deletePage(t.host.id);
  await f.db.query('UPDATE pages SET deleted_at = NULL WHERE id = $1', [t.child.id]);
  const response = await f.app().request(`/api/trash/${t.host.id}`, {method: 'DELETE', headers: f.headers.owner});
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({code: 'trash-blocked', reason: 'live-descendant'});
});
for (const path of ['single', 'all'] as const) {
  test(`Z4 real route ${path} successfully purges a fully trashed root`, async () => {
    const t = await tree();
    await f.store.deletePage(t.host.id);
    const response = await f.app().request(path === 'single' ? `/api/trash/${t.host.id}` : '/api/trash', {method: 'DELETE', headers: f.headers.owner});
    expect(response.status).toBe(path === 'single' ? 204 : 200);
    expect(await f.db.query('SELECT id FROM pages WHERE id = $1 OR database_id = $2', [t.host.id, t.database.id])).toEqual([]);
  });
}

test('Z5 restore retries a transaction deadlock', async () => {
  const t = await tree();
  await f.store.deletePage(t.host.id);
  let attempts = 0;
  const retryStore = new PageStore({...f.db, close: f.db.close.bind(f.db), query: f.db.query.bind(f.db), begin: async fn => {
    if (++attempts === 1) throw Object.assign(new Error('deadlock'), {code: '40P01'});
    return f.db.begin(fn);
  }});
  expect(await retryStore.restorePage(t.host.id)).not.toBeNull();
  expect(attempts).toBe(2);
});

test('Z5 five expired rows use one trash transaction', async () => {
  const host = await f.page();
  const database = await f.store.createDatabase({pageId: host.id, schema: {properties: [], views: [], autoExpiry: {enabled: true, days: 1, basis: 'created'}}});
  for (let i = 0; i < 5; i++) await f.store.createRow(database.id);
  await f.db.query('UPDATE pages SET created_at = \'2000-01-01\' WHERE database_id = $1', [database.id]);
  let transactions = 0;
  const batch = new PageStore({...f.db, close: f.db.close.bind(f.db), query: f.db.query.bind(f.db), begin: fn => {transactions++; return f.db.begin(fn);}});
  expect(await batch.sweepExpiredRows()).toBe(5);
  expect(transactions).toBe(1);
  expect(await new PageStore(f.db).listRows(database.id)).toEqual([]);
});

test('Z5 restore notifications read all dependents in a batch', async () => {
  const t = await tree();
  await f.store.deletePage(t.host.id);
  const {vi} = await import('vitest');
  const reads = vi.spyOn(f.store, 'getPage');
  try {
    const response = await f.app().request(`/api/pages/${t.host.id}/restore`, {method: 'POST', headers: f.headers.owner});
    expect(response.status).toBe(200);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(2);
  } finally {reads.mockRestore();}
});

test('AA2 an empty expiry set takes no page UPDATE locks', async () => {
  const host = await f.page();
  const database = await f.store.createDatabase({pageId: host.id, schema: {properties: [], views: [], autoExpiry: {enabled: true, days: 1, basis: 'created'}}});
  await f.store.createRow(database.id);
  const locks: string[] = [];
  const {PageStore} = await import('./store');
  const store = new PageStore({close: f.db.close.bind(f.db), query: f.db.query.bind(f.db), begin: fn => f.db.begin(tx => fn({...tx,
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {if (sql.includes('FOR UPDATE')) locks.push(sql); return tx.query<T>(sql, params);},
  }))});
  await store.sweepExpiredRows();
  expect(locks).toEqual([]);
});

test('AA3 bulk purge identifies blocked roots and single purge identifies the live page', async () => {
  const t = await tree();
  await f.store.renamePage(t.child.id, 'Live child');
  await f.store.deletePage(t.host.id);
  await f.db.query('UPDATE pages SET deleted_at = NULL WHERE id = $1', [t.child.id]);
  const single = await f.app().request(`/api/trash/${t.host.id}`, {method: 'DELETE', headers: f.headers.owner});
  expect(single.status).toBe(409);
  expect(await single.json()).toMatchObject({code: 'trash-blocked', error: 'This page contains a live page and cannot be permanently deleted. Restore it before managing its contents.', page: {id: t.child.id, name: 'Live child'}});
  const bulk = await f.app().request('/api/trash', {method: 'DELETE', headers: f.headers.owner});
  const body = await bulk.json();
  expect(body.blockedCount).toBeGreaterThanOrEqual(1);
  expect(body.blocked).toContainEqual({id: t.host.id, name: t.host.name});
  expect(await f.db.query('SELECT id FROM pages WHERE id = $1', [t.child.id])).toHaveLength(1);
});

test('AA3 editing a live descendant describes the containing trashed page', async () => {
  const t = await tree();
  await f.store.deletePage(t.host.id);
  await f.db.query('UPDATE pages SET deleted_at = NULL WHERE id = $1', [t.child.id]);
  await expect(f.store.renamePage(t.child.id, 'late')).rejects.toMatchObject({code: 'page-trashed', containing: true});
  await expect(f.store.renamePage(t.child.id, 'late')).rejects.toThrow('containing page is in trash');
});

test('AA3 an authorized root writer does not learn a private live descendant name', async () => {
  const root = await f.page();
  const child = await f.store.upsertPage({parentId: root.id, name: 'Private child', data: snapshot});
  await f.store.setPageVisibility(child.id, 'restricted');
  await f.store.deletePage(root.id);
  await f.db.query('UPDATE pages SET deleted_at = NULL WHERE id = $1', [child.id]);
  const response = await f.app().request(`/api/trash/${root.id}`, {method: 'DELETE', headers: f.headers.writer});
  expect(response.status).toBe(409);
  const body = await response.json();
  expect(body).toMatchObject({code: 'trash-blocked', reason: 'live-descendant'});
  expect(body.page).toBeUndefined();
  expect(JSON.stringify(body)).not.toContain(child.id);
  expect(JSON.stringify(body)).not.toContain('Private child');
});

test('empty-trash route counts all removed pages, including database rows and sub-pages', async () => {
  const t = await tree();
  await f.store.deletePage(t.host.id);
  const before = (await f.db.query('SELECT id FROM pages')).length;
  const response = await f.app().request('/api/trash', {method: 'DELETE', headers: f.headers.owner});
  expect(response.status).toBe(200);
  const body = await response.json();
  const after = (await f.db.query('SELECT id FROM pages')).length;
  expect(body.purged).toBe(before - after);
  expect(body.purged).toBeGreaterThanOrEqual(5);
  expect(await f.db.query('SELECT id FROM pages WHERE id = ANY($1)', [[t.host.id, ...t.rows.map(p => p.id), t.child.id]])).toEqual([]);
});
