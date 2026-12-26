import {databaseRevisionRace} from './testUtils/databaseRevision';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, expect, test, vi} from 'vitest';
import {CLIENT_HEADER, emptyPageSnapshot, type StoredPage} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {createApp} from './app';
import {PageHub} from './hub';
import {startServer} from './server';
import {BookMirror} from './mirror';
import {AiService} from './ai/service';

let db: PgliteDb;
let store: PageStore;
beforeAll(async () => {
  db = await PgliteDb.create('memory://');
  store = new PageStore(db);
  await store.migrate();
});
afterAll(async () => {await db.close();});
const headers = {'Content-Type': 'application/json', [CLIENT_HEADER]: '1'};

test('W6 advertised page revisions are returned and stale JSON writes are refused', async () => {
  const page = await store.upsertPage({name: 'base', data: emptyPageSnapshot()});
  const app = createApp(store);
  expect(await (await app.request('/api/instance')).json()).toMatchObject({writeContract: 1});
  const current = await (await app.request(`/api/pages/${page.id}`)).json() as StoredPage;
  const message = 'W6 contract/flag drift changed: amend the document or implement rev, then update this diagnostic.';
  expect(current, message).toHaveProperty('rev', 1);
  const response = await app.request(`/api/pages/${page.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({...current, name: 'changed', expectedRev: 1}),
  });
  expect(response.status, message).toBe(200);
  expect(await response.json(), message).toHaveProperty('rev', 2);
  const stale = await app.request(`/api/pages/${page.id}`, {method: 'PUT', headers, body: JSON.stringify({...current, name: 'stale', expectedRev: 1})});
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({code: 'page-revision-conflict', page: {rev: 2}});
  expect((await new PageStore(db).getPage(page.id))!.name).toBe('changed');
});

test('KNOWN VIOLATION W2-PUBLISH no-op HTTP save performs list, index, log and mirror work', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ver1-noop-'));
  // Keep real server.ts mirror wiring; only disable filesystem watching.
  const createMirror = BookMirror.create.bind(BookMirror);
  const mirrorFactory = vi.spyOn(BookMirror, 'create').mockImplementation(options =>
    createMirror({...options, watch: false}));
  const server = await startServer({
    dataDir: join(dir, 'db'),
    bookDir: join(dir, 'book'),
    port: 0,
    trashCleanupIntervalMs: 0,
    backupCatchUpDelayMs: 3_600_000,
  });
  const list = vi.spyOn(PageStore.prototype, 'listPages');
  const publish = vi.spyOn(PageHub.prototype, 'publishList');
  const publishPage = vi.spyOn(PageHub.prototype, 'publishPage');
  const invalidate = vi.spyOn(AiService.prototype, 'invalidateIndex');
  const log = vi.spyOn(PageStore.prototype, 'logEdit');
  const enqueue = vi.spyOn(BookMirror.prototype, 'enqueueWrite');
  try {
    const created = await fetch(`${server.url}/api/pages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({name: 'unchanged', data: emptyPageSnapshot()}),
    });
    expect(created.status).toBe(201);
    const page = await created.json() as StoredPage;
    await Promise.all(log.mock.results.map(result => result.value));
    for (const spy of [list, publish, publishPage, invalidate, log, enqueue]) spy.mockClear();

    const response = await fetch(`${server.url}/api/pages/${page.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(page),
    });
    expect(response.status).toBe(200);
    const after = await response.json() as StoredPage;
    expect(after.updatedAt).toEqual(page.updatedAt);
    const versions = await fetch(`${server.url}/api/pages/${page.id}/versions`);
    expect(await versions.json()).toEqual([]);

    const message = 'W2-PUBLISH fixed? Remove the registry row and require no no-op side effects.';
    expect(list, message).toHaveBeenCalledOnce();
    expect(publish, message).toHaveBeenCalledOnce();
    expect(publishPage, message).toHaveBeenCalledOnce();
    expect(invalidate, message).toHaveBeenCalledOnce();
    expect(enqueue, message).toHaveBeenCalledWith(page.id);
    expect(log, message).toHaveBeenCalledOnce();
    await log.mock.results[0]!.value;
    const activeStore = log.mock.contexts[0] as PageStore;
    expect((await activeStore.listEdits(page.id)).filter(edit => edit.kind === 'page.save'), message)
      .toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    mirrorFactory.mockRestore();
    await server.close();
    await rm(dir, {recursive: true, force: true});
  }
});

test('W7 HTTP version restore captures the pre-restore state inside the coalesce window', async () => {
  const page = await store.upsertPage({name: 'history', data: emptyPageSnapshot()});
  const changed = {
    ...emptyPageSnapshot(),
    editorjs: {blocks: [{id: 'b', type: 'paragraph', data: {text: 'recover me'}}]},
  };
  await store.upsertPage({id: page.id, name: page.name, data: changed});
  const before = (await store.getPage(page.id))!.data;
  const [version] = await store.listPageVersions(page.id);
  const response = await createApp(store).request(`/api/pages/${page.id}/versions/${version!.id}/restore`, {
    method: 'POST',
    headers,
  });
  expect(response.status).toBe(200);
  const fresh = new PageStore(db);
  const versions = await fresh.listPageVersions(page.id);
  const snapshots = await Promise.all(versions.map(async v => (await fresh.getPageVersion(page.id, v.id))!.data));
  expect(snapshots).toContainEqual(before);
});

test('R10 a revision conflict never returns a page body to a caller who cannot read it', async () => {
  const page = await store.upsertPage({name: 'conflict-private', data: emptyPageSnapshot()});
  await store.upsertPage({...page, name: 'conflict-private-new'});
  const canRead = vi.spyOn(store, 'canReadPage').mockResolvedValue(false);
  try {
    const response = await createApp(store).request(`/api/pages/${page.id}`, {
      method: 'PUT', headers, body: JSON.stringify({...page, expectedRev: page.rev}),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).not.toHaveProperty('page');
  } finally { canRead.mockRestore(); }
});

test('database revision protects collaboration across HTTP and local writes', async () => {
  await databaseRevisionRace(db, db);
  const page = await store.upsertPage({name: 'Validation', data: emptyPageSnapshot()});
  const database = await store.createDatabase({pageId: page.id});
  const app = createApp(store);
  for (const expectedRev of [null, 0, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    const result = await app.request(`/api/databases/${database.id}`, {
      method: 'PATCH', headers, body: JSON.stringify({expectedRev, name: 'Rejected'}),
    });
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({code: 'invalid-input', retryable: false});
  }
  const canRead = vi.spyOn(store, 'canReadPage').mockResolvedValue(false);
  try {
    const result = await app.request(`/api/databases/${database.id}`, {
      method: 'PATCH', headers, body: JSON.stringify({expectedRev: 2, name: 'Rejected'}),
    });
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({error: 'database not found'});
    expect(canRead).toHaveBeenCalledWith(expect.anything(), page.id);
  } finally { canRead.mockRestore(); }
  expect(await store.getDatabase(database.id)).toEqual(database);
});
