import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, expect, it, vi} from 'vitest';
import {PageRevisionConflictError, RowLinksError, type PageMeta, type StoredPage} from '@book.dev/sdk';
import {createLocalDataClient, LocalDataClient, openBrowserLibrary, type Db} from './browser';
import {LibraryHandoverError, openSharedLibrary, SHARED_METHODS, type OpenLibrary, type SharedLibrary} from './sharedLibrary';

// Node has the same Web Locks and BroadcastChannel as a browser, so each
// `openTab` is a full tab: own lock, own channels, one database on disk.

const names = (pages: PageMeta[]) => pages.map((page) => page.name).sort();
const data = {editorjs: {blocks: []}, values: [], names: []};

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
});

function sharedDatabase() {
  const dataDir = mkdtempSync(join(tmpdir(), 'ob-tabs-'));
  cleanup.push(() => rmSync(dataDir, {recursive: true, force: true}));
  let open = 0;
  const opened: OpenLibrary[] = [];
  const openTab = (): SharedLibrary => {
    const tab = openSharedLibrary({
      name: dataDir,
      async open() {
        expect(++open).toBe(1); // never two owners at once
        const client = await createLocalDataClient({dataDir});
        const library = {client, close: async () => { await client.close(); open--; }};
        opened.push(library);
        return library;
      },
    });
    cleanup.push(() => tab.close());
    return tab;
  };
  return {openTab, opened, dataDir};
}

it('two tabs work on one database: writes, live updates and revision conflicts', async () => {
  const {openTab, opened} = sharedDatabase();
  const a = await openTab().client;
  const b = await openTab().client;

  const seen: string[] = [];
  b.subscribePages((pages) => seen.push(names(pages).join()));
  await Promise.all(Array.from({length: 6}, (_, i) => (i % 2 ? a : b).savePage({name: `page ${i}`, data})));
  expect(names(await a.listPages())).toHaveLength(6);
  expect(await b.listPages()).toEqual(await a.listPages());
  await vi.waitFor(() => expect(seen.at(-1)).toBe('page 0,page 1,page 2,page 3,page 4,page 5'));

  const page = await a.savePage({name: 'shared', data});
  const heard: StoredPage[] = [];
  a.subscribePage(page.id, {onPage: (next) => heard.push(next)});
  await b.savePage({id: page.id, name: 'edited in b', data, expectedRev: page.rev});
  expect(heard.at(-1)?.name).toBe('edited in b');
  // The stale edit is refused with the error type the editor looks for.
  await expect(b.savePage({id: page.id, name: 'stale', data, expectedRev: page.rev})).rejects.toBeInstanceOf(PageRevisionConflictError);
  // So is a link that can't be made.
  const table = await a.createDatabase({pageId: page.id, name: 'table'});
  const row = await a.createRow(table.id, {name: 'row'});
  const refused = await b.linkRows(table.id, row.id, {propertyId: 'none', add: []}).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(RowLinksError);
  expect(refused).toMatchObject({code: 'not-two-way', status: 400});
  expect(opened).toHaveLength(1);
});

it('when the owner closes, the next tab opens the same database and catches up', async () => {
  const {openTab, opened} = sharedDatabase();
  const first = openTab();
  const a = await first.client;
  const b = await openTab().client;
  const page = await b.savePage({name: 'before', data});
  const heard: StoredPage[] = [];
  const reconnected = vi.fn();
  b.subscribePage(page.id, {onPage: (next) => heard.push(next)});
  b.subscribeReconnect(reconnected);

  const last = a.savePage({name: 'last words', data});
  await first.close();
  await last;
  expect(names(await b.listPages())).toEqual(['before', 'last words']);
  await b.savePage({name: 'after', data});

  expect(names(await b.listPages())).toEqual(['after', 'before', 'last words']);
  expect(reconnected).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(heard.at(-1)?.id).toBe(page.id));
  expect(opened).toHaveLength(2);
});

it('when the owner crashes, an unanswered write fails and is not repeated; reads and later writes go through', async () => {
  const {openTab, dataDir} = sharedDatabase();
  // An owner that takes calls and dies before it answers any.
  let crash!: () => void;
  const alive = new Promise<void>((resolve) => { crash = resolve; });
  const received: string[] = [];
  const everyone = new BroadcastChannel(dataDir);
  await new Promise<void>((held) => {
    void navigator.locks.request(`${dataDir}:doomed`, () => alive);
    void navigator.locks.request(dataDir, () => { held(); return alive; });
  });
  everyone.onmessage = ({data: hello}) => {
    const line = new BroadcastChannel(`${dataDir}:${hello.tab}`);
    line.onmessage = ({data: message}) => {
      received.push(message.method);
      // Answered, but the answer arrives after the news that the owner is gone.
      if (message.method === 'renamePage') void alive.then(() => setTimeout(() => line.postMessage({type: 'result', id: message.id, value: 'renamed'}), 100));
    };
    line.postMessage({type: 'owner', owner: 'doomed', ready: true, problem: null});
    cleanup.push(() => line.close());
  };

  const b = await openTab().client;
  await expect(b.aiGenerate('hello', () => {})).rejects.toThrow('AI is not available');
  const write = b.savePage({name: 'unanswered', data});
  const answered = b.renamePage('any', 'renamed');
  const read = b.listPages();
  await vi.waitFor(() => expect(received).toEqual(['savePage', 'renamePage', 'listPages']));
  everyone.close();
  crash();

  await expect(write).rejects.toBeInstanceOf(LibraryHandoverError);
  expect(await answered).toBe('renamed');
  const later = b.savePage({name: 'later', data});
  expect(await read).toEqual([]);
  await later;
  expect(names(await b.listPages())).toEqual(['later']);
});

it('says for every client method what a handover does to it, and repeats only what writes nothing', async () => {
  const internal = ['constructor', 'close', 'broadcastList', 'broadcastRows', 'broadcastLedgerRows', 'aiUnavailable'];
  expect(Object.keys(SHARED_METHODS).sort())
    .toEqual(Object.getOwnPropertyNames(LocalDataClient.prototype).filter((name) => !internal.includes(name)).sort());

  const client = await createLocalDataClient({dataDir: 'memory://'});
  cleanup.push(() => client.close());
  await client.ledgerInit();
  const page = await client.savePage({name: 'page', data});
  const {db} = (client as unknown as {store: {db: Db}}).store;
  await db.query('SET default_transaction_read_only = on');
  const run = (method: string) => (client as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[method](page.id, page.id)
    .then(() => 'ok', (error: Error) => error.message);
  expect(await run('deletePage')).toContain('read-only transaction');
  const wrong: string[] = [];
  for (const [method, kind] of Object.entries(SHARED_METHODS)) {
    if (kind === 'read' && (await run(method)).includes('read-only transaction')) wrong.push(method);
  }
  expect(wrong).toEqual([]);
});

it('without Web Locks, reports a browser that refuses storage instead of loading forever', async () => {
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('indexedDB', {open() { throw new Error('storage is off'); }});
  cleanup.push(() => vi.unstubAllGlobals());
  const onProblem = vi.fn();
  await expect(openBrowserLibrary({onProblem}).client).rejects.toThrow('storage is off');
  expect(onProblem).toHaveBeenLastCalledWith('failed');
});
