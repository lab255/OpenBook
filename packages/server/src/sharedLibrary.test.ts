import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, expect, it, vi} from 'vitest';
import {PageRevisionConflictError, type PageMeta, type StoredPage} from '@book.dev/sdk';
import {createLocalDataClient} from './browser';
import {LibraryHandoverError, openSharedLibrary, type OpenLibrary, type SharedLibrary} from './sharedLibrary';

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
    line.onmessage = ({data: message}) => received.push(message.method);
    line.postMessage({type: 'owner', owner: 'doomed', ready: true, problem: null});
    cleanup.push(() => line.close());
  };

  const b = await openTab().client;
  const write = b.savePage({name: 'unanswered', data});
  const read = b.listPages();
  await vi.waitFor(() => expect(received).toEqual(['savePage', 'listPages']));
  everyone.close();
  crash();

  await expect(write).rejects.toBeInstanceOf(LibraryHandoverError);
  const later = b.savePage({name: 'later', data});
  expect(await read).toEqual([]);
  await later;
  expect(names(await b.listPages())).toEqual(['later']);
});

it('opens nothing without Web Locks', async () => {
  const open = vi.fn();
  const onProblem = vi.fn();
  vi.stubGlobal('navigator', {});
  cleanup.push(() => vi.unstubAllGlobals());
  await expect(openSharedLibrary({name: 'none', open, onProblem}).client).rejects.toThrow();
  expect(onProblem).toHaveBeenCalledWith('unsupported');
  expect(open).not.toHaveBeenCalled();
});
