import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import * as Y from 'yjs';
import {appendTextToSnapshot, emptyPageSnapshot, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {blockText, convertLegacyPage, createSeededDoc, encodeSnapshot, migrateLegacyBlocks} from '@book.dev/ui/verification';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {PageStore} from './store';

/*
 * A page in the old format is converted on the device that edits it first. An app before the
 * conversion mark (4.6.3) makes another document of the same page, so its edits must never
 * be merged into this one. Everybody who works on the stored conversion must still get in.
 */
const blocks = [
  {type: 'paragraph', data: {text: 'Before'}}, {type: 'subpage', data: {pageId: 'linked'}}, {type: 'paragraph', data: {text: 'After'}},
];
const legacy = {...emptyPageSnapshot(), editorjs: {blocks}} as unknown as PageSnapshot;
const titles = new Map([['linked', 'Roses']]);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const update = (data: PageSnapshot) => Buffer.from((data.blockdoc as {update: string}).update, 'base64');
const type = (doc: Y.Doc, at: number, text: string) => { const target = blockText(doc.getArray<Y.Map<unknown>>('blocks').get(at))!; doc.transact(() => target.insert(0, text), 'local'); };
const lines = (data: PageSnapshot): string[] => {
  const doc = new Y.Doc(); Y.applyUpdate(doc, update(data));
  try { return doc.getArray<Y.Map<unknown>>('blocks').map((block) => blockText(block)?.toString() ?? ''); } finally { doc.destroy(); }
};

let db: PgliteDb, store: PageStore, app: ReturnType<typeof createApp>, page: StoredPage;
const send = async (method: string, path: string, body?: unknown) => {
  const response = await app.request(path, {method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1'}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
  const text = await response.text();
  return {status: response.status, body: text ? JSON.parse(text) : null};
};
const read = async (): Promise<StoredPage> => (await send('GET', `/api/pages/${page.id}`)).body;
const save = (doc: Y.Doc, expectedRev?: number, revisionAware = true) => send('PUT', `/api/pages/${page.id}`,
  {name: 'Old', ...(revisionAware ? {revisionAware, expectedRev} : {}), data: {...legacy, editor: 'blocks', blockdoc: encodeSnapshot(doc)}});
/** What a device gets when it asks for what it missed, or null. */
const sync = async (doc: Y.Doc): Promise<Uint8Array | null> => {
  const {body} = await send('POST', `/api/pages/${page.id}/sync`, {sv: b64(Y.encodeStateVector(doc))});
  return body.update ? Buffer.from(body.update, 'base64') : null;
};
/** Sends a document as an update to merge: all of it, or what is new since a state. */
const apply = (doc: Y.Doc, since?: Uint8Array) => send('POST', `/api/pages/${page.id}/updates/apply`, {update: b64(Y.encodeStateAsUpdate(doc, since)), clientId: doc.clientID});
/** Types on a device that is live: the edit goes out by itself. */
const typeLive = async (doc: Y.Doc, at: number, text: string) => {
  const before = Y.encodeStateVector(doc);
  type(doc, at, text);
  expect((await send('POST', `/api/pages/${page.id}/updates`, {update: b64(Y.encodeStateAsUpdate(doc, before)), clientId: doc.clientID})).status).toBe(204);
};
const converted = () => convertLegacyPage(page.id, legacy, titles);
/** 4.6.3: one author for every conversion, and no mark. */
const convertedBy463 = () => createSeededDoc(migrateLegacyBlocks(blocks as never, {pageLabels: titles}), `mig-${page.id}`);
/** Opens the page as it is stored. Yjs keeps the mark, whether the app knows it or not. */
const open = async () => { const doc = new Y.Doc(); Y.applyUpdate(doc, update((await read()).data)); return doc; };

beforeAll(async () => {
  db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate();
  app = createApp(store, undefined, new PageHub());
});
afterAll(async () => { await db.close(); });
beforeEach(async () => { page = await store.upsertPage({name: 'Old', data: legacy}); });

describe('an old page that a new app has stored', () => {
  it('refuses the conversion of a 4.6.3 device that missed it, also with a newer edit in hand', async () => {
    const old = convertedBy463();
    await sync(old); // opens the page: the server's live copy is made, and there is nothing in it yet
    type(old, 2, 'OLD ');
    const fresh = converted();
    expect((await save(fresh, page.rev)).status).toBe(200);
    await typeLive(fresh, 0, 'NEW ');
    expect((await save(fresh, (await read()).rev)).status).toBe(200);
    // Even when the edit arrives without what it builds on, as an older server sends it.
    Y.applyUpdate(old, Y.encodeStateAsUpdate(fresh, Y.encodeStateVector(converted())));
    expect(old.store.pendingStructs).not.toBeNull();
    for (const rev of [page.rev, (await read()).rev]) {
      const answer = await save(old, rev);
      expect(answer.status).toBe(409); expect(answer.body.reason).toBe('foreign-history');
    }
    expect(lines((await read()).data)).toEqual(['NEW Before', '📄 Roses', 'After']);
  });

  it('sends a device that comes back the conversion together with the edits on it', async () => {
    const old = convertedBy463();
    await sync(old);
    const fresh = converted();
    await save(fresh, page.rev);
    await typeLive(fresh, 0, 'NEW ');
    const missed = new Y.Doc(); Y.applyUpdate(missed, (await sync(old))!);
    expect(missed.store.pendingStructs).toBeNull();
    expect(missed.getArray('blocks').length).toBe(3);
    // What the 4.6.3 device goes on sending belongs to its own document. It isn't passed on.
    await typeLive(old, 2, 'OLD ');
    const joiner = await open(); Y.applyUpdate(joiner, (await sync(joiner))!);
    expect(joiner.store.pendingStructs).toBeNull();
    expect(lines({...legacy, blockdoc: encodeSnapshot(joiner)} as PageSnapshot)).toEqual(['NEW Before', '📄 Roses', 'After']);
  });

  it.each([['', true], [' (one from before page revisions)', false]])('takes the save of a device that opened the stored page, however long it was away%s', async (_, revisionAware) => {
    const fresh = converted();
    await save(fresh, page.rev);
    const away = await open(), rev = (await read()).rev;
    type(away, 2, 'AWAY ');
    for (let i = 0; i < 5; i++) { type(fresh, 0, `${i} `); expect((await save(fresh, (await read()).rev)).status).toBe(200); }
    expect((await save(away, rev, revisionAware)).status).toBe(200);
    expect(lines((await read()).data)).toEqual(['4 3 2 1 0 Before', '📄 Roses', 'AWAY After']);
  });

  it('takes it after everything that the conversion made was deleted', async () => {
    const fresh = converted();
    type(fresh, 0, 'x');
    await save(fresh, page.rev);
    const device = await open();
    device.getArray('blocks').delete(1, 2); blockText(device.getArray<Y.Map<unknown>>('blocks').get(0))!.delete(0, 7);
    type(device, 0, 'Fresh start');
    expect((await save(device, (await read()).rev)).status).toBe(200);
    type(device, 0, 'Again: ');
    expect((await save(device, (await read()).rev)).status).toBe(200);
    expect(lines((await read()).data)).toEqual(['Again: Fresh start']);
  });

  it('takes a change that sends only what is new', async () => {
    const fresh = converted();
    await save(fresh, page.rev);
    const device = await open(), before = Y.encodeStateVector(device);
    type(device, 2, 'SHORT ');
    expect((await send('POST', `/api/pages/${page.id}/updates/apply`, {update: b64(Y.encodeStateAsUpdate(device, before)), clientId: 7})).status).toBe(204);
    expect(lines((await read()).data)[2]).toBe('SHORT After');
  });

  it('refuses the whole document of a 4.6.3 device as an update, edited or not', async () => {
    const fresh = converted();
    await save(fresh, page.rev);
    const old = convertedBy463();
    for (const text of ['', 'OLD ']) {
      if (text) type(old, 2, text);
      expect((await apply(old)).status).toBe(409);
      // What it thinks is new, going by what the server says it has.
      expect((await apply(old, Y.encodeStateVector(await open()))).status).toBe(409);
    }
    expect((await apply(convertLegacyPage(page.id, legacy, new Map([['linked', 'Tulips']])))).status).toBe(409);
    expect(lines((await read()).data)).toEqual(['Before', '📄 Roses', 'After']);
  });

  it('takes the whole stored document as an update, and a page that was emptied before', async () => {
    await save(converted(), page.rev);
    const device = await open();
    type(device, 0, 'WHOLE ');
    expect((await apply(device)).status).toBe(204);
    expect(lines((await read()).data)).toEqual(['WHOLE Before', '📄 Roses', 'After']);

    device.getArray('blocks').delete(0, 3);
    expect((await apply(device)).status).toBe(204);
    for (const text of ['First', 'Second']) {
      const next = await open(), known = Y.encodeStateVector(next);
      const block = new Y.Map<unknown>([['id', text], ['type', 'paragraph'], ['text', new Y.Text(text)]]);
      next.getArray('blocks').insert(0, [block]);
      expect((await apply(next, known)).status).toBe(204);
    }
    expect(lines((await read()).data)).toEqual(['Second', 'First']);
  });

  it('takes a write without a document of its own: an agent, or an import', async () => {
    const fresh = converted();
    await save(fresh, page.rev);
    const device = await open();
    const {data} = await read(), appended = appendTextToSnapshot(data, 'From an agent');
    expect((await send('PUT', `/api/pages/${page.id}`, {name: 'Old', data: appended})).status).toBe(200);
    const plain = (await read()).data.blockdoc as {v: number; blocks: Array<Record<string, unknown>>};
    expect((await send('POST', '/api/import', {mode: 'overwrite', databases: [], pages: [{...page, data: {...legacy, editor: 'blocks', blockdoc: {v: 1, blocks: [...plain.blocks, {id: 'imported', type: 'paragraph', text: [{t: 'From a file'}]}]}}}]})).status).toBe(200);
    expect(lines((await read()).data)).toEqual(['Before', '📄 Roses', 'After', 'From an agent', 'From a file']);
    // And a device that was open all along still gets in.
    type(device, 0, 'STILL ');
    expect((await save(device, (await read()).rev)).status).toBe(200);
    expect(lines((await read()).data)).toEqual(['STILL Before', '📄 Roses', 'After', 'From an agent', 'From a file']);
  });

  it.each(['before', 'after'] as const)('restores a version from %s the conversion, and goes on from there', async (when) => {
    const fresh = converted();
    await save(fresh, page.rev);
    type(fresh, 0, 'LATER ');
    expect((await save(fresh, (await read()).rev)).status).toBe(200);
    const restore = async (converted: boolean) => {
      const versions = (await send('GET', `/api/pages/${page.id}/versions`)).body as Array<{id: string}>;
      for (const {id} of versions) {
        const {data} = (await send('GET', `/api/pages/${page.id}/versions/${id}`)).body as {data: PageSnapshot};
        if (!!data.blockdoc === converted) return expect((await send('POST', `/api/pages/${page.id}/versions/${id}/restore`)).status).toBe(200);
      }
      throw new Error('no such version');
    };
    await restore(false); // keeps what it replaces as a version
    if (when === 'after') await restore(true);
    const restored = await read();
    const device = restored.data.blockdoc ? await open() : converted();
    type(device, 0, 'RESTORED ');
    expect((await save(device, restored.rev)).status).toBe(200);
    expect(lines((await read()).data)).toEqual([when === 'after' ? 'RESTORED LATER Before' : 'RESTORED Before', '📄 Roses', 'After']);
  });
});

it('a 4.6.3 device that stores first keeps its page, and the new conversion is refused', async () => {
  const old = convertedBy463(), fresh = converted();
  type(old, 2, 'OLD '); type(fresh, 0, 'NEW ');
  expect((await save(old, page.rev)).status).toBe(200);
  Y.applyUpdate(fresh, Y.encodeStateAsUpdate(old, Y.encodeStateVector(convertedBy463())));
  expect((await save(fresh, page.rev)).status).toBe(409);
  expect((await apply(fresh)).status).toBe(409);
  expect((await apply(converted())).status).toBe(409);
  type(old, 0, 'MORE ');
  expect((await apply(old)).status).toBe(204);
  expect((await save(old, (await read()).rev)).status).toBe(200);
  expect(lines((await read()).data)).toEqual(['MORE Before', '📄 Roses', 'OLD After']);
});
