import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';
import {PageStore} from './store';
let f: AccessFixture;
beforeAll(async () => { f = await accessFixture(); });
afterAll(async () => { await f.close(); });
const databaseWrites = [
  ['PATCH', '/api/databases/:db', {name: 'late'}],
  ['POST', '/api/databases/:db/rows', {name: 'late'}],
  ['PATCH', '/api/databases/:db/rows/:row', {name: 'late'}],
  ['PUT', '/api/databases/:db/rows/order', {rowIds: []}],
  ['PUT', '/api/pages/:row', {data: snapshot}],
  ['PATCH', '/api/pages/:row', {name: 'late'}],
  ['POST', '/api/pages/:row/comments', {authorName: 'late', body: []}],
  ['DELETE', '/api/pages/:row', {}],
  ['DELETE', '/api/databases/:db', {}],
  ['POST', '/api/databases/:db/views/form/capability', {}],
  ['DELETE', '/api/databases/:db/views/form/capability', {}],
] as const;
for (const [method, template, body] of databaseWrites) {
  test(`R1 trashed database host refuses ${method} ${template}`, async () => {
    const host = await f.page();
    const database = await f.store.createDatabase({pageId: host.id, schema: {properties: [], views: [
      {id: 'form', type: 'form', name: 'form', filters: [], sorts: [], visiblePropertyIds: [], formConfig: {acceptingResponses: true}},
    ]}});
    const row = await f.store.createRow(database.id, {name: 'original'});
    await f.store.deletePage(host.id);
    const before = await f.db.query('SELECT * FROM pages WHERE database_id = $1 ORDER BY id', [database.id]);
    const response = await f.app().request(template.replace(':db', database.id).replace(':row', row.id), {
      method, headers: {'Content-Type': 'application/json', ...f.headers.owner}, body: JSON.stringify(body),
    });
    expect(response.status, await response.text()).toBe(409);
    const fresh = new PageStore(f.db);
    expect(await fresh.getDatabase(database.id)).toEqual(database);
    expect(await f.db.query('SELECT * FROM pages WHERE database_id = $1 ORDER BY id', [database.id])).toEqual(before);
    expect(await fresh.listComments(row.id)).toEqual([]);
    await fresh.restorePage(host.id);
    expect(await fresh.getPage(row.id)).not.toBeNull();
  });
}
for (const operation of ['create', 'move'] as const) {
  test(`R2 refuses ${operation} beneath a trashed parent`, async () => {
    const parent = await f.page();
    const page = await f.page();
    await f.store.deletePage(parent.id);
    const response = await f.app().request(operation === 'create' ? '/api/pages' : `/api/pages/${page.id}/move`, {
      method: operation === 'create' ? 'POST' : 'PUT', headers: {'Content-Type': 'application/json', ...f.headers.owner},
      body: JSON.stringify({name: 'late', data: snapshot, parentId: parent.id, orderedIds: [page.id]}),
    });
    expect(response.status, await response.text()).toBe(409);
    expect(await f.db.query('SELECT id FROM pages WHERE parent_id = $1', [parent.id])).toEqual([]);
    await f.store.purgePage(parent.id);
    expect(await new PageStore(f.db).getPage(page.id)).not.toBeNull();
  });
}
test('R3 authenticated asset upload cannot attach to trash', async () => {
  const page = await f.page();
  await f.store.deletePage(page.id);
  const response = await f.app().request(`/api/assets?pageId=${page.id}`, {
    method: 'POST', headers: {'Content-Type': 'application/json', ...f.headers.owner}, body: JSON.stringify({data: 'AQID', mime: 'image/png'}),
  });
  expect(response.status, await response.text()).toBe(409);
  expect(await f.db.query('SELECT * FROM asset_refs WHERE page_id = $1', [page.id])).toEqual([]);
});
test('a comment, a suggestion or a page for a page that has just been deleted for good finds no page', async () => {
  const app = f.app();
  const writes: Array<[string, (id: string) => [string, object]]> = [
    ['comment', (id) => [`/api/pages/${id}/comments`, {body: []}]],
    ['suggestion', (id) => [`/api/pages/${id}/suggestions`, {authorKind: 'human', authorName: 'x', kind: 'replace-text', target: {}, before: '', after: '', payload: {}}]],
    ['subpage', (id) => ['/api/pages', {name: 'late', parentId: id, data: snapshot}]],
  ];
  for (const [what, call] of writes) {
    const page = await f.page();
    const [path, body] = call(page.id);
    // Every check has passed, and the page goes before the change.
    const going = vi.spyOn(f.store, 'as').mockImplementation(() => { void f.db.query('DELETE FROM pages WHERE id = $1', [page.id]); return f.store; });
    const response = await app.request(path, {method: 'POST', headers: {'Content-Type': 'application/json', ...f.headers.owner}, body: JSON.stringify(body)});
    expect([what, going.mock.calls.length, response.status, await response.json()]).toEqual([what, 1, 404, {error: 'page not found'}]);
    going.mockRestore();
  }
});
test('R3 direct asset ref cannot attach to trash', async () => {
  const page = await f.page();
  const asset = await f.store.putAsset(new Uint8Array([4, 5]), 'image/png');
  await f.store.deletePage(page.id);
  await expect(f.store.refAsset(asset.id, page.id)).rejects.toThrow('page is in trash');
  expect(await new PageStore(f.db).pagesReferencingAsset(asset.id)).toEqual([]);
});

test('token move cannot distinguish an unreadable live, trashed or missing destination', async () => {
  const moved = await f.page(), hidden = await f.store.upsertPage({data: snapshot}), trashed = await f.store.upsertPage({data: snapshot});
  await f.store.setPageAgentEdits(moved.id, 'direct');
  for (const page of [hidden, trashed]) await f.store.setPageVisibility(page.id, 'restricted');
  await f.store.deletePage(trashed.id);
  const token = await f.mint('write', 'writer');
  const replies = [];
  for (const parentId of [hidden.id, trashed.id, crypto.randomUUID()]) {
    const response = await f.app().request(`/api/pages/${moved.id}/move`, {method: 'PUT',
      headers: {...token.headers, 'Content-Type': 'application/json'}, body: JSON.stringify({parentId, orderedIds: []})});
    replies.push({status: response.status, body: await response.text()});
  }
  expect(replies[0].status).toBe(403);
  expect(replies[1]).toEqual(replies[0]);
  expect(replies[2]).toEqual(replies[0]);
  expect((await f.store.getPage(moved.id))?.parentId).toBeNull();
});
