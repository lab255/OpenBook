import {afterAll, beforeAll, expect, test} from 'vitest';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';
let f: AccessFixture;
beforeAll(async () => {f = await accessFixture();}); afterAll(async () => {await f.close();});
async function cycle() {
  const host = await f.page(); const d = await f.store.createDatabase({pageId:host.id}); const row = await f.store.createRow(d.id); return {host,row};
}
test('move refuses a cycle through a database row', async () => {
  const {host,row} = await cycle();
  const response = await f.app().request(`/api/pages/${host.id}/move`, {method:'PUT',headers:f.headers.owner,body:JSON.stringify({parentId:row.id,orderedIds:[host.id]})});
  expect(response.status).toBe(409);
});
for (const action of ['restore','purge','empty'] as const) test(`existing mixed containment cycle supports ${action}`, async () => {
  const {host,row} = await cycle();
  await f.store.deletePage(host.id);
  await f.db.query('UPDATE pages SET parent_id=$1 WHERE id=$2',[row.id,host.id]);
  const listed = (await f.store.listTrash()).find(p=>p.id===host.id||p.id===row.id);
  expect(listed).toBeDefined();
  if(action==='restore') {expect(await f.store.restorePage(listed!.id)).not.toBeNull(); expect(await f.store.getPage(host.id)).not.toBeNull(); expect(await f.store.getPage(row.id)).not.toBeNull();}
  else {if(action==='purge') expect(await f.store.purgePage(listed!.id)).toBe(true); else expect((await f.store.purgeTrash()).purged).toBeGreaterThanOrEqual(2); expect(await f.db.query('SELECT id FROM pages WHERE id=ANY($1)',[[host.id,row.id]])).toEqual([]);}
});

test('owner bundle overwrite can leave a live child beneath a trashed root; edits and purge remain guarded', async () => {
  const parent = await f.page(); const child = await f.store.upsertPage({parentId:parent.id,data:snapshot});
  await f.store.deletePage(parent.id);
  const response = await f.app().request('/api/import', {method:'POST',headers:f.headers.owner,body:JSON.stringify({mode:'overwrite',pages:[child],databases:[]})});
  expect(response.status).toBe(200);
  expect(await f.store.getPage(child.id)).not.toBeNull();
  await expect(f.store.renamePage(child.id,'late')).rejects.toMatchObject({code:'page-trashed'});
  await expect(f.store.purgePage(parent.id)).rejects.toMatchObject({code:'trash-blocked',reason:'live-descendant'});
});
for(const kind of ['new page','copied database'] as const)test(`import refuses ${kind} inside a trashed container`,async()=>{
  const host=await f.page();const source=await f.page();const d=await f.store.createDatabase({pageId:source.id});
  await f.store.deletePage(host.id);
  const pages=kind==='new page'?[{...source,id:crypto.randomUUID(),parentId:host.id}]:[];
  const databases=kind==='copied database'?[{...d,pageId:host.id}]:[];
  const before=await f.db.query('SELECT id FROM pages');
  const databasesBefore=await f.db.query('SELECT id FROM databases');
  const claimsBefore=await f.db.query('SELECT key FROM import_log');
  const response=await f.app().request('/api/import',{method:'POST',headers:f.headers.owner,body:JSON.stringify({mode:kind==='new page'?'overwrite':'copy',pages,databases})});
  expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:'page-trashed'});
  expect(await f.db.query('SELECT id FROM pages')).toEqual(before);
  expect(await f.db.query('SELECT id FROM databases')).toEqual(databasesBefore);
  expect(await f.db.query('SELECT key FROM import_log')).toEqual(claimsBefore);
});

test('bundle may restore a container and create a child in the same transaction', async () => {
  const parent = await f.page();
  await f.store.deletePage(parent.id);
  const child = {...parent, id: crypto.randomUUID(), parentId: parent.id};
  const response = await f.app().request('/api/import', {method: 'POST', headers: f.headers.owner,
    body: JSON.stringify({mode: 'overwrite', pages: [child, parent], databases: []})});
  expect(response.status).toBe(200);
  expect(await f.store.getPage(parent.id)).not.toBeNull();
  expect((await f.store.getPage(child.id))?.parentId).toBe(parent.id);
});

test('existing page and database may be rehomed under trash by overwrite', async () => {
  const trashed = await f.page(), live = await f.page(), host = await f.page();
  const database = await f.store.createDatabase({pageId: host.id});
  await f.store.deletePage(trashed.id);
  const result = await f.app().request('/api/import', {method: 'POST', headers: f.headers.owner,
    body: JSON.stringify({mode: 'overwrite', pages: [{...live, parentId: trashed.id}], databases: [{...database, pageId: trashed.id}]})});
  expect(result.status).toBe(200);
  expect((await f.store.getPage(live.id))?.parentId).toBe(trashed.id);
  expect((await f.store.getDatabase(database.id))?.pageId).toBe(trashed.id);
});

for (const kind of ['external database', 'bundle parent', 'new database'] as const) test(`batch import checks ${kind} boundary ancestry`, async () => {
  const root = await f.page(), parent = await f.store.upsertPage({parentId: root.id, data: snapshot});
  const database = await f.store.createDatabase({pageId: kind === 'new database' ? (await f.page()).id : parent.id});
  await f.store.deletePage(root.id);
  const child = {...parent, id: crypto.randomUUID(), parentId: null, databaseId: database.id};
  const pages = kind === 'external database' ? [child] : kind === 'bundle parent' ? [parent, {...child, parentId: parent.id, databaseId: null}] : [parent];
  const databases = kind === 'new database' ? [{...database, id: crypto.randomUUID(), pageId: parent.id}] : [];
  await expect(f.store.importBundle({mode: 'overwrite', pages, databases})).rejects.toMatchObject({code: 'page-trashed'});
  expect(await f.store.getPage(parent.id)).toBeNull(); // Entire bundle rolls back.
});

for (const mode of ['copy', 'overwrite'] as const) test(`duplicate database ids cannot bypass import host checks (${mode})`, async () => {
  const live = await f.page(), trash = await f.page();
  const source = await f.store.createDatabase({pageId: (await f.page()).id});
  await f.store.deletePage(trash.id);
  const id = crypto.randomUUID();
  const before = await f.db.query('SELECT * FROM databases ORDER BY id');
  await expect(f.store.importBundle({mode, pages: [], databases: [
    {...source, id, pageId: live.id}, {...source, id, pageId: trash.id},
  ]})).rejects.toThrow('duplicate database ids');
  expect(await f.db.query('SELECT * FROM databases ORDER BY id')).toEqual(before);
});

test('import prefers the new page containing-trash verdict over a new host self-trash verdict', async () => {
  const trash = await f.page(), source = await f.page();
  const database = await f.store.createDatabase({pageId: source.id});
  await f.store.deletePage(trash.id);
  await expect(f.store.importBundle({mode: 'overwrite',
    pages: [{...source, id: crypto.randomUUID(), parentId: trash.id}],
    databases: [{...database, id: crypto.randomUUID(), pageId: trash.id}],
  })).rejects.toMatchObject({code: 'page-trashed', containing: true});
});
