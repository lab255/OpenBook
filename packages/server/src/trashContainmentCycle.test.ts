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
