import {afterAll, beforeAll, expect, test} from 'vitest';
import {CLIENT_HEADER, emptyPageSnapshot, type StoredPage} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {createApp} from './app';
import {PageHub} from './hub';
import {createBarrier, runConcurrently} from './testUtils/concurrency';

let db: PgliteDb;
let store: PageStore;
beforeAll(async () => {db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate();});
afterAll(async () => {await db.close();});
const headers = {'Content-Type': 'application/json', [CLIENT_HEADER]: '1'};

test('KNOWN VIOLATION W6 advertised revision contract accepts two concurrent stale HTTP writes', async () => {
  const page = await store.upsertPage({name: 'base', data: emptyPageSnapshot()});
  const app = createApp(store);
  expect(await (await app.request('/api/instance')).json()).toMatchObject({writeContract: 1});
  const read = createBarrier(2);
  const faults: unknown[] = [];
  const results = await runConcurrently(['left', 'right'].map(name => async () => {
    const current = await (await app.request(`/api/pages/${page.id}`)).json() as StoredPage;
    expect(current.name).toBe('base');
    expect(current).not.toHaveProperty('rev');
    await read.arriveAndWait();
    return app.request(`/api/pages/${page.id}`, {method: 'PUT', headers,
      body: JSON.stringify({...current, name, expectedRev: 0})});
  }), faults);
  expect(faults).toEqual([]);
  expect(read.arrived).toBe(2);
  expect(results.map(r => r.status), 'W6 fixed? Remove the registry row and require one rev-conflict.').toEqual([200, 200]);
  expect(['left', 'right']).toContain((await new PageStore(db).getPage(page.id))!.name);
});

test('KNOWN VIOLATION W2-PUBLISH no-op HTTP save still broadcasts a page', async () => {
  const page = await store.upsertPage({name: 'unchanged', data: emptyPageSnapshot()});
  const hub = new PageHub();
  const events: string[] = [];
  const unsubscribe = hub.subscribeLive(event => events.push(event.type));
  try {
    const response = await createApp(store, undefined, hub).request(`/api/pages/${page.id}`, {
      method: 'PUT', headers, body: JSON.stringify(page),
    });
    expect(response.status).toBe(200);
    expect((await new PageStore(db).getPage(page.id))!.updatedAt).toEqual(page.updatedAt);
    expect(await store.listPageVersions(page.id)).toEqual([]);
    expect(events, 'W2-PUBLISH fixed? Remove registry row and require zero events.').toContain('page');
  } finally {unsubscribe();}
});

test('W7 HTTP version restore captures the pre-restore state inside the coalesce window', async () => {
  const page = await store.upsertPage({name: 'history', data: emptyPageSnapshot()});
  const changed = {...emptyPageSnapshot(), editorjs: {blocks: [{id: 'b', type: 'paragraph', data: {text: 'recover me'}}]}};
  await store.upsertPage({id: page.id, name: page.name, data: changed});
  const before = (await store.getPage(page.id))!.data;
  const [version] = await store.listPageVersions(page.id);
  const response = await createApp(store).request(`/api/pages/${page.id}/versions/${version!.id}/restore`, {method: 'POST', headers});
  expect(response.status).toBe(200);
  const fresh = new PageStore(db);
  const versions = await fresh.listPageVersions(page.id);
  const snapshots = await Promise.all(versions.map(async v => (await fresh.getPageVersion(page.id, v.id))!.data));
  expect(snapshots).toContainEqual(before);
});
