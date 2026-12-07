import {liveRestoreNoop, legacyAgentRestore, legacyLiveDependency, legacyRestoreShapes} from './testUtils/legacyAgentRestore';
import {afterAll, beforeAll, expect, test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {accessFixture, ISS, type AccessFixture} from './testUtils/accessFixture';
import {trashAgentShape, trashAgentShapes, type TrashAgentShape} from './testUtils/trashAgentShapes';
let f: AccessFixture;
beforeAll(async () => {f = await accessFixture(); await f.store.updateInstanceConfig({agentEdits: 'direct'});});
afterAll(async () => {await f.close();});
for (const [shape, size] of Object.entries(trashAgentShapes)) for (let position = 0; position < size; position++) {
  for (const operation of ['trash', 'restore'] as const) test(`${shape} ${operation}: suggest at position ${position} protects the whole closure`, async () => {
    const ids = await trashAgentShape(f.store, shape as TrashAgentShape);
    await f.store.setPageAgentEdits(ids[position], 'suggest');
    if (operation === 'restore') await f.store.deletePage(ids[0]);
    const state = () => f.db.query('SELECT * FROM pages WHERE id = ANY($1) ORDER BY id', [ids]);
    const before = await state();
    const request = (headers: Record<string, string>) => f.app().request(`/api/pages/${ids[0]}${operation === 'restore' ? '/restore' : ''}`,
      {method: operation === 'restore' ? 'POST' : 'DELETE', headers});
    expect((await request(f.headers['write-pat'])).status).toBe(403);
    expect(await state()).toEqual(before);
    // Humans can perform the lifecycle operation regardless of agent policy.
    expect((await request(f.headers.owner)).status).toBe(operation === 'restore' ? 200 : 204);
    if (operation === 'restore') await f.store.deletePage(ids[0]); else await f.store.restorePage(ids[0]);
    // Legacy/racing policy state while trashed; this is fixture setup only.
    await f.db.query('UPDATE pages SET agent_edits = \'direct\' WHERE id = ANY($1)', [ids]);
    expect((await request(f.headers['write-pat'])).status).toBe(operation === 'restore' ? 200 : 204);
    const rows = await state();
    expect(rows.every(row => (row.deleted_at == null) === (operation === 'restore'))).toBe(true);
  });
}
for (const actor of ['owner', 'admin', 'write-pat'] as const) test(`trashed agent policy refuses ${actor}`, async () => {
  const page = await f.page(); await f.store.deletePage(page.id);
  const before = await f.db.query('SELECT * FROM pages WHERE id = $1', [page.id]);
  const result = await f.app().request(`/api/pages/${page.id}/agent-edits`, {method: 'PUT', headers: f.headers[actor], body: JSON.stringify({agentEdits: 'direct'})});
  expect(result.status).toBe(actor === 'write-pat' ? 403 : 409);
  expect(await f.db.query('SELECT * FROM pages WHERE id = $1', [page.id])).toEqual(before);
});

for (const shape of legacyRestoreShapes) test(`legacy live ${shape} protects token restore`, async () => {
  await legacyAgentRestore(f.store, f.db, shape, {kind: 'user', subject: `${ISS}#owner`, name: 'owner', issuer: ISS, verifiedVia: 'pat'});
});

for (const shape of legacyRestoreShapes) test(`legacy live ${shape}: trash is gated and moving a container cannot reactivate it`, async () => {
  const token = {kind: 'user', subject: `${ISS}#owner`, name: 'owner', issuer: ISS, verifiedVia: 'pat'} as const;
  const outer = await f.page(), destination = await f.page();
  await f.store.setPageAgentEdits(outer.id, 'direct');
  const {parent, leaf} = await legacyLiveDependency(f.store, shape, outer.id);
  const before = await f.db.query('SELECT * FROM pages ORDER BY id');
  await expect(f.store.deletePage(outer.id, token)).rejects.toMatchObject({status: 403});
  expect(await f.db.query('SELECT * FROM pages ORDER BY id')).toEqual(before);
  // Main intentionally allows moving a direct container with suggest descendants.
  // Moving it preserves the trashed intermediate container and does not restore them.
  expect(await f.store.movePage(outer.id, destination.id, [], token)).not.toBeNull();
  expect(await f.store.getPage(parent.id)).toBeNull();
  await expect(f.store.renamePage(leaf.id, 'blocked')).rejects.toMatchObject({code: 'page-trashed'});
  // Legacy direct policy cannot let the dependent escape its trashed ancestry.
  await f.db.query('UPDATE pages SET agent_edits = \'direct\' WHERE id = $1', [leaf.id]);
  await expect(f.store.movePage(leaf.id, destination.id, [], token)).rejects.toMatchObject({code: 'page-trashed'});
});

test('live root with suggest descendant restores as main’s exact 404', async () => {
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db);
  try {await store.migrate(); await liveRestoreNoop(store, db);} finally {await db.close();}
});
