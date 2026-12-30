import React from 'react';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {appendTextToSnapshot, setIdentityToken, type DataClient, type PageSnapshot} from '@book.dev/sdk';
import type * as Y from 'yjs';
import type {ConnectSaverOptions} from '@/blockeditor/saver';
import {blockProp, blockText, createDoc, docToJSON, findBlock, decodeSnapshot, encodeSnapshot, type BlockDocSnapshot} from '@/blockeditor/model';
import {projectBlockPageSnapshot} from '@/blockeditor/saveProjection';
import {pageSaveStatus, anyPageSavePending} from '@/lib/pageSaveStatus';
import {personLeft} from '@/lib/person';

const downloadLocal = vi.hoisted(() => vi.fn());
vi.mock('@/lib/download', async importOriginal => ({...await importOriginal<typeof import('@/lib/download')>(), downloadText:downloadLocal}));

let registeredActions: import('@/lib/pageDocActions').PageDocActions | undefined;
const confirmChoice = vi.fn().mockResolvedValue(true);
let realSaver = false;
let trackedSaves: Promise<void>[];
let realEditor = false;
let saverDebounceMs = 10;
let beforeSaverBind: ((doc: Y.Doc) => void) | undefined;
let writable = true;
let permissionPending = false;
let accessPending = false;
let loadedDoc: Y.Doc | null = null;
let saverOptions: ConnectSaverOptions | null = null;
let client: DataClient;
let acceptRelay: ((update: Uint8Array) => boolean) | undefined;
let relay: {join(doc: Y.Doc, accept: (update: Uint8Array) => boolean): () => void} | undefined;
const observeServerSnapshot = vi.fn();

vi.mock('@/data', () => ({useData: () => client}));

vi.mock('@/providers', () => ({
  clearLastPage: () => {},
  useConfirm: () => confirmChoice,
  useNavigation: () => ({blockAnchor: null, clearBlockAnchor: vi.fn(), primaryPageId: null, pages: [], setPageHint: () => {}, deletePage: () => {}, closePage: () => {}, selectPage: () => {}}),
  usePreferences: () => ({
    preferences: {
      general: {spellcheck: true},
      profile: {displayName: 'Test Writer', name: 'Test Writer'},
    },
  }),
  useTheme: () => ({appearance: {dataColors: []}}),
  useTranslation: () => ({t: (key: string) => key}),
}));

/** The page's own question to the server, instead of the answers above. */
let realAccess = false;
vi.mock('@/lib/useCanWrite', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/useCanWrite')>();
  return {
    ...actual,
    usePageAccess: (id: string) => realAccess ? actual.usePageAccess(id)
      : {access: accessPending ? 'waiting' : writable ? 'yes' : 'no', confirmed: writable && !permissionPending},
  };
});

vi.mock('@/blockeditor/BlockEditor', async importOriginal => {
  const actual = await importOriginal<typeof import('@/blockeditor/BlockEditor')>();
  return {BlockEditor: (props: React.ComponentProps<typeof actual.BlockEditor>) => {
    loadedDoc = props.doc;
    return realEditor ? <actual.BlockEditor {...props} /> : <div data-testid="block-editor" />;
  }};
});

vi.mock('@/blockeditor/saver', async importOriginal => {
  const actual = await importOriginal<typeof import('@/blockeditor/saver')>();
  return {
    SaveRetryLimitError: actual.SaveRetryLimitError,
    connectPageSaver: (doc: Y.Doc, _awareness: unknown, options: ConnectSaverOptions) => {
      saverOptions = options;
      const editBeforeBinding = beforeSaverBind; beforeSaverBind = undefined;
      editBeforeBinding?.(doc);
      const saves = trackedSaves;
      if (realSaver) {
        const save = options.save;
        options.save = input => {
          const work = Promise.resolve(save(input));
          saves.push(work);
          return work;
        };
      }
      if (realSaver) return actual.connectPageSaver(doc, null, {...options, debounceMs: saverDebounceMs});
      return {disconnect: vi.fn(), isSaver: () => true, observeServerSnapshot};
    },
  };
});

/** Other tabs of this browser are connected with real channels while this is set. */
let tabs = false;
vi.mock('@/blockeditor/provider', async importOriginal => {
  const actual = await importOriginal<typeof import('@/blockeditor/provider')>();
  return {connectBroadcast: (...args: Parameters<typeof actual.connectBroadcast>) => tabs ? actual.connectBroadcast(...args) : {disconnect: vi.fn()}};
});

vi.mock('@/blockeditor/relay', () => ({
  connectPageRelay: (doc: Y.Doc, _id: unknown, _client: unknown, accept: (update: Uint8Array) => boolean) => { acceptRelay = accept; return {disconnect: relay?.join(doc, accept) ?? vi.fn()}; },
}));

vi.mock('@/blockeditor/awareness', () => ({
  blockSelection: vi.fn(),
  connectPageAwareness: () => ({awareness: null, disconnect: vi.fn(), setSelection: vi.fn()}),
}));

vi.mock('@/lib/openAwareness', () => ({
  openAwareness: () => null,
  registerOpenAwareness: () => vi.fn(),
  subscribeOpenAwareness: () => vi.fn(),
}));

vi.mock('@/blockeditor/reactiveBlocks', () => ({registerReactiveBlocks: vi.fn()}));
vi.mock('@/blockeditor/kit', () => ({registerArtifactKit: vi.fn()}));
vi.mock('@/components/database/InlineDatabaseBlock', () => ({registerDatabaseBlock: vi.fn()}));
vi.mock('@/components/database/DatabaseFormBlock', () => ({registerDatabaseFormBlock: vi.fn()}));

vi.mock('@/blockeditor/FormBlockView', async () => {
  const {createContext} = await import('react');
  return {
    FormOriginContext: createContext<string | undefined>(undefined),
    formOriginUrl: () => undefined,
    registerFormBlock: vi.fn(),
  };
});

vi.mock('@/components/PageContextMenu', () => ({
  PageContextMenu: ({children}: {children: React.ReactNode}) => children,
}));
vi.mock('@/components/ExportBooksDialog', () => ({ExportBooksDialog: () => null}));
vi.mock('@/components/database/DatabaseView', () => ({DatabaseView: () => null}));
vi.mock('@/lib/pageIcon', () => ({hydratePageIcons: () => {}, usePageIcon: () => null, writePageIcon: () => {}}));
vi.mock('@/components/PageProperties', () => ({PageProperties: () => null}));
vi.mock('@/components/PageHeaderControls', () => ({PageHeaderControls: () => null}));
vi.mock('@/components/PageCover', () => ({PageCoverBanner: () => null}));
vi.mock('@/components/presence/PresenceAvatars', () => ({PresenceAvatars: () => null}));
vi.mock('@/components/presence/RemoteCursors', () => ({RemoteCursors: () => null}));
vi.mock('@/components/review/SuggestHost', () => ({SuggestHost: () => null}));
vi.mock('@/components/review/BlockReviewMarkers', () => ({BlockReviewMarkers: () => null}));
let header: React.ComponentProps<typeof import('../pageChrome').PageHeader>;
vi.mock('@/screens/pageChrome', () => ({PageHeader: (props: typeof header) => {
  header = props;
  return null;
}}));

vi.mock('@/components/appearance/PageCustomiseBody', () => ({
  usePageHasBackground: () => false,
  usePageThemeStyle: () => undefined,
}));
vi.mock('@/lib/pageFullWidth', () => ({usePageFullWidth: () => false}));
vi.mock('@/lib/pageFont', () => ({pageFontStyle: () => undefined, usePageFonts: () => undefined}));
vi.mock('@/plugins', () => ({pageHasPluginManifest: () => false}));
vi.mock('@/lib/pageDocActions', () => ({registerPageDocActions: (_id: string, actions: import('@/lib/pageDocActions').PageDocActions) => { registeredActions = actions; return () => { if (registeredActions === actions) registeredActions = undefined; }; }}));
vi.mock('@/components/HeldPageCover', () => ({default: ({typedBy, onDiscard}: {typedBy: string; onDiscard: (whose?: string) => void}) => <button data-testid="cover" onClick={() => onDiscard()}>{typedBy}</button>}));
/** The document that each open page shows now. */
const shown = new Map<string, Y.Doc>();
vi.mock('@/lib/aiBridge', () => ({registerBlockEditorDoc: (id: string, doc: Y.Doc) => { shown.set(id, doc); return () => { if (shown.get(id) === doc) shown.delete(id); }; }, getBlockEditorDoc: (id: string) => shown.get(id), getPageIdForDoc: (doc: Y.Doc) => [...shown].find(([, open]) => open === doc)?.[0]}));

import BlockPageDocument from '../BlockPageDocument';
import {heldDoc, openDoc} from '@/lib/openDocs';
import {connectBroadcast} from '@/blockeditor/provider';

const emptySnapshot = (): PageSnapshot => ({editorjs: {blocks: []}, values: [], names: []});

type BlockJSON = Parameters<typeof createDoc>[0] extends (infer B)[] | undefined ? B : never;

async function snapshotWithParagraph(text = ''): Promise<PageSnapshot> {
  return projectBlockPageSnapshot(
    createDoc([{id: 'p', type: 'paragraph', text}]),
    emptySnapshot(),
  );
}

async function renderDocument(pageId: string, initial: PageSnapshot, onSave: (snapshot: PageSnapshot) => Promise<void>): Promise<void> {
  render(
    <BlockPageDocument
      pageId={pageId}
      onLoad={() => Promise.resolve(initial)}
      onSave={onSave}
    />,
  );
  await waitFor(() => {
    expect(loadedDoc).not.toBeNull();
    expect(saverOptions).not.toBeNull();
  });
}

beforeEach(() => {
  realSaver = false;
  trackedSaves = [];
  realEditor = false;
  saverDebounceMs = 10;
  beforeSaverBind = undefined;
  writable = true;
  realAccess = false;
  permissionPending = false;
  accessPending = false;
  observeServerSnapshot.mockClear();
  relay = undefined;
  tabs = false;
  loadedDoc = null;
  saverOptions = null;
  client = {
    getInstanceInfo: vi.fn().mockResolvedValue({
      guestAccess: 'write',
      ownerSubject: null,
      you: {name: 'Test Writer', subject: 'test-writer', verifiedVia: 'local'},
      youRole: 'owner',
    }),
  } as unknown as DataClient;
});

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('BlockPageDocument save checkpoint', () => {
  it('re-sends a rejected snapshot and reports Saved only after the retry persists', async () => {
    const initial = await snapshotWithParagraph();
    const failure = new Error('transient save failure');
    let resolveRetry!: () => void;
    const onSave = vi
      .fn<(snapshot: PageSnapshot) => Promise<void>>()
      .mockRejectedValueOnce(failure)
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        resolveRetry = resolve;
      }));
    await renderDocument('retry-page', initial, onSave);

    act(() => {
      const text = blockText(findBlock(loadedDoc!, 'p')!.block)!;
      loadedDoc!.transact(() => text.insert(text.length, 'x'), 'local');
    });

    let rejected: unknown;
    await act(async () => {
      try {
        await Promise.resolve(saverOptions!.save());
      } catch (error) {
        rejected = error;
      }
    });
    expect(rejected).toBe(failure);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(pageSaveStatus('retry-page')).toBe('save failed');

    let retry!: Promise<void>;
    act(() => {
      retry = Promise.resolve(saverOptions!.save());
    });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1][0]).toEqual(onSave.mock.calls[0][0]);
    expect(pageSaveStatus('retry-page')).toBe('saving');

    await act(async () => {
      resolveRetry();
      await retry;
    });
    expect(pageSaveStatus('retry-page')).toBe('saved');
  });

  it('keeps a failed body save visible across a successful rename until the body persists', async () => {
    const {ConnectedPageDocument} = await import('../ConnectedPageDocument');
    const id = 'rename-after-failure';
    const page = {id, name: 'Before', data: await snapshotWithParagraph('base'), properties: {},
      updatedAt: '2026-01-01', createdAt: '2026-01-01', hostedDatabaseId: null,
      databaseId: null, parentId: null, deletedAt: null};
    client.getPage = async () => page;
    client.subscribePage = () => () => {};
    client.renamePage = vi.fn(async () => ({...page, name: 'After'}));
    client.savePage = vi.fn<DataClient['savePage']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async input => ({...page, name: 'After', data: input.data}));
    await act(async () => { render(<ConnectedPageDocument pageId={id} />); });
    act(() => blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(0, 'local '));
    await act(async () => { await expect(saverOptions!.save()).rejects.toThrow('offline'); });
    expect(pageSaveStatus(id)).toBe('save failed');

    await act(async () => {
      header.onTitleChange!('After');
      header.onTitleActiveChange!(false);
    });
    expect(client.renamePage).toHaveBeenCalledWith(id, 'After');
    expect(pageSaveStatus(id)).toBe('save failed');
    expect(anyPageSavePending()).toBe(true);

    await act(async () => { await saverOptions!.save(); });
    expect(client.savePage).toHaveBeenCalledTimes(2);
    expect(pageSaveStatus(id)).toBe('saved');
  });

  it('keeps the genuine identical-snapshot no-op skip', async () => {
    const initial = await snapshotWithParagraph('unchanged');
    const onSave = vi.fn<(snapshot: PageSnapshot) => Promise<void>>().mockResolvedValue(undefined);
    await renderDocument('no-op-page', initial, onSave);

    await act(async () => {
      await Promise.resolve(saverOptions!.save());
    });

    expect(onSave).not.toHaveBeenCalled();
    expect(pageSaveStatus('no-op-page')).toBe('saved');
  });

  it('re-sends identical cached state when the saver detects a durable regression', async () => {
    const initial = await snapshotWithParagraph('retained');
    const onSave = vi.fn<(snapshot: PageSnapshot) => Promise<void>>().mockResolvedValue(undefined);
    await renderDocument('repair-page', initial, onSave);
    const onCaptured = vi.fn();
    await act(async () => { await saverOptions!.save({repair: true, onCaptured}); });
    expect(btoa(String.fromCharCode(...onCaptured.mock.calls[0][0]))).toBe((onSave.mock.calls[0][0].blockdoc as BlockDocSnapshot).update);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toEqual(initial);
  });


  it('passes full incoming snapshot bytes to the saver even when the merge is a no-op', async () => {
    const initial = await snapshotWithParagraph('unchanged');
    const onSave = vi.fn<(snapshot: PageSnapshot) => Promise<void>>().mockResolvedValue(undefined);
    const onLoad = () => Promise.resolve(initial);
    const view = render(<BlockPageDocument pageId="incoming-page" onLoad={onLoad} onSave={onSave} />);
    expect(view.container.querySelector('[data-document-page="incoming-page"]'), 'the assistant looks for this').not.toBeNull();
    await waitFor(() => expect(saverOptions).not.toBeNull());
    view.rerender(<BlockPageDocument pageId="incoming-page" onLoad={onLoad} onSave={onSave}
      incoming={{version: 1, data: initial}} />);
    await waitFor(() => expect(observeServerSnapshot).toHaveBeenCalledTimes(1));
    const bytes = observeServerSnapshot.mock.calls[0][0] as Uint8Array;
    const blockdoc = initial.blockdoc as {update: string};
    expect(btoa(String.fromCharCode(...bytes))).toBe(blockdoc.update);
  });

  it.each([true,false])('C5-JSON original stale agent append and next keystroke, revision-aware=%s', async aware => {
    const {revisionTestStore} = await import('@openbook/revision-test');
    const {PageRevisionConflictError, modifyPage} = await import('@book.dev/sdk');
    const store = await revisionTestStore();
    try {
      realSaver = true;
      const initial = await snapshotWithParagraph('base');
      const base = await store.upsertPage({name: 'json-page', data: initial});
      const staleAgentWrite = appendTextToSnapshot(initial, 'agent addition', 'agent');
      let durable = initial;
      let committed!: () => void;
      let saved = new Promise<void>(resolve => { committed = resolve; });
      const onSave = vi.fn(async (snapshot: PageSnapshot) => {
        durable = (await store.upsertPage({id: base.id, name: base.name, data: snapshot})).data;
        committed();
      });
      const onLoad = () => Promise.resolve(initial);
      const view = render(<BlockPageDocument pageId={base.id} onLoad={onLoad} onSave={onSave} />);
      await waitFor(() => { expect(loadedDoc).not.toBeNull(); expect(saverOptions).not.toBeNull(); });
      vi.useFakeTimers();
      act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' user edit'); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10); await saved; });
      expect(onSave).toHaveBeenCalledTimes(1);
      expect((durable.blockdoc as BlockDocSnapshot).blocks[0].text?.[0].t).toBe('base user edit');
      if(aware) await expect(store.upsertPage({...base, data: staleAgentWrite, expectedRev: base.rev})).rejects.toBeInstanceOf(PageRevisionConflictError);
      const agent = aware ? await modifyPage({getPage: id => store.getPage(id), savePage: input => store.upsertPage(input)}, base.id,
        page => ({...page, data: appendTextToSnapshot(page.data, 'agent addition', 'agent')})) : await store.upsertPage({...base,data:staleAgentWrite});
      const retained=aware?'base user edit':'base';
      durable = agent.data;
      view.rerender(<BlockPageDocument pageId={base.id} onLoad={onLoad} onSave={onSave}
        incoming={{version: 1, data: agent.data}} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      const reload = decodeSnapshot((await store.readFresh(base.id))!.data.blockdoc as BlockDocSnapshot);
      try {
        expect(blockText(findBlock(reload, 'p')!.block)!.toString()).toBe(retained);
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(blockText(findBlock(loadedDoc!, 'p')!.block)!.toString()).toBe(retained);
        expect(blockText(findBlock(loadedDoc!, 'agent-0')!.block)!.toString()).toBe('agent addition');
        expect(blockText(findBlock(reload, 'agent-0')!.block)!.toString()).toBe('agent addition');
      } finally { reload.destroy(); }
      saved = new Promise<void>(resolve => { committed = resolve; });
      act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(retained.length, '!'); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10); await saved; });
      expect(onSave).toHaveBeenCalledTimes(2);
      expect((durable.blockdoc as BlockDocSnapshot).blocks[0].text?.[0].t).toBe(retained+'!');
      const afterTyping = decodeSnapshot((await store.readFresh(base.id))!.data.blockdoc as BlockDocSnapshot);
      try {
        expect(blockText(findBlock(afterTyping, 'agent-0')!.block)!.toString()).toBe('agent addition');
        expect(blockText(findBlock(afterTyping, 'p')!.block)!.toString()).toBe(retained+'!');
      } finally { afterTyping.destroy(); }
    } finally { await disconnectSaves(cleanup); await store.close(); }
  }, 30_000);

});


it('C5 A1 seeds a JSON-only page on teardown without waiting for typing', async () => {
  realSaver = true;
  const binary = await snapshotWithParagraph('JSON page');
  const initial = {...binary, blockdoc: {...binary.blockdoc as BlockDocSnapshot, update: undefined}};
  const save = vi.fn(async () => undefined);
  await renderDocument('json-seed', initial, save);
  await act(async () => { cleanup(); });
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect((save.mock.calls[0] as unknown as [PageSnapshot])[0].blockdoc).toHaveProperty('update', expect.any(String));
});

it.each(['legacy', 'null', 'binary', 'empty', 'bad-base64', 'bad-update'])('C5 B4/B5 opens %s without losing the fallback or adding legacy seed saves', async kind => {
  realSaver = true;
  const binary = await snapshotWithParagraph('fallback');
  const initial = kind === 'null' ? null : kind === 'legacy' ? {editorjs: {blocks: [{type: 'paragraph', data: {text: 'fallback'}}]}, values: [], names: []} :
    {...binary, blockdoc: {...binary.blockdoc as BlockDocSnapshot, update: kind === 'empty' ? '' : kind === 'bad-base64' ? '%%%' : kind === 'bad-update' ? '/w==' : (binary.blockdoc as BlockDocSnapshot).update}};
  const save = vi.fn<(snapshot: PageSnapshot) => Promise<void>>().mockResolvedValue(undefined);
  // Corrupt updates need an asynchronous JSON seed after load. Keep that
  // real work inside act so teardown sees the installed document and saver.
  const seed = vi.spyOn(await import('@/blockeditor/jsonSeed'), 'seedJsonPage');
  const load = Promise.resolve(initial);
  try {
    render(<BlockPageDocument pageId={`load-${kind}`} onLoad={() => load} onSave={save} />);
    await act(async () => {
      await load;
      await seed.mock.results[0]?.value;
    });
  } finally { seed.mockRestore(); }
  expect(loadedDoc).not.toBeNull();
  if (!['legacy', 'null'].includes(kind)) expect(blockText(findBlock(loadedDoc!, 'p')!.block)!.toString()).toBe('fallback');
  await act(async () => { cleanup(); });
  expect(save).toHaveBeenCalledTimes(['legacy', 'null', 'binary'].includes(kind) ? 0 : 1);
});

it.each([false, true])('foreign seed response adopts only when there is no unsaved typing (typed=%s)', async typed => {
  const {PageRevisionConflictError} = await import('@book.dev/sdk');
  realSaver = true;
  const server = await snapshotWithParagraph('base');
  const initial = {...server, blockdoc: {...server.blockdoc as BlockDocSnapshot, update: undefined}};
  const error = new PageRevisionConflictError({id: 'seed-conflict', name: 'seed', rev: 2, data: server,
    properties: {}, parentId: null, databaseId: null, hostedDatabaseId: null, deletedAt: null, createdAt: '', updatedAt: ''}, 'foreign-history');
  const save = vi.fn(async () => { throw error; });
  await renderDocument('seed-conflict', initial, save);
  if (typed) act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' local'); });
  await act(async () => { await Promise.resolve(saverOptions!.save({repair: true})).catch(() => undefined); });
  await waitFor(() => expect(pageSaveStatus('seed-conflict')).toBe(typed ? 'conflict' : 'saved'));
  expect(blockText(findBlock(loadedDoc!, 'p')!.block)!.toString()).toBe(typed ? 'base local' : 'base');
  expect(save).toHaveBeenCalledTimes(1);
});


// Two devices open a page in the old format, both before anyone has stored it as blocks.
describe('an old page with a link, open on two devices', () => {
  const legacy = {...emptySnapshot(), editorjs: {blocks: [
    {type: 'paragraph', data: {text: 'Before the link'}}, {type: 'subpage', data: {pageId: 'linked'}}, {type: 'paragraph', data: {text: 'After the link'}},
  ]}} as unknown as PageSnapshot;

  /** Sends every edit to everyone who has joined, and to who joins later what was missed, as the server does. */
  async function liveEditing() {
    const Y = await import('yjs');
    const peers = new Set<{doc: Y.Doc; accept: (update: Uint8Array) => boolean}>(), seen = new Y.Doc();
    const deliver = (peer: {doc: Y.Doc; accept: (update: Uint8Array) => boolean}, update: Uint8Array) => { if (peer.accept(update)) Y.applyUpdate(peer.doc, update, 'net'); };
    return {join(doc: Y.Doc, accept: (update: Uint8Array) => boolean) {
      const peer = {doc, accept};
      const send = (update: Uint8Array, origin: unknown) => {
        if (origin === 'net' || origin === 'server') return;
        Y.applyUpdate(seen, update);
        for (const other of peers) if (other !== peer) deliver(other, update);
      };
      peers.add(peer);
      doc.on('update', send);
      deliver(peer, Y.encodeStateAsUpdate(seen, Y.encodeStateVector(doc)));
      return () => { peers.delete(peer); doc.off('update', send); };
    }};
  }

  /** What 4.6.3 does: one author for every conversion, live from the start. */
  async function oldApp(title: string, page: () => import('@book.dev/sdk').StoredPage) {
    const Y = await import('yjs');
    const {createSeededDoc, migrateLegacyBlocks} = await import('@/blockeditor/model');
    const {hasForeignRoot, sharesHistory} = await import('@/blockeditor/jsonSeed');
    const device = {doc: createSeededDoc(migrateLegacyBlocks((legacy.editorjs as {blocks: never[]}).blocks, {pageLabels: new Map([['linked', title]])}), `mig-${page().id}`), typed: false, conflict: false,
      receive(data: PageSnapshot) {
        const update = Uint8Array.from(atob((data.blockdoc as BlockDocSnapshot).update), (c) => c.charCodeAt(0));
        if (sharesHistory(device.doc, update)) Y.applyUpdate(device.doc, update, 'server');
        else if (device.typed) device.conflict = true;
        else device.doc = decodeSnapshot(data.blockdoc as BlockDocSnapshot);
      },
      async save(rev?: number) {
        if (!device.conflict) await client.savePage({id: page().id, name: 'Old', revisionAware: true, expectedRev: rev, data: {...legacy, editor: 'blocks', blockdoc: encodeSnapshot(device.doc)}}).catch((error) => device.receive(error.page.data));
      }};
    relay!.join(device.doc, (update) => !hasForeignRoot(device.doc, update));
    return device;
  }

  async function setting() {
    const {PgliteDb, PageStore} = await import('@openbook/revision-test');
    const db = await PgliteDb.create('memory://'), store = new PageStore(db); await store.migrate();
    let page = await store.upsertPage({data: legacy});
    const firstRev = page.rev;
    const listeners = new Set<(p: typeof page) => void>();
    const linked = {title: null as string | null};
    let hold: Promise<void> | undefined;
    client.getPage = async (id) => {
      if (id !== 'linked') return page;
      if (linked.title === null) throw new Error('not allowed');
      return {...page, id, name: linked.title};
    };
    client.subscribePage = (_id, handlers) => { listeners.add(handlers.onPage!); return () => listeners.delete(handlers.onPage!); };
    client.savePage = async (input) => { await hold; page = await store.upsertPage({...input, id: page.id}); act(() => { for (const notify of listeners) notify(page); }); return page; };
    realSaver = true;
    relay = await liveEditing();
    const {default: Connected} = await import('../ConnectedPageDocument');
    const views: Array<ReturnType<typeof render>> = [];
    return {
      firstRev, page: () => page, listeners,
      holdSaves() { let release!: () => void; hold = new Promise((resolve) => { release = resolve; }); return () => { hold = undefined; release(); }; },
      /** Opens the page on a device that reads this title, or can't read the linked page. */
      async open(title: string | null, as = page.id) {
        linked.title = title; loadedDoc = null;
        views.push(render(<Connected pageId={as}/>));
        await waitFor(() => expect(loadedDoc).not.toBeNull());
        return loadedDoc!;
      },
      stored: async () => lines(decodeSnapshot((await store.getPage(page.id))!.data.blockdoc as BlockDocSnapshot)),
      async close() { await disconnectSaves(() => views.forEach((view) => view.unmount())); await db.close(); },
    };
  }
  const lines = (doc: Y.Doc): string[] => encodeSnapshot(doc).blocks.map((block) => (block.text ?? []).map((run) => run.t).join(''));
  const type = (doc: Y.Doc, at: number, text: string) => act(() => blockText(doc.getArray<Y.Map<unknown>>('blocks').get(at))!.insert(0, text));
  const settle = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 400); }));

  it.each([['can not read the linked page', null, 'Roses'], ['read it before it was renamed', 'Roses', 'Red roses']] as const)('one of which %s: nothing lands in the wrong place, nothing appears twice', async (_, one, two) => {
    const {open, holdSaves, stored, page, close} = await setting();
    try {
      const release = holdSaves();
      const first = await open(one), second = await open(two);
      expect(lines(first)).not.toEqual(lines(second));
      type(first, 0, 'FIRST '); type(second, 2, 'SECOND '); type(first, 2, 'ALSO ');
      const mine = ['FIRST Before the link', lines(first)[1], 'ALSO After the link'], theirs = ['Before the link', lines(second)[1], 'SECOND After the link'];
      expect(lines(first)).toEqual(mine); expect(lines(second)).toEqual(theirs);
      release(); await settle();
      // One is stored. The other is asked, with its own typing still on the screen.
      const kept = await stored();
      expect([mine, theirs]).toContainEqual(kept);
      expect([lines(first), lines(second)]).toEqual([mine, theirs]);
      expect(pageSaveStatus(page().id)).toBe('conflict');
    } finally { await close(); }
  }, 30_000);

  // A status belongs to a page's id, so each device opens the page under an id of its own here.
  it.each([3, 6, 17, 18])('typing at any moment: whoever isn\'t stored is told (order %i)', async (seed) => {
    const {open, stored, close} = await setting();
    let state = seed + 1;
    const pick = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return (state >>> 8) % n; };
    const pause = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, [0, 1, 30, 300, 700, 1100][pick(6)]); }));
    try {
      await open('Roses', 'one'); await open('Red roses', 'two');
      const typed = {one: '', two: ''};
      for (let i = 0; i < 2 + pick(4); i++) {
        const who = i < 2 && pick(3) ? (['one', 'two'] as const)[i] : (['one', 'two'] as const)[pick(2)];
        const at = 2 * pick(2);
        type(shown.get(who)!, at, `${who}${i} `); typed[who] += `${who}${i} `;
        await pause();
      }
      await waitFor(() => expect([pageSaveStatus('one'), pageSaveStatus('two')]).not.toContain('saving'), {timeout: 5000});
      await settle();
      const kept = (await stored()).join('\n');
      const told = Object.fromEntries((['one', 'two'] as const).map((who) => [who, typed[who].split(' ').filter(Boolean).some((word) => !kept.includes(word))]));
      for (const who of ['one', 'two'] as const) expect(pageSaveStatus(who) === 'conflict', who).toBe(told[who]);
      expect(kept.match(/Before/g)).toHaveLength(1);
    } finally { await close(); }
  }, 30_000);

  it('that read the same title: both edits are kept, and they go on live', async () => {
    const {open, holdSaves, stored, close} = await setting();
    try {
      const release = holdSaves();
      const first = await open('Roses'), second = await open('Roses');
      type(first, 0, 'FIRST '); type(second, 2, 'SECOND ');
      release(); await settle();
      const both = ['FIRST Before the link', '📄 Roses', 'SECOND After the link'];
      expect([lines(first), lines(second), await stored()]).toEqual([both, both, both]);
      const again = holdSaves();
      type(first, 2, 'LIVE ');
      expect(lines(second)[2]).toBe('LIVE SECOND After the link');
      again(); await settle();
      expect((await stored())[2]).toBe('LIVE SECOND After the link');
    } finally { await close(); }
  }, 30_000);

  it.each((['Roses', 'Red roses'] as const).flatMap((title) => [['new', title], ['old', title]] as const))('one of them on 4.6.3, the %s one stores first (it read "%s"): nothing in the wrong place, nothing twice', async (first, title) => {
    const {open, holdSaves, stored, page, listeners, firstRev, close} = await setting();
    try {
      const release = holdSaves();
      const old = await oldApp(title, page);
      const fresh = await open('Roses');
      listeners.add((next) => old.receive(next.data));
      old.typed = true; type(old.doc, 2, 'OLD '); type(fresh, 0, 'NEW ');
      const oldLines = ['Before the link', `📄 ${title}`, 'OLD After the link'], newLines = ['NEW Before the link', '📄 Roses', 'After the link'];
      expect(lines(old.doc)).toEqual(oldLines); expect(lines(fresh)).toEqual(newLines);
      if (first === 'old') { const saving = old.save(firstRev); release(); await saving; } else release();
      await settle();
      await old.save(firstRev);
      expect(await stored()).toEqual(first === 'old' ? oldLines : newLines);
      // The other one is asked. What it typed goes on arriving, and stays out.
      if (first === 'old') expect(pageSaveStatus(page().id)).toBe('conflict'); else expect(old.conflict).toBe(true);
      type(old.doc, 2, 'MORE '); type(fresh, 0, 'MORE ');
      await old.save(page().rev); await settle();
      expect(lines(old.doc)).toEqual([oldLines[0], oldLines[1], `MORE ${oldLines[2]}`]);
      expect(lines(fresh)).toEqual([`MORE ${newLines[0]}`, ...newLines.slice(1)]);
      expect(await stored()).toEqual(first === 'old' ? lines(old.doc) : lines(fresh));
    } finally { await close(); }
  }, 30_000);
});

it.each([false, true])('EditorJS-only replacement adopts unless there is unsaved typing (typed=%s)', async typed => {
  realSaver = true;
  const initial = await snapshotWithParagraph('base');
  const save = vi.fn(async () => {});
  const load = async () => initial;
  const view = render(<BlockPageDocument pageId="legacy-replace" onLoad={load} onSave={save} />);
  await waitFor(() => expect(loadedDoc).not.toBeNull());
  if (typed) act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' local'); });
  const replacement = {...initial, blockdoc: undefined, editor: undefined, editorjs: {blocks: [{id: 'restored', type: 'paragraph', data: {text: 'restored'}}]}};
  view.rerender(<BlockPageDocument pageId="legacy-replace" onLoad={load} onSave={save} incoming={{version: 2, replace: true, data: replacement}} />);
  await waitFor(() => expect(pageSaveStatus('legacy-replace')).toBe(typed ? 'conflict' : 'saved'));
  const {encodeSnapshot} = await import('@/blockeditor/model');
  expect(JSON.stringify(encodeSnapshot(loadedDoc!).blocks)).toContain(typed ? 'base local' : 'restored');
});


it.each(['event', 'relay'] as const)('a foreign seed arriving by %s silently adopts canonical state before typing', async transport => {
  realSaver = true;
  const canonical = await snapshotWithParagraph('canonical');
  const initial = {...canonical, blockdoc: {...canonical.blockdoc as BlockDocSnapshot, update: undefined}};
  let latest = initial;
  const load = async () => latest;
  const save = vi.fn(async () => {});
  const view = render(<BlockPageDocument pageId="foreign-event" onLoad={load} onSave={save} />);
  await waitFor(() => expect(loadedDoc).not.toBeNull());
  const original = loadedDoc;
  latest = canonical as typeof initial;
  if (transport === 'event') view.rerender(<BlockPageDocument pageId="foreign-event" onLoad={load} onSave={save} incoming={{version: 2, data: canonical}} />);
  else {
    const update = Uint8Array.from(atob((canonical.blockdoc as BlockDocSnapshot).update), c => c.charCodeAt(0));
    await act(async () => { expect(acceptRelay!(update)).toBe(false); });
  }
  await waitFor(() => expect(loadedDoc).not.toBe(original));
  expect(loadedDoc!.getArray('blocks').length).toBe(1);
  expect(pageSaveStatus('foreign-event')).toBe('saved');
  expect(save).not.toHaveBeenCalled();
});

it('an own edit covered by a peer snapshot is not an unsaved conflict on replacement', async () => {
  realSaver = true;
  const initial = await snapshotWithParagraph('base'), load = async () => initial;
  const save = vi.fn(async () => {});
  const view = render(<BlockPageDocument pageId="confirmed-own" onLoad={load} onSave={save} />);
  await waitFor(() => expect(loadedDoc).not.toBeNull());
  act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' confirmed'); });
  const covered = await projectBlockPageSnapshot(loadedDoc!, initial);
  view.rerender(<BlockPageDocument pageId="confirmed-own" onLoad={load} onSave={save} incoming={{version: 2, data: covered}} />);
  const replacement = {...initial, blockdoc: undefined, editorjs: {blocks: [{type: 'paragraph', data: {text: 'restored'}}]}};
  view.rerender(<BlockPageDocument pageId="confirmed-own" onLoad={load} onSave={save} incoming={{version: 3, replace: true, data: replacement}} />);
  expect(pageSaveStatus('confirmed-own')).toBe('saved');
  const {encodeSnapshot} = await import('@/blockeditor/model');
  expect(JSON.stringify(encodeSnapshot(loadedDoc!).blocks)).toContain('restored');
});

it('R5 a foreign-history refusal retains relayed peer typing and never acknowledges the refused capture', async () => {
  realSaver = true;
  const initial = await snapshotWithParagraph('base');
  const Y = await import('yjs');
  const {encodeSnapshot} = await import('@/blockeditor/model');
  const serverDoc = createDoc([{id: 'p', type: 'paragraph', text: 'replacement'}]);
  const server = {...initial, blockdoc: encodeSnapshot(serverDoc)};
  serverDoc.destroy();
  const {PageRevisionConflictError} = await import('@book.dev/sdk');
  const error = new PageRevisionConflictError({id: 'peer-conflict', data: server} as import('@book.dev/sdk').StoredPage, 'foreign-history');
  const save = vi.fn(async () => { throw error; });
  await renderDocument('peer-conflict', initial, save);
  const peer = decodeSnapshot(initial.blockdoc as BlockDocSnapshot);
  blockText(findBlock(peer, 'p')!.block)!.insert(4, ' peer typing');
  act(() => Y.applyUpdate(loadedDoc!, Y.encodeStateAsUpdate(peer), 'remote'));
  peer.destroy();
  await expect(saverOptions!.save({repair: true})).rejects.toBe(error);
  await waitFor(() => expect(pageSaveStatus('peer-conflict')).toBe('conflict'));
  expect(blockText(findBlock(loadedDoc!, 'p')!.block)!.toString()).toBe('base peer typing');
});


it('R8 conflict offers local export and confirmed reload, and guards closing the tab', async () => {
  realSaver = true;
  const initial = await snapshotWithParagraph('base');
  const {encodeSnapshot} = await import('@/blockeditor/model');
  const serverDoc = createDoc([{id: 'p', type: 'paragraph', text: 'replacement'}]);
  const server = {...initial, blockdoc: encodeSnapshot(serverDoc)}; serverDoc.destroy();
  const {PageRevisionConflictError} = await import('@book.dev/sdk');
  const page = {id: 'recover-conflict', data: server} as import('@book.dev/sdk').StoredPage;
  const error = new PageRevisionConflictError(page, 'foreign-history');
  client.getPage = vi.fn(async () => page);
  await renderDocument('recover-conflict', initial, vi.fn(async () => { throw error; }));
  act(() => blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' local typing'));
  await act(async () => { await Promise.resolve(saverOptions!.save({repair: true})).catch(() => undefined); });
  await waitFor(() => expect(pageSaveStatus('recover-conflict')).toBe('conflict'));
  expect(registeredActions?.conflict?.exportLocal).toEqual(expect.any(Function));
  expect(registeredActions?.conflict?.reload).toEqual(expect.any(Function));
  await registeredActions!.conflict!.exportLocal!();
  expect(downloadLocal).toHaveBeenLastCalledWith(expect.stringMatching(/-local-copy\.json$/),expect.stringContaining('local typing'),'application/json');
  confirmChoice.mockResolvedValueOnce(false);
  await act(async()=>{await registeredActions!.conflict!.reload!();});
  expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe('base local typing');
  expect(pageSaveStatus('recover-conflict')).toBe('conflict');
  const close = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(close);
  expect(close.defaultPrevented).toBe(true);
  await act(async () => { await registeredActions!.conflict!.reload!(); });
  await waitFor(() => expect(blockText(findBlock(loadedDoc!, 'p')!.block)!.toString()).toBe('replacement'));
  expect(pageSaveStatus('recover-conflict')).toBe('saved');
  const after = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
});


it('R2.1 a covering forced replacement clears an existing conflict and all guards',async()=>{
  realSaver=true;
  const initial=await snapshotWithParagraph('base'),load=async()=>initial,save=vi.fn(async()=>{});
  const view=render(<BlockPageDocument pageId="covered-forced" onLoad={load} onSave={save}/>);
  await waitFor(()=>expect(loadedDoc).not.toBeNull());vi.useFakeTimers();
  act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(4,' local'));
  const covered=await projectBlockPageSnapshot(loadedDoc!,initial);
  view.rerender(<BlockPageDocument pageId="covered-forced" onLoad={load} onSave={save} incoming={{version:2,replace:true,data:initial}}/>);
  expect(pageSaveStatus('covered-forced')).toBe('conflict');
  view.rerender(<BlockPageDocument pageId="covered-forced" onLoad={load} onSave={save} incoming={{version:3,replace:true,data:covered}}/>);
  expect(pageSaveStatus('covered-forced')).toBe('saved');expect(registeredActions?.conflict).toBeUndefined();
  const close=new Event('beforeunload',{cancelable:true});window.dispatchEvent(close);expect(close.defaultPrevented).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it.each(['restore','import','old-tab replacement'])('R2.3 a viewer adopts %s without conflict or leave guards',async source=>{
  realSaver=true;writable=false;
  const binary=await snapshotWithParagraph('base');
  const initial={...binary,blockdoc:{...binary.blockdoc as BlockDocSnapshot,update:undefined}},load=async()=>initial,save=vi.fn(async()=>{});
  const view=render(<BlockPageDocument pageId="viewer-replace" onLoad={load} onSave={save}/>);
  await waitFor(()=>expect(loadedDoc).not.toBeNull());
  const Y=await import('yjs');const peer=new Y.Doc();Y.applyUpdate(peer,Y.encodeStateAsUpdate(loadedDoc!));
  blockText(findBlock(peer,'p')!.block)!.insert(4,' relayed');
  act(()=>Y.applyUpdate(loadedDoc!,Y.encodeStateAsUpdate(peer),'remote'));peer.destroy();
  const replacement=await snapshotWithParagraph(source);
  view.rerender(<BlockPageDocument pageId="viewer-replace" onLoad={load} onSave={save} incoming={{version:2,replace:true,data:replacement}}/>);
  expect(pageSaveStatus('viewer-replace')).toBe('saved');expect(registeredActions?.conflict).toBeUndefined();
  expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe(source);
  const close=new Event('beforeunload',{cancelable:true});window.dispatchEvent(close);expect(close.defaultPrevented).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it.each(['fallback own restore','fallback peer restore','fallback import','foreign old replacement'].flatMap(source=>[false,true].map(unsaved=>({source,unsaved}))))('R3.1 $source through ConnectedPageDocument, unsaved=$unsaved',async ({source,unsaved})=>{
  realSaver=true;
  const initial=await snapshotWithParagraph('base');
  let page={id:'saved-replacement',name:'page',data:initial,rev:1,contentEpoch:1,properties:{},hostedDatabaseId:null,updatedAt:'t1'} as import('@book.dev/sdk').StoredPage;
  let event!: (p:typeof page)=>void;
  client.getPage=vi.fn(async()=>page);
  client.savePage=vi.fn(async input=>{page={...page,data:input.data!,rev:page.rev!+1};return page;});
  client.subscribePage=(_id,handlers)=>{event=handlers.onPage!;return ()=>{};};
  const {default:ConnectedPageDocument}=await import('../ConnectedPageDocument');
  render(<ConnectedPageDocument pageId={page.id}/>);
  await waitFor(()=>expect(loadedDoc).not.toBeNull());
  act(()=>loadedDoc!.transact(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(4,' typed'),'local'));
  await waitFor(()=>expect(client.savePage).toHaveBeenCalled());
  await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('saved'));
  const replacement=await snapshotWithParagraph(source);
  if(unsaved)act(()=>loadedDoc!.transact(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'UNSAVED '),'local'));
  act(()=>{page={...page,data:replacement,rev:page.rev!+1,contentEpoch:page.rev!+1};event(page);});
  await waitFor(()=>expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe(unsaved?'UNSAVED base typed':source));
  await waitFor(()=>expect(pageSaveStatus(page.id)).toBe(unsaved?'conflict':'saved'));
  await waitFor(()=>expect(!!registeredActions?.conflict).toBe(unsaved));
  const close=new Event('beforeunload',{cancelable:true});window.dispatchEvent(close);expect(close.defaultPrevented).toBe(unsaved);
});


it('R3.6c typing during confirmed conflict reload requires another confirmation',async()=>{
  realSaver=true;
  const initial=await snapshotWithParagraph('base'),server=await snapshotWithParagraph('replacement');
  const {PageRevisionConflictError}=await import('@book.dev/sdk');
  const page={id:'reload-race',data:server} as import('@book.dev/sdk').StoredPage;
  const error=new PageRevisionConflictError(page,'foreign-history');
  await renderDocument(page.id,initial,async()=>{throw error;});
  act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(4,' local'));
  await act(async()=>{await Promise.resolve(saverOptions!.save({repair:true})).catch(()=>{});});
  await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('conflict'));
  let release!:(page:import('@book.dev/sdk').StoredPage)=>void;
  client.getPage=vi.fn(()=>new Promise<import('@book.dev/sdk').StoredPage>(resolve=>{release=resolve;}));
  confirmChoice.mockClear();confirmChoice.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  let reload!:Promise<void>;
  await act(async()=>{reload=registeredActions!.conflict!.reload!();await Promise.resolve();});
  act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(10,' later'));
  await act(async()=>{release(page);await reload;});
  expect(confirmChoice).toHaveBeenCalledTimes(2);
  expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe('base local later');
  expect(pageSaveStatus(page.id)).toBe('conflict');
});


it.each((['main','head'] as const).flatMap(variant=>[
  {kind:'restore',sameHistory:false},{kind:'restore',sameHistory:true},
  {kind:'import',sameHistory:false},{kind:'import',sameHistory:true},
  {kind:'fallback restore',sameHistory:false},
].map(c=>({...c,variant,label:c.kind==='fallback restore'?'KNOWN VIOLATION C5-RESTORE-FALLBACK':'restore/import old-client parity'}))))('$label $variant $kind sameHistory=$sameHistory',async ({variant,kind,sameHistory})=>{
  realSaver=true;
  const {PgliteDb,reportRevisionProbe}=await import('@openbook/revision-test');
  const Store=variant==='main'?(await import('virtual:revision-main-store')).PageStore:(await import('@openbook/revision-test')).PageStore;
  const {default:OldConnected}=await import('virtual:revision-main-ui-ConnectedPageDocument');
  const {encodeSnapshot}=await import('@/blockeditor/model');
  const db=await PgliteDb.create('memory://'),store=new Store(db);await store.migrate();
  const initial=await snapshotWithParagraph('original');
  let page=await store.upsertPage({data:initial});
  if(sameHistory){
    const edit=decodeSnapshot(initial.blockdoc as BlockDocSnapshot);
    blockText(findBlock(edit,'p')!.block)!.insert(8,' later');
    page=await store.upsertPage({...page,data:{...initial,blockdoc:encodeSnapshot(edit)}});edit.destroy();
  }
  let event!:(p:typeof page)=>void;
  const save=vi.fn(async(input:import('@book.dev/sdk').PageInput)=>{page=await store.upsertPage(input);return page;});
  client.getPage=async()=>page;client.savePage=save;client.subscribePage=(_id,handlers)=>{event=handlers.onPage!;return ()=>{};};
  const view=render(<OldConnected pageId={page.id}/>);
  try {
    await waitFor(()=>expect(loadedDoc).not.toBeNull());
    const replacement=sameHistory?initial:await snapshotWithParagraph('restored');
    if(kind==='fallback restore')page=await store.upsertPage({...page,data:{...emptySnapshot(),editorjs:{blocks:[]}}});
    page=kind==='import'?(await store.importBookPage({...page,data:replacement},page.updatedAt)).page:
      await store.upsertPage({...page,data:replacement},undefined,{captureMode:'force',restore:true});
    act(()=>event({...page,updatedAt:new Date(Date.now()+1000).toISOString()}));
    const expected=variant==='main'?(sameHistory?['original later']:['original','restored']):
      kind==='fallback restore'?['original','restored']:[sameHistory?'original':'restored'];
    if(variant==='main'||kind==='fallback restore')await waitFor(()=>expect(save).toHaveBeenCalled(),{timeout:3000});
    await waitFor(()=>expect(encodeSnapshot(loadedDoc!).blocks.map(b=>b.text?.map(r=>r.t).join('')).sort()).toEqual(expected));
    const loaded=(await store.getPage(page.id))!,reload=decodeSnapshot(loaded.data.blockdoc as BlockDocSnapshot);
    try{expect(encodeSnapshot(reload).blocks.map(b=>b.text?.map(r=>r.t).join('')).sort()).toEqual(expected);}finally{reload.destroy();}
    reportRevisionProbe({probe:'R3.3 real old client',variant,kind,sameHistory,blocks:expected.length,texts:expected,puts:save.mock.calls.length});
  }finally{await disconnectSaves(() => view.unmount());await db.close();}
},30_000);

it.each(['main','head'] as const)('KNOWN VIOLATION C5-OLD-JSON-SEEDS %s mixed-client JSON seed orders, with and without relay',async variant=>{
  const {PgliteDb,reportRevisionProbe}=await import('@openbook/revision-test');
  const Store=variant==='main'?(await import('virtual:revision-main-store')).PageStore:(await import('@openbook/revision-test')).PageStore;
  const {default:OldConnected}=await import('virtual:revision-main-ui-ConnectedPageDocument');
  const {default:NewConnected}=await import('../ConnectedPageDocument');
  const Y=await import('yjs');
  const db=await PgliteDb.create('memory://'),store=new Store(db);await store.migrate();
  try {for(const relay of [false,true])for(const first of [0,1]) {
    realSaver=true;loadedDoc=null;
    const initial={...emptySnapshot(),blockdoc:{v:1,blocks:[{id:'p',type:'paragraph',text:[{t:'base'}]}]}};
    let page=await store.upsertPage({data:initial});
    // A pre-upgrade row: both clients load before either first binary save.
    await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify(initial)]);
    page=(await store.getPage(page.id))!;
    const listeners=new Set<(p:typeof page)=>void>();
    const gates:Array<()=>Promise<void>>=[],flights=new Set<Promise<unknown>>();let gated=true,puts=0;
    client.getPage=async()=>page;
    client.subscribePage=(_id,handlers)=>{listeners.add(handlers.onPage!);return ()=>listeners.delete(handlers.onPage!);};
    client.savePage=input=>{
      puts++;
      let release!:(p:typeof page)=>void,reject!:(error:unknown)=>void;
      const promise=new Promise<typeof page>((yes,no)=>{release=yes;reject=no;});
      const commit=async()=>{
        try {page=await store.upsertPage(input);for(const notify of listeners)notify(page);release(page);}
        catch(error){reject(error);}
      };
      // `first` picks a client, not whichever was quicker: 0 is always the old one.
      if(gated)gates[variant==='head'&&!input.revisionAware?'unshift':'push'](commit);else {const flight=commit();flights.add(flight);void flight.finally(()=>flights.delete(flight));}
      return promise;
    };
    const oldView=render(<OldConnected pageId={page.id}/>);
    await waitFor(()=>expect(loadedDoc).not.toBeNull());const oldDoc=loadedDoc!;
    const Other=variant==='main'?OldConnected:NewConnected;
    const newView=render(<Other pageId={page.id}/>);
    await waitFor(()=>expect(loadedDoc).not.toBe(oldDoc));const newDoc=loadedDoc!;
    if(relay) {
      const frames=[Y.encodeStateAsUpdate(oldDoc),Y.encodeStateAsUpdate(newDoc)];
      act(()=>{Y.applyUpdate(oldDoc,frames[1],'remote');if(variant==='main'||acceptRelay?.(frames[0]))Y.applyUpdate(newDoc,frames[0],'remote');});
    }
    // A transport rebind produces the seed teardown flush while both documents
    // remain mounted. Each side runs its real saver and projection adapter.
    client={...client};oldView.rerender(<OldConnected pageId={page.id}/>);
    await waitFor(()=>expect(gates.length).toBeGreaterThanOrEqual(1));
    newView.rerender(<Other pageId={page.id}/>);
    await waitFor(()=>expect(gates.length).toBeGreaterThanOrEqual(2));
    vi.useFakeTimers();gated=false;
    try {
      await act(async()=>{await gates[first]();await gates[1-first]();});
      for(let tick=0;tick<5;tick++)await act(async()=>{await vi.advanceTimersByTimeAsync(700);await Promise.all([...flights]);});
      const loaded=(await new Store(db).getPage(page.id))!;
      const decoded=decodeSnapshot(loaded.data.blockdoc as BlockDocSnapshot);
      const blocks=decoded.getArray('blocks').length;decoded.destroy();
      expect(blocks).toBe(variant==='main'||relay||first===1?2:1);
      expect(puts).toBeLessThanOrEqual(12);
      reportRevisionProbe({probe:'R3.4 real clients',variant,relay,first,blocks,puts});
    }finally{
      await disconnectSaves(() => { oldView.unmount(); newView.unmount(); });
      await Promise.all([...flights]);
    }
  }}finally{await db.close();}
},30_000);

it.each([false,true].map(deleted=>({deleted,label:deleted?'KNOWN VIOLATION C5-RESTORE-SUBTREE':'current client'})))('$label merges restore in place with pending typing, deleted subtree=$deleted',async ({deleted})=>{
  realSaver=true;
  const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const Y=await import('yjs'),{encodeSnapshot}=await import('@/blockeditor/model');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  const base=decodeSnapshot((await snapshotWithParagraph('before')).blockdoc as BlockDocSnapshot);
  const d=new Y.Map<unknown>();d.set('id','d');d.set('type','paragraph');d.set('text',new Y.Text('keep'));base.getArray('blocks').push([d]);
  const target={...emptySnapshot(),editor:'blocks',blockdoc:encodeSnapshot(base)};
  blockText(findBlock(base,'p')!.block)!.insert(6,' current');
  let page=await store.upsertPage({data:{...target,blockdoc:encodeSnapshot(base)}});base.destroy();
  let event!:(p:typeof page)=>void,held=true;
  const releases:Array<()=>void>=[];
  client.getPage=async()=>page;client.subscribePage=(_id,handlers)=>{event=handlers.onPage!;return()=>{};};
  client.savePage=vi.fn(async input=>{if(held)await new Promise<void>(resolve=>releases.push(resolve));page=await store.upsertPage(input);return page;});
  const {default:Connected}=await import('../ConnectedPageDocument');const view=render(<Connected pageId={page.id}/>);
  try {
    await waitFor(()=>expect(loadedDoc).not.toBeNull());const bound=loadedDoc!;
    act(()=>blockText(findBlock(bound,'d')!.block)!.insert(0,'TYPING '));
    if(deleted)target.blockdoc.blocks=target.blockdoc.blocks.filter(b=>b.id!=='d');
    page=await store.upsertPage({...page,data:target},undefined,{captureMode:'force',restore:true});
    act(()=>event(page));
    await waitFor(()=>expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe('before'));
    expect(loadedDoc).toBe(bound);expect(pageSaveStatus(page.id)).not.toBe('conflict');expect(registeredActions?.conflict).toBeUndefined();
    if(deleted)expect(findBlock(bound,'d')).toBeNull();
    else expect(blockText(findBlock(bound,'d')!.block)!.toString()).toBe('TYPING keep');
    held=false;for(const release of releases)release();
    await waitFor(async()=>{
      const current=(await store.getPage(page.id))!,fresh=decodeSnapshot(current.data.blockdoc as BlockDocSnapshot);
      try {
        expect(blockText(findBlock(fresh,'p')!.block)!.toString()).toBe('before');
        if(deleted)expect(findBlock(fresh,'d')).toBeNull();
        else expect(blockText(findBlock(fresh,'d')!.block)!.toString()).toBe('TYPING keep');
      }finally{fresh.destroy();}
    });
  }finally{held=false;for(const release of releases)release();await disconnectSaves(() => view.unmount());await db.close();}
},30_000);

it.each([false,true])('H2 EditorJS replacement cannot be erased by a delayed response, event first=%s',async eventFirst=>{
  realSaver=true;
  const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});
  let event!:(p:typeof page)=>void;
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  let committed = false;
  client.getPage=vi.fn(async()=>page);client.subscribePage=(_id,handlers)=>{event=handlers.onPage!;return()=>{};};
  // Delay only the first response. The replacement edit and any departure
  // save must finish normally so disconnect can drain them.
  const persist: DataClient['savePage'] = async input => {
    page = await store.upsertPage(input);
    return page;
  };
  const save = vi.fn(persist).mockImplementationOnce(async input => {
    const result = await persist(input);
    committed = true;
    await response;
    return result;
  });
  client.savePage = save;
  const {default:Connected}=await import('../ConnectedPageDocument');const view=render(<Connected pageId={page.id}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());const original=loadedDoc!;
    act(()=>blockText(findBlock(original,'p')!.block)!.insert(4,' TYPING'));
    await waitFor(()=>expect(committed).toBe(true));
    if(!eventFirst){await act(async()=>release());await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('saved'));}
    page=await store.upsertPage({id:page.id,data:{...emptySnapshot(),editorjs:{blocks:[{id:'tool',type:'paragraph',data:{text:'TOOL WRITE'}}]}}});
    act(()=>event(page));
    if(eventFirst){await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('conflict'));await act(async()=>release());}
    await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('saved'));
    expect(loadedDoc).not.toBe(original);expect(registeredActions?.conflict).toBeUndefined();
    act(()=>{
      const blocks=loadedDoc!.getArray<import('yjs').Map<unknown>>('blocks');
      (blocks.get(0).get('text') as import('yjs').Text).insert(0,'KEY ');
    });
    await waitFor(()=>expect(save).toHaveBeenCalledTimes(2));
    await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('saved'));
    expect(client.getPage).toHaveBeenCalledTimes(2);
    const current=(await new PageStore(db).getPage(page.id))!;
    expect(JSON.stringify(current.data)).toContain('KEY TOOL WRITE');
  }finally{release();await disconnectSaves(() => view.unmount());await db.close();}
},30_000);

it.each(['not base64!',btoa('not a Yjs update')])('H2 a successful corrupt-binary reseed does not conflict with its own response: %s',async corrupt=>{
  realSaver=true;
  const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});
  page.data={...page.data,blockdoc:{...page.data.blockdoc as object,update:corrupt}};
  await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify(page.data)]);page=(await store.getPage(page.id))!;
  let event!:(p:typeof page)=>void,release!:()=>void,first=true;
  let notifyReady!:()=>void;const ready=new Promise<void>(resolve=>{notifyReady=resolve;});
  client.getPage=async()=>page;client.subscribePage=(_id,handlers)=>{event=handlers.onPage!;return()=>{};};
  client.savePage=vi.fn(async input=>{page=await store.upsertPage(input);if(first){first=false;event(page);await new Promise<void>(resolve=>{release=resolve;notifyReady();});}return page;});
  const {default:Connected}=await import('../ConnectedPageDocument');const view=render(<Connected pageId={page.id}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());const original=loadedDoc!;
    act(()=>blockText(findBlock(original,'p')!.block)!.insert(0,'TYPING '));
    await ready;
    // The canonical reseed event is processed before its accepted PUT response.
    await act(async()=>{});await act(async()=>release());
    await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('saved'));
    expect(registeredActions?.conflict).toBeUndefined();
    expect(JSON.stringify((await new PageStore(db).getPage(page.id))!.data)).toContain('TYPING base');
    act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'MORE '));
    await waitFor(async()=>expect(JSON.stringify((await store.getPage(page.id))!.data)).toContain('MORE TYPING base'));
  }finally{release?.();await disconnectSaves(() => view.unmount());await db.close();}
},30_000);

it('H2 a late refused writer flight cannot conflict a viewer after replacement adoption',async()=>{
  realSaver=true;
  const {PageRevisionConflictError}=await import('@book.dev/sdk');
  const initial=await snapshotWithParagraph('base'),replacement=await snapshotWithParagraph('TOOL WRITE');
  let reject!:(error:unknown)=>void;
  const load=async()=>initial,save=vi.fn(()=>new Promise<void>((_resolve,no)=>{reject=no;}));
  const view=render(<BlockPageDocument pageId="late-viewer" onLoad={load} onSave={save}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());const old=loadedDoc!;
    act(()=>blockText(findBlock(old,'p')!.block)!.insert(0,'TYPING '));
    await waitFor(()=>expect(save).toHaveBeenCalled());
    writable=false;
    view.rerender(<BlockPageDocument pageId="late-viewer" onLoad={load} onSave={save} incoming={{version:2,replace:true,data:replacement}}/>);
    await waitFor(()=>expect(loadedDoc).not.toBe(old));
    await act(async()=>reject(new PageRevisionConflictError({id:'late-viewer',data:replacement} as import('@book.dev/sdk').StoredPage,'stale-base')));
    expect(pageSaveStatus('late-viewer')).toBe('saved');expect(registeredActions?.conflict).toBeUndefined();
    expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe('TOOL WRITE');
  }finally{view.unmount();}
});

it('saves again what was refused while writing wasn’t possible', async () => {
  realSaver = true;
  const {PageRevisionConflictError} = await import('@book.dev/sdk');
  const initial = await snapshotWithParagraph('base');
  let reject!: (error: unknown) => void;
  const load = async () => initial;
  const save = vi.fn(async () => {}).mockImplementationOnce(() => new Promise<void>((_resolve, no) => { reject = no; }));
  const element = () => <BlockPageDocument pageId="refused-meanwhile" onLoad={load} onSave={save} />;
  const view = render(element());
  try {
    await waitFor(() => expect(loadedDoc).not.toBeNull());
    act(() => blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(0, 'TYPING '));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    accessPending = true;
    view.rerender(element());
    await act(async () => reject(new PageRevisionConflictError({id: 'refused-meanwhile', data: initial} as import('@book.dev/sdk').StoredPage, 'foreign-history')));
    accessPending = false;
    view.rerender(element());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(pageSaveStatus('refused-meanwhile')).toBe('saved'));
  } finally { view.unmount(); }
});

it('H2 replacement during async projection cancels the superseded PUT',async()=>{
  realSaver=true;
  const initial=await snapshotWithParagraph('base'),replacement=await snapshotWithParagraph('replacement');
  const load=async()=>initial,save=vi.fn(async()=>{});
  const view=render(<BlockPageDocument pageId="projection-conflict" onLoad={load} onSave={save}/>);
  let release!:(snapshot:PageSnapshot)=>void,capture!:PageSnapshot;
  const module=await import('@/blockeditor/saveProjection'),original=module.projectBlockPageSnapshot;
  let spy:ReturnType<typeof vi.spyOn>|undefined;
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());
    spy=vi.spyOn(module,'projectBlockPageSnapshot').mockImplementation(async(...args)=>{
      capture=await original(...args);return new Promise<PageSnapshot>(resolve=>{release=resolve;});
    });
    act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'TYPING '));
    await waitFor(()=>expect(release).toBeDefined());
    view.rerender(<BlockPageDocument pageId="projection-conflict" onLoad={load} onSave={save} incoming={{version:2,replace:true,data:replacement}}/>);
    await waitFor(()=>expect(pageSaveStatus('projection-conflict')).toBe('conflict'));
    await act(async()=>release(capture));
    expect(save).not.toHaveBeenCalled();expect(pageSaveStatus('projection-conflict')).toBe('conflict');
  }finally{spy?.mockRestore();release?.(capture);view.unmount();}
});

it.each(['projection','microtask','refetch','effect'] as const)('N2 local document retains its own base across byte-less replacement: %s',async order=>{
  realSaver=true;
  const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});
  const base=page;let event!:(p:typeof page)=>void,deliver=false;
  client.subscribePage=(_id,handlers)=>{event=handlers.onPage!;return()=>{};};
  client.getPage=vi.fn(async()=>{if(deliver&&order==='refetch')event(page);return page;});
  client.savePage=vi.fn(async input=>{page=await store.upsertPage(input);return page;});
  const module=await import('@/blockeditor/saveProjection'),project=module.projectBlockPageSnapshot;
  let release!:()=>void,projected!:()=>void;const ready=new Promise<void>(resolve=>{projected=resolve;});
  const spy=vi.spyOn(module,'projectBlockPageSnapshot').mockImplementation(async(...args)=>{
    const capture=await project(...args);projected();await new Promise<void>(resolve=>{release=resolve;});
    if(deliver&&order==='projection')event(page);
    if(deliver&&order==='microtask')queueMicrotask(()=>event(page));
    return capture;
  });
  const {default:Connected}=await import('../ConnectedPageDocument');const view=render(<Connected pageId={page.id}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());
    act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'UNSAVED '));
    await ready;
    page=await store.upsertPage({id:page.id,data:{...emptySnapshot(),editorjs:{blocks:[{id:'tool',type:'paragraph',data:{text:'TOOL WRITE'}}]}}});deliver=true;
    // Real timers, deliberately outside act: event receipt precedes React's effect.
    if(order==='refetch'||order==='effect')event(page);
    if(order==='effect')await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('conflict'));
    release();
    await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('conflict'));
    for(const [input] of vi.mocked(client.savePage).mock.calls)expect(input.expectedRev).toBe(base.rev);
    expect(JSON.stringify((await new PageStore(db).getPage(page.id))!.data)).toContain('TOOL WRITE');
    expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toContain('UNSAVED');
  }finally{spy.mockRestore();release?.();await disconnectSaves(() => view.unmount());await db.close();}
},30_000);

it.each([false,true])('N4 corrupt repair merges mid-flight typing, event first=%s',async eventFirst=>{
  realSaver=true;
  const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});
  page.data={...page.data,blockdoc:{...page.data.blockdoc as object,update:btoa('corrupt')}};
  await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify(page.data)]);page=(await store.getPage(page.id))!;
  let event!:(p:typeof page)=>void,release!:()=>void,first=true;
  let notifyReady!:()=>void;const ready=new Promise<void>(resolve=>{notifyReady=resolve;});
  client.getPage=async()=>page;client.subscribePage=(_id,h)=>{event=h.onPage!;return()=>{};};
  client.savePage=async input=>{const saved=await store.upsertPage(input);page=saved;if(first){first=false;await new Promise<void>(r=>{release=r;notifyReady();});if(eventFirst)event(saved);}return saved;};
  const {default:Connected}=await import('../ConnectedPageDocument');const view=render(<Connected pageId={page.id}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'FIRST '));
    await ready;act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'SECOND '));
    await act(async()=>release());if(!eventFirst)event(page);
    await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('saved'));
    expect(registeredActions?.conflict).toBeUndefined();
    await waitFor(async()=>expect(JSON.stringify((await new PageStore(db).getPage(page.id))!.data)).toContain('SECOND FIRST base'));
  }finally{release?.();await disconnectSaves(() => view.unmount());await db.close();}
},30_000);

it('N3 metadata race after adopted byte-less replacement retries without conflict',async()=>{
  realSaver=true;const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});let event!:(p:typeof page)=>void;
  client.getPage=async()=>page;client.subscribePage=(_id,h)=>{event=h.onPage!;return()=>{};};
  client.savePage=vi.fn(async input=>{page=await store.upsertPage(input);return page;});
  const {default:Connected}=await import('../ConnectedPageDocument');const view=render(<Connected pageId={page.id}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());const old=loadedDoc;
    page=await store.upsertPage({id:page.id,data:{...emptySnapshot(),editorjs:{blocks:[{id:'tool',type:'paragraph',data:{text:'TOOL WRITE'}}]}}});
    act(()=>event(page));await waitFor(()=>expect(loadedDoc).not.toBe(old));
    page=await store.upsertPage({...page,name:'unobserved rename'});
    act(()=>(loadedDoc!.getArray<import('yjs').Map<unknown>>('blocks').get(0).get('text') as import('yjs').Text).insert(0,'KEY '));
    await waitFor(async()=>expect(JSON.stringify((await new PageStore(db).getPage(page.id))!.data)).toContain('KEY TOOL WRITE'));
    await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('saved'));expect(registeredActions?.conflict).toBeUndefined();
  }finally{await disconnectSaves(() => view.unmount());await db.close();}
},30_000);

it.each([false,true])('N4 a committed writer adopts byte-less replacement after its response, event first=%s',async eventFirst=>{
  realSaver=true;
  const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});
  let event!:(p:typeof page)=>void,release!:(p:typeof page)=>void,committed:typeof page|undefined;
  client.getPage=vi.fn(async()=>page);client.subscribePage=(_id,handlers)=>{event=handlers.onPage!;return()=>{};};
  const save=vi.fn(async input=>{const result=await store.upsertPage(input);page=result;committed=result;return new Promise<typeof page>(resolve=>{release=resolve;});});client.savePage=save;
  const {default:Connected}=await import('../ConnectedPageDocument');const view=render(<Connected pageId={page.id}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());const original=loadedDoc!;
    act(()=>blockText(findBlock(original,'p')!.block)!.insert(4,' TYPING'));
    await waitFor(()=>expect(committed).toBeDefined());
    if(!eventFirst){await act(async()=>release(committed!));await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('saved'));}
    page=await store.upsertPage({id:page.id,data:{...emptySnapshot(),editorjs:{blocks:[{id:'tool',type:'paragraph',data:{text:'TOOL WRITE'}}]}}});
    act(()=>event(page));
    if(eventFirst){await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('conflict'));await act(async()=>release(committed!));}
    await waitFor(()=>expect(pageSaveStatus(page.id)).toBe('saved'));
    expect(loadedDoc).not.toBe(original);
    expect(registeredActions?.conflict).toBeUndefined();
    const current=(await new PageStore(db).getPage(page.id))!;
    expect(JSON.stringify(current.data)).toContain('TOOL WRITE');
  }finally{if(committed&&release)release(committed);await disconnectSaves(() => view.unmount());await db.close();}
},30_000);


it('N4 resolving to viewer clears a previously rendered conflict and its guards',async()=>{
  realSaver=true;const initial=await snapshotWithParagraph('base'),replacement=await snapshotWithParagraph('replacement');
  const load=async()=>initial,save=vi.fn(async()=>{});
  const view=render(<BlockPageDocument pageId="permission-window" onLoad={load} onSave={save}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());
    act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'unsaved '));
    view.rerender(<BlockPageDocument pageId="permission-window" onLoad={load} onSave={save} incoming={{version:2,replace:true,data:replacement}}/>);
    await waitFor(()=>expect(pageSaveStatus('permission-window')).toBe('conflict'));
    writable=false;
    view.rerender(<BlockPageDocument pageId="permission-window" onLoad={load} onSave={save} incoming={{version:2,replace:true,data:replacement}}/>);
    await waitFor(()=>expect(pageSaveStatus('permission-window')).toBe('saved'));
    expect(registeredActions?.conflict).toBeUndefined();
    const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);expect(event.defaultPrevented).toBe(false);
    expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe('replacement');
  }finally{view.unmount();}
});

it('N4 own seed repair exemption expires before a later same-history replacement',async()=>{
  realSaver=true;const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});
  page.data={...page.data,blockdoc:{...page.data.blockdoc as object,update:btoa('corrupt')}};
  await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify(page.data)]);page=(await store.getPage(page.id))!;
  let event!:(p:typeof page)=>void;
  client.getPage=async()=>page;client.subscribePage=(_id,h)=>{event=h.onPage!;return()=>{};};
  let confirmed!:()=>void;const savedTyping=new Promise<void>(resolve=>{confirmed=resolve;});
  client.savePage=async input=>{page=await store.upsertPage(input);if(JSON.stringify(input.data).includes('SAVED base'))confirmed();return page;};
  const {default:Connected}=await import('../ConnectedPageDocument');const view=render(<Connected pageId={page.id}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());
    const before=await projectBlockPageSnapshot(loadedDoc!,page.data);
    act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'SAVED '));
    // Wait for the actual response, not Testing Library's 1 s wall-clock budget.
    await act(async()=>{await savedTyping;});
    expect(pageSaveStatus(page.id)).toBe('saved');
    expect(JSON.stringify((await store.getPage(page.id))!.data)).toContain('SAVED base');
    page=await store.upsertPage({...page,data:before,expectedRev:page.rev,replace:true});act(()=>event(page));
    await waitFor(()=>expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe('base'));
    expect(pageSaveStatus(page.id)).toBe('saved');expect(registeredActions?.conflict).toBeUndefined();
    expect(JSON.stringify((await new PageStore(db).getPage(page.id))!.data)).not.toContain('SAVED base');
  }finally{await disconnectSaves(() => view.unmount());await db.close();}
},30_000);


it.each([false,true])('N4 unresolved permission retains typing until permission resolves, writer=%s',async writer=>{
  realSaver=true;permissionPending=true;
  const initial=await snapshotWithParagraph('base'),replacement=await snapshotWithParagraph('replacement');
  const load=async()=>initial,save=vi.fn(async()=>{});
  const view=render(<BlockPageDocument pageId="pending-permission" onLoad={load} onSave={save}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());vi.useFakeTimers();const original=loadedDoc!;
    act(()=>blockText(findBlock(original,'p')!.block)!.insert(0,'TYPING '));
    const incoming={version:2,replace:true,data:replacement};
    view.rerender(<BlockPageDocument pageId="pending-permission" onLoad={load} onSave={save} incoming={incoming}/>);
    expect(loadedDoc).toBe(original);expect(blockText(findBlock(original,'p')!.block)!.toString()).toBe('TYPING base');
    expect(pageSaveStatus('pending-permission')).not.toBe('conflict');expect(registeredActions?.conflict).toBeUndefined();
    const close=new Event('beforeunload',{cancelable:true});window.dispatchEvent(close);expect(close.defaultPrevented).toBe(false);
    permissionPending=false;writable=writer;
    view.rerender(<BlockPageDocument pageId="pending-permission" onLoad={load} onSave={save} incoming={incoming}/>);
    if(writer){expect(loadedDoc).toBe(original);expect(pageSaveStatus('pending-permission')).toBe('conflict');expect(registeredActions?.conflict).toBeDefined();}
    else{expect(loadedDoc).not.toBe(original);expect(pageSaveStatus('pending-permission')).toBe('saved');expect(registeredActions?.conflict).toBeUndefined();}
  }finally{view.unmount();vi.useRealTimers();}
});

it('N4 unresolved permission keeps ordinary optimistic saves instead of silently disabling them',async()=>{
  realSaver=true;permissionPending=true;const initial=await snapshotWithParagraph('base');let durable=initial;
  const save=vi.fn(async(snapshot:PageSnapshot)=>{durable=snapshot;});
  const view=render(<BlockPageDocument pageId="pending-save" onLoad={async()=>initial} onSave={save}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());vi.useFakeTimers();
    act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'TYPING '));
    await act(async()=>vi.advanceTimersByTimeAsync(600));
    expect(save).toHaveBeenCalled();const reload=decodeSnapshot(durable.blockdoc as BlockDocSnapshot);
    try{expect(blockText(findBlock(reload,'p')!.block)!.toString()).toBe('TYPING base');}finally{reload.destroy();}
    expect(registeredActions?.conflict).toBeUndefined();
  }finally{view.unmount();vi.useRealTimers();}
});

// Advancing the debounce clock dispatches saves but cannot finish the store's
// Web Crypto work. Track the whole save (including stale-base recovery), not
// individual PUTs. Closing PGlite during a write can block its protocol loop.
async function advanceSaves() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
    for (const save of trackedSaves) await save;
  });
}

async function disconnectSaves(unmount: () => void) {
  // Disconnect can queue a final dispatch in a microtask. The array iterator
  // also visits saves appended while an earlier flight is settling.
  await act(async () => { unmount(); });
  vi.useRealTimers();
  for (const save of trackedSaves) await save.catch(() => undefined);
}

it('R6 corrupt binary with an unseen rename saves typing with bounded PUTs',async()=>{
  realSaver=true;
  const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});
  page.data={...page.data,blockdoc:{...page.data.blockdoc as object,update:btoa('corrupt')}};
  await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify(page.data)]);page=(await store.getPage(page.id))!;
  client.getPage=async()=>page;client.subscribePage=()=>()=>{};
  client.savePage=vi.fn(async input=>{page=await store.upsertPage(input);return page;});
  const {default:Connected}=await import('../ConnectedPageDocument');
  const seed = vi.spyOn(await import('@/blockeditor/jsonSeed'), 'seedJsonPage');
  // Mount and edit under the same clock so the debounce has a single time base.
  vi.useFakeTimers();
  let view!: ReturnType<typeof render>;
  await act(async () => { view=render(<Connected pageId={page.id}/>); });
  try{
    // Mount starts corrupt-page recovery, but act cannot flush its Web Crypto
    // digest. Wait for the real seed and let React install it before editing.
    expect(seed).toHaveBeenCalledTimes(1);
    await act(async () => { await seed.mock.results[0].value; });
    expect(loadedDoc).not.toBeNull();
    page=(await store.renamePage(page.id,'renamed'))!;
    act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'TYPING '));
    await advanceSaves();
    expect(vi.mocked(client.savePage).mock.calls.length).toBeLessThanOrEqual(3);
    const stored = (await new PageStore(db).getPage(page.id))!;
    expect(stored.name).toBe('renamed');
    expect(JSON.stringify(stored.data)).toContain('TYPING base');
    expect(pageSaveStatus(page.id)).toBe('saved');
  } finally {
    seed.mockRestore();
    await disconnectSaves(() => view.unmount());
    await db.close();
  }
},30_000);

it('R6 batched replacement and rename adopts the latest epoch on a saved doc',async()=>{
  realSaver=true;
  const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});
  let event!:(p:typeof page)=>void;
  client.getPage=async()=>page;client.subscribePage=(_id,h)=>{event=h.onPage!;return()=>{};};
  client.savePage=async input=>{page=await store.upsertPage(input);return page;};
  const {default:Connected}=await import('../ConnectedPageDocument');const view=render(<Connected pageId={page.id}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());
    const replacement=await store.upsertPage({id:page.id,data:{...emptySnapshot(),editorjs:{blocks:[{id:'tool',type:'paragraph',data:{text:'TOOL WRITE'}}]}}});
    page=(await store.renamePage(page.id,'renamed'))!;
    act(()=>{event(replacement);event(page);});
    await waitFor(()=>expect(JSON.stringify(encodeSnapshot(loadedDoc!))).toContain('TOOL WRITE'));
    expect(pageSaveStatus(page.id)).not.toBe('conflict');expect(registeredActions?.conflict).toBeUndefined();
  }finally{await disconnectSaves(() => view.unmount());await db.close();}
},30_000);

it('R6 repeated corrupt stale-base responses stop at three attempts and retain typing as save-failed',async()=>{
  realSaver=true;
  const initial=await snapshotWithParagraph('base');
  initial.blockdoc={...initial.blockdoc as object,update:btoa('corrupt')};
  const {rememberSnapshotRevision}=await import('@/blockeditor/jsonSeed');
  const {PageRevisionConflictError}=await import('@book.dev/sdk');
  rememberSnapshotRevision(initial,1,1);
  const save=vi.fn(async()=>{rememberSnapshotRevision(initial,2,1);throw new PageRevisionConflictError({id:'limit',data:initial,rev:2,contentEpoch:1} as never);});
  const view=render(<BlockPageDocument pageId="limit" onLoad={async()=>initial} onSave={save}/>);
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());vi.useFakeTimers();
    act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'TYPING '));
    await act(async()=>vi.advanceTimersByTimeAsync(8000));
    expect(save).toHaveBeenCalledTimes(3);expect(pageSaveStatus('limit')).toBe('save failed');
    const {flushPageSaves}=await import('@/lib/pageSaveStatus');
    await expect(flushPageSaves('limit')).rejects.toThrow('three save attempts');
    act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'AGAIN '));
    await act(async()=>vi.advanceTimersByTimeAsync(8000));
    expect(save).toHaveBeenCalledTimes(6);expect(pageSaveStatus('limit')).toBe('save failed');
    const covered={...initial,blockdoc:encodeSnapshot(loadedDoc!)};rememberSnapshotRevision(covered,3,1);
    view.rerender(<BlockPageDocument pageId="limit" onLoad={async()=>initial} onSave={save} incoming={{data:covered,version:3}}/>);
    expect(pageSaveStatus('limit')).toBe('saved');
    expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe('AGAIN TYPING base');
  }finally{view.unmount();vi.useRealTimers();}
});

it('R6 two corrupt-page tabs without relay preserve both writers after stale reseed refusal',async()=>{
  realSaver=true;
  const {PgliteDb,PageStore}=await import('@openbook/revision-test');
  const db=await PgliteDb.create('memory://'),store=new PageStore(db);await store.migrate();
  let page=await store.upsertPage({data:await snapshotWithParagraph('base')});
  page.data={...page.data,blockdoc:{...page.data.blockdoc as object,update:btoa('corrupt')}};
  await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify(page.data)]);page=(await store.getPage(page.id))!;
  const opened=page;client.getPage=async()=>opened;client.subscribePage=()=>()=>{};
  client.savePage=vi.fn(async input=>{page=await store.upsertPage(input);return page;});
  const {default:Connected}=await import('../ConnectedPageDocument');
  const a=render(<Connected pageId={page.id}/>);let b:ReturnType<typeof render>|undefined;
  try{
    await waitFor(()=>expect(loadedDoc).not.toBeNull());const first=loadedDoc!;loadedDoc=null;
    b=render(<Connected pageId={page.id}/>);await waitFor(()=>{expect(loadedDoc).not.toBeNull();expect(loadedDoc).not.toBe(first);});const second=loadedDoc!;
    vi.useFakeTimers();act(()=>{blockText(findBlock(first,'p')!.block)!.insert(0,'TAB0 ');blockText(findBlock(second,'p')!.block)!.insert(0,'TAB1 ');});
    await advanceSaves();
    expect(vi.mocked(client.savePage).mock.calls.length).toBeLessThanOrEqual(4);
    const reloaded=JSON.stringify((await new PageStore(db).getPage(page.id))!.data);
    expect(reloaded).toContain('TAB0');expect(reloaded).toContain('TAB1');expect(pageSaveStatus(page.id)).toBe('saved');
    expect(page.contentEpoch).toBe(opened.contentEpoch);
    act(()=>blockText(findBlock(first,'p')!.block)!.insert(0,'FIRST LATER '));
    await advanceSaves();
    expect(JSON.stringify((await new PageStore(db).getPage(page.id))!.data)).toContain('FIRST LATER');
    expect(page.contentEpoch).toBe(opened.contentEpoch);
  } finally {
    await disconnectSaves(() => { a.unmount(); b?.unmount(); });
    await db.close();
  }
},30_000);


it.each(['binary','legacy','json'] as const)('C5-STARTUP %s typing before saver binding persists and reloads',async kind=>{
  realSaver=true;
  const initial=kind==='binary'?await snapshotWithParagraph('base'):kind==='legacy'
    ?{...emptySnapshot(),editorjs:{blocks:[{id:'p',type:'paragraph',data:{text:'base'}}]}}
    :{...emptySnapshot(),editor:'blocks',blockdoc:{v:1,blocks:[{id:'p',type:'paragraph',text:[{t:'base'}]}]}};
  beforeSaverBind=doc=>(doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(4,' typed');
  let durable:PageSnapshot|undefined;
  const save=vi.fn(async(snapshot:PageSnapshot)=>{durable=snapshot;});
  await renderDocument(`startup-${kind}`,initial,save);
  await waitFor(()=>expect(save).toHaveBeenCalledOnce());
  const reloaded=decodeSnapshot(durable!.blockdoc as BlockDocSnapshot);
  try { expect((reloaded.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).toString()).toBe('base typed'); }
  finally { reloaded.destroy(); }
  await waitFor(()=>expect(pageSaveStatus(`startup-${kind}`)).toBe('saved'));
});


it('C5-STARTUP legacy pre-bind typing shows Saving and unmount flushes before debounce',async()=>{
  realSaver=true;saverDebounceMs=60_000; // No timer can fire before this test's own timeout.
  const initial={...emptySnapshot(),editorjs:{blocks:[{id:'p',type:'paragraph',data:{text:'base'}}]}};
  beforeSaverBind=doc=>(doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(4,' typed');
  let durable:PageSnapshot|undefined;const save=vi.fn(async(snapshot:PageSnapshot)=>{durable=snapshot;});
  const view=render(<BlockPageDocument pageId="startup-legacy-departure" onLoad={async()=>initial} onSave={save}/>);
  await waitFor(()=>expect(saverOptions).not.toBeNull());
  expect(pageSaveStatus('startup-legacy-departure')).toBe('saving');expect(save).not.toHaveBeenCalled();
  view.unmount();await waitFor(()=>expect(save).toHaveBeenCalledOnce());
  const reloaded=decodeSnapshot(durable!.blockdoc as BlockDocSnapshot);
  try { expect((reloaded.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).toString()).toBe('base typed'); }
  finally { reloaded.destroy(); }
});

// Real BlockEditor adds its typing row in a layout effect before the saver binds.
it.each(['image', 'database', 'embed'].flatMap(type => [false, true].map(allowed => ({type, allowed}))))(
  'R9-F2 real $type editor waits for permission (writer=$allowed)', async ({type, allowed}) => {
    realEditor = true; realSaver = true; saverDebounceMs = 600;
    permissionPending = true;
    const seed = createDoc([{id:'only', type, props:{src:'x.png'}}]);
    let durable = await projectBlockPageSnapshot(seed, emptySnapshot()); seed.destroy();
    let resolved = false;
    const save = vi.fn(async (data: PageSnapshot) => {
      if (!resolved || !allowed) throw Object.assign(new Error('Forbidden'), {status:403});
      durable = data;
    });
    const pageId = `r9-${type}-${allowed}`;
    const load = async () => durable;
    const element = () => <BlockPageDocument pageId={pageId} onLoad={load} onSave={save} />;
    vi.useFakeTimers();
    let view: ReturnType<typeof render>;
    await act(async () => { view = render(element()); });
    expect(saverOptions).not.toBeNull();
    expect(loadedDoc!.getArray('blocks').length).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(save).not.toHaveBeenCalled();
    expect(pageSaveStatus(pageId)).not.toBe('save failed');
    resolved = true; permissionPending = false; writable = allowed;
    await act(async () => { view!.rerender(element()); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(save).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(pageSaveStatus(pageId)).not.toBe('save failed');
    await act(async () => { view!.unmount(); });
    if (allowed) {
      const reload = decodeSnapshot(durable.blockdoc as BlockDocSnapshot);
      expect(reload.getArray('blocks').length).toBe(2); reload.destroy();
      await act(async () => { view = render(element()); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      await act(async () => { view!.unmount(); });
      expect(save).toHaveBeenCalledTimes(1);
    }
  });


it.each([150,300,1000])('R10-N1 permission at %s ms does not interrupt typing debounce',async resolveAt=>{
  realSaver=true;saverDebounceMs=600;permissionPending=true;
  let durable=await snapshotWithParagraph('base');const times:number[]=[];
  const load=async()=>durable,save=async(data:PageSnapshot)=>{times.push(Date.now());durable=data;};
  const element=()=> <BlockPageDocument pageId={`r10-typing-${resolveAt}`} onLoad={load} onSave={save}/>;
  vi.useFakeTimers();vi.setSystemTime(0);let view:ReturnType<typeof render>;
  await act(async()=>{view=render(element());});
  for(let t=50;t<=4000;t+=50){
    await act(async()=>{await vi.advanceTimersByTimeAsync(50);});
    if(t<=3000&&t%100===0)act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'k'));
    if(t===resolveAt){permissionPending=false;await act(async()=>{view!.rerender(element());});}
  }
  expect(times).toEqual([3600]);
  await act(async()=>{view!.unmount();});expect(times).toEqual([3600]);
  const reload=decodeSnapshot(durable.blockdoc as BlockDocSnapshot);
  expect(blockText(findBlock(reload,'p')!.block)!.toString()).toBe('k'.repeat(30)+'base');reload.destroy();
});
it.each([150,1500])('R10-N1 pristine JSON seed waits for departure when permission resolves at %s',async resolveAt=>{
  realSaver=true;saverDebounceMs=600;permissionPending=true;
  let durable:PageSnapshot={...emptySnapshot(),editor:'blocks',blockdoc:{v:1,blocks:[{id:'p',type:'paragraph',text:[{t:'base'}]}]}};
  const save=vi.fn(async(data:PageSnapshot)=>{durable=data;}),load=async()=>durable;
  const element=()=> <BlockPageDocument pageId={`r10-seed-${resolveAt}`} onLoad={load} onSave={save}/>;
  const seed = vi.spyOn(await import('@/blockeditor/jsonSeed'), 'seedJsonPage');
  vi.useFakeTimers();
  const view = render(element());
  try {
    // The real Web Crypto digest can outlive any number of fake timer ticks.
    // Let React install the seed before starting the permission clock.
    await act(async () => {
      await vi.waitFor(() => expect(seed).toHaveResolvedTimes(1), {interval: 0});
    });
  } finally {
    seed.mockRestore();
  }
  expect(saverOptions).not.toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(resolveAt);});
  permissionPending=false;await act(async()=>{view.rerender(element());});
  await act(async()=>{await vi.advanceTimersByTimeAsync(4000);});expect(save).not.toHaveBeenCalled();
  await act(async()=>{view.unmount();});
  // Projection is asynchronous even after React's unmount work has completed.
  await vi.waitFor(()=>expect(save).toHaveBeenCalledTimes(1));
  expect((durable.blockdoc as BlockDocSnapshot).update).toBeTruthy();
  saverOptions = null;
  let reopened: ReturnType<typeof render>;
  await act(async () => { reopened = render(element()); });
  expect(saverOptions).not.toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(4000);});
  await act(async()=>{reopened!.unmount();});
  expect(save).toHaveBeenCalledTimes(1);
});
it.each(['binary','legacy','image'].flatMap(kind=>[false,true].map(pending=>({kind,pending}))))('R10-N2 lookup failure: $kind pending=$pending',async({kind,pending})=>{
  realSaver=true;saverDebounceMs=600;permissionPending=true;realEditor=kind==='image';
  let durable:PageSnapshot;
  if(kind==='image'){const d=createDoc([{id:'i',type:'image',props:{src:'x.png'}}]);durable=await projectBlockPageSnapshot(d,emptySnapshot());d.destroy();}
  else {durable=kind==='binary'?await snapshotWithParagraph('base'):{...emptySnapshot(),editorjs:{blocks:[{id:'p',type:'paragraph',data:{text:'base'}}]}};beforeSaverBind=doc=>(doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'TYPING ');}
  const save=vi.fn(async(data:PageSnapshot)=>{durable=data;});vi.useFakeTimers();let view:ReturnType<typeof render>;
  await act(async()=>{view=render(<BlockPageDocument pageId={`r10-error-${kind}-${pending}`} onLoad={async()=>durable} onSave={save}/>);});
  await act(async()=>{await vi.advanceTimersByTimeAsync(20000);});expect(save).not.toHaveBeenCalled();
  if(pending)expect(anyPageSavePending()).toBe(false);
  await act(async()=>{view!.unmount();});
  // Projection is asynchronous even after React's unmount work has completed.
  await vi.waitFor(()=>expect(save).toHaveBeenCalledTimes(1));
  const reload=decodeSnapshot(durable.blockdoc as BlockDocSnapshot);
  if(kind==='image')expect(reload.getArray('blocks').length).toBe(2);
  else expect((reload.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).toString()).toBe('TYPING base');
  reload.destroy();
});


it('C5-PERMISSION-REGRANT: typing is saved once writing is possible again',async()=>{
  realSaver=true;saverDebounceMs=600;
  let durable=await snapshotWithParagraph('base');
  const save=vi.fn(async(data:PageSnapshot)=>{durable=data;});
  const load=async()=>durable;
  const element=()=> <BlockPageDocument pageId="permission-regrant" onLoad={load} onSave={save}/>;
  vi.useFakeTimers();let view:ReturnType<typeof render>;
  await act(async()=>{view=render(element());});
  expect(saverOptions).not.toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
  act(()=>blockText(findBlock(loadedDoc!,'p')!.block)!.insert(0,'TYPING '));
  await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
  writable=false;
  await act(async()=>{view!.rerender(element());});
  await act(async()=>{await vi.advanceTimersByTimeAsync(1300);});
  writable=true;
  await act(async()=>{view!.rerender(element());});
  await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
  expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe('TYPING base');
  expect(pageSaveStatus('permission-regrant')).toBe('saved');
  expect(save).toHaveBeenCalledOnce();
  const reload=decodeSnapshot(durable.blockdoc as BlockDocSnapshot);
  expect(blockText(findBlock(reload,'p')!.block)!.toString()).toBe('TYPING base');reload.destroy();
  await act(async()=>{view!.unmount();});
});

describe('older text that is out of sight', () => {
  /** As 4.6.3 left a page: the older text beside a document that doesn't have it. */
  const page = async (): Promise<PageSnapshot> => ({
    ...await snapshotWithParagraph('Accepted suggestion'),
    editorjs: {blocks: [{id: 'o1', type: 'paragraph', data: {text: 'First older line'}}, {id: 'o2', type: 'paragraph', data: {text: 'Second older line'}}]},
  });
  const lines = () => docToJSON(loadedDoc!).map((block) => (block.text ?? []).map((run) => run.t).join('')).filter(Boolean);
  const notice = () => document.querySelector('[data-older-text]');
  const button = (name: string) => screen.getByRole('button', {name});
  const onSave = () => vi.fn<(snapshot: PageSnapshot) => Promise<void>>().mockResolvedValue(undefined);
  beforeEach(() => {
    client.getPage = vi.fn().mockResolvedValue(null);
    client.listVersions = vi.fn().mockResolvedValue([]);
  });

  it('is offered, comes above the rest when asked for, and is saved', async () => {
    const save = onSave();
    await renderDocument('older', await page(), save);
    await waitFor(() => expect(notice()).not.toBeNull());
    expect(lines()).toEqual(['Accepted suggestion']); // nothing happens by itself
    await act(async () => { fireEvent.click(button('page.showOlderText')); });
    await waitFor(() => expect(notice()).toBeNull());
    expect(lines()).toEqual(['First older line', 'Second older line', 'Accepted suggestion']);
    await act(async () => { await saverOptions!.save(); });
    expect(JSON.stringify((save.mock.calls[0][0].blockdoc as BlockDocSnapshot).blocks)).toContain('First older line');
  });

  it('is not offered to someone who cannot edit the page, nor on other pages', async () => {
    writable = false;
    await renderDocument('older-read-only', await page(), onSave());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(notice()).toBeNull();
    cleanup();
    writable = true; loadedDoc = null; saverOptions = null;
    await renderDocument('ordinary', await snapshotWithParagraph('Text'), onSave());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(notice()).toBeNull();
  });

  it('goes for good when the text is not needed, and leaves the page as it is', async () => {
    const save = onSave();
    await renderDocument('older-declined', await page(), save);
    await waitFor(() => expect(notice()).not.toBeNull());
    fireEvent.click(button('page.olderTextDecline'));
    expect(notice()).toBeNull();
    expect(lines()).toEqual(['Accepted suggestion']);
    await act(async () => { await saverOptions!.save(); }); // so that every device, and the server, know
    const saved = save.mock.calls[0][0];
    cleanup();
    loadedDoc = null; saverOptions = null;
    client.listVersions = vi.fn().mockResolvedValue([{id: 'v'}]);
    client.getVersion = vi.fn().mockResolvedValue({id: 'v', data: await page()});
    await renderDocument('older-declined', saved, save);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(notice()).toBeNull();
    expect(lines()).toEqual(['Accepted suggestion']);
  });
});

it('keeps what was typed when the library turns view only, says so, and lets it be exported', async () => {
  realSaver = true;
  const {markNetworkViewOnly} = await import('@book.dev/sdk');
  const initial = await snapshotWithParagraph('base');
  const load = async () => initial;
  // The server refuses the change; the client hears why before the caller does.
  const save = vi.fn(async () => { writable = false; markNetworkViewOnly(client); throw new Error('View only.'); });
  const view = render(<BlockPageDocument pageId="stranded" onLoad={load} onSave={save} />);
  await waitFor(() => expect(loadedDoc).not.toBeNull());
  act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' typed'); });
  await waitFor(() => expect(pageSaveStatus('stranded')).toBe('view only'));
  expect(anyPageSavePending()).toBe(true);
  const typed = () => blockText(findBlock(loadedDoc!, 'p')!.block)!.toString();

  // A change from someone who can still edit doesn't take it away.
  const replacement = {...initial, blockdoc: undefined, editorjs: {blocks: [{type: 'paragraph', data: {text: 'theirs'}}]}};
  view.rerender(<BlockPageDocument pageId="stranded" onLoad={load} onSave={save} incoming={{version: 2, replace: true, data: replacement}} />);
  await act(async () => {});
  expect(typed()).toBe('base typed');
  expect(pageSaveStatus('stranded')).toBe('view only');

  const close = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(close);
  expect(close.defaultPrevented).toBe(true);
  expect(registeredActions!.conflict!.reload).toBeUndefined();
  downloadLocal.mockClear();
  await registeredActions!.conflict!.exportLocal!();
  expect(downloadLocal).toHaveBeenCalledWith(expect.stringMatching(/-local-copy\.json$/), expect.stringContaining('base typed'), 'application/json');
});

it('says nothing about the page while it isn’t known yet whether somebody may write', async () => {
  realSaver = true; accessPending = true;
  await renderDocument('waiting', await snapshotWithParagraph('base'), vi.fn(async () => {}));
  expect(pageSaveStatus('waiting')).toBe('idle');
  expect(registeredActions?.conflict).toBeUndefined();
});

const identity = (sub: string) => `${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`;
const signIn = (jws: string | null) => { setIdentityToken(jws); if (!jws) personLeft(); };

it.each([true, false])('keeps what somebody typed who signs out before it is saved, and saves it when they are back (%s)', async (refusedMeanwhile) => {
  realSaver = true; saverDebounceMs = 100_000;
  signIn(identity('mira'));
  const save = vi.fn(async () => {}), load = async () => initial;
  const initial = await snapshotWithParagraph('base');
  const element = (incoming?: React.ComponentProps<typeof BlockPageDocument>['incoming']) => <BlockPageDocument pageId="signed-out" onLoad={load} onSave={save} incoming={incoming} />;
  const view = render(element());
  try {
    await waitFor(() => expect(loadedDoc).not.toBeNull());
    act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' typed'); });
    accessPending = true; signIn(null);
    view.rerender(element());
    if (refusedMeanwhile) { accessPending = false; writable = false; view.rerender(element()); }
    const theirs = {...initial, blockdoc: undefined, editorjs: {blocks: [{type: 'paragraph', data: {text: 'theirs'}}]}};
    if (refusedMeanwhile) view.rerender(element({version: 2, replace: true, data: theirs}));
    await act(async () => {});
    expect(blockText(findBlock(loadedDoc!, 'p')!.block)!.toString()).toBe('base typed');
    expect(pageSaveStatus('signed-out')).toBe('not yours');
    expect(registeredActions!.conflict!.typedBy).toBe('i#mira');
    if (refusedMeanwhile) return;
    accessPending = false; signIn(identity('mira'));
    view.rerender(element());
    await waitFor(() => expect(save).toHaveBeenCalled());
    await waitFor(() => expect(pageSaveStatus('signed-out')).toBe('saved'));
    expect(registeredActions!.conflict).toBeUndefined();
  } finally { view.unmount(); signIn(null); }
});

/** A page with a change that isn't saved, typed by `who`, and what happens to it next. */
async function typedOn(pageId: string, who: string | null, own = false, more: BlockJSON[] = []) {
  realSaver = true; saverDebounceMs = 20;
  signIn(who && identity(who));
  const initial = await projectBlockPageSnapshot(createDoc([{id: 'p', type: 'paragraph', text: 'base'}, ...more]), emptySnapshot());
  const save = vi.fn<(data: PageSnapshot) => Promise<void>>(async () => {}), load = vi.fn(async () => initial), onDiscard = vi.fn();
  client = {...client, connectionBaseUrl: own ? undefined : 'https://books.example', getPage: async () => ({id: pageId, name: 'Saved title', data: initial})} as unknown as DataClient;
  const element = (props: Partial<React.ComponentProps<typeof BlockPageDocument>> = {}) => <BlockPageDocument pageId={pageId} onLoad={load} onSave={save} onDiscard={onDiscard} {...props} />;
  const view = render(element());
  await waitFor(() => expect(loadedDoc).not.toBeNull());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
  save.mockClear();
  /** Somebody else signs in, or nobody. The library says what they may do a moment later. */
  const now = async (next: string | null, access: boolean) => {
    act(() => { accessPending = true; if (!next || who) signIn(null); if (next) signIn(identity(next)); view.rerender(element()); });
    act(() => { accessPending = false; writable = access; view.rerender(element()); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
  };
  return {
    initial, save, load, onDiscard, now, view, element,
    type: () => act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' typed'); }),
    text: () => blockText(findBlock(loadedDoc!, 'p')!.block)!.toString(),
    close: () => { view.unmount(); signIn(null); },
  };
}

it('text stays with the person who typed it: nobody else saves it, and they do once they are back', async () => {
  const page = await typedOn('two-people', 'mira');
  try {
    page.type();
    await page.now('noor', true);
    expect(page.save).not.toHaveBeenCalled();
    expect(page.text()).toBe('base typed');
    expect(pageSaveStatus('two-people')).toBe('not yours');
    expect(anyPageSavePending()).toBe(true);
    expect(registeredActions!.conflict!.typedBy).toBe('i#mira');
    downloadLocal.mockClear();
    await registeredActions!.conflict!.exportLocal!();
    expect(downloadLocal).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('base typed'), 'application/json');
    const close = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(close);
    expect(close.defaultPrevented).toBe(true);
    // Somebody else's change doesn't take it away either.
    page.view.rerender(page.element({incoming: {version: 2, replace: true, data: {...page.initial, blockdoc: undefined, editorjs: {blocks: [{type: 'paragraph', data: {text: 'theirs'}}]}}}}));
    await act(async () => {});
    expect(page.text()).toBe('base typed');
  } finally { page.close(); }
  expect(page.save).not.toHaveBeenCalled();
});

it('and it isn’t passed on to others who have the page open meanwhile', async () => {
  let live = 0;
  relay = {join: () => { live++; return () => { live--; }; }};
  const page = await typedOn('not-passed-on', 'mira');
  try {
    expect(live).toBe(1);
    page.type();
    await page.now('noor', true);
    expect(live).toBe(0);
    await page.now('mira', true);
    expect(live).toBe(1);
  } finally { page.close(); relay = undefined; }
});

it('the page keeps the text through every change of person, until it is saved', async () => {
  const page = await typedOn('kept', 'mira');
  let store = () => {};
  try {
    page.type();
    expect(registeredActions!.keepsText!()).toBe(false); // deleted by somebody else, it may close
    await page.now(null, false);
    expect(registeredActions!.keepsText!()).toBe(true);
    // Back, and the library hasn't said yet what she may do. It can still answer for nobody.
    page.save.mockImplementation(() => new Promise<void>(resolve => { store = resolve; }));
    act(() => { accessPending = true; signIn(identity('mira')); page.view.rerender(page.element()); });
    expect(registeredActions!.conflict?.typedBy).toBeUndefined();
    expect(registeredActions!.keepsText!()).toBe(true);
    act(() => { accessPending = false; writable = true; page.view.rerender(page.element()); });
    await waitFor(() => expect(page.save).toHaveBeenCalled());
    expect(registeredActions!.keepsText!()).toBe(true);
    await act(async () => { store(); await new Promise(resolve => setTimeout(resolve, 60)); });
    expect(registeredActions!.keepsText!()).toBe(false);
    page.save.mockRejectedValue(new Error('refused'));
    page.type();
    expect(registeredActions!.keepsText!()).toBe(false);
    act(() => { setIdentityToken(null); }); // away for a moment
    expect(registeredActions!.keepsText!()).toBe(true);
  } finally { page.close(); }
});

it('while it is held nothing on the page works, and nothing else gets at the document', async () => {
  const page = await typedOn('frozen', 'mira');
  const pane = () => page.view.container.querySelector('.obe-editor-pane')!;
  try {
    page.type();
    expect([pane().hasAttribute('inert'), shown.get('frozen') === loadedDoc, openDoc('frozen') === loadedDoc]).toEqual([false, true, true]);
    await page.now('noor', true);
    expect(pane().hasAttribute('inert')).toBe(true);
    expect(shown.has('frozen')).toBe(false);
    expect(heldDoc('frozen')).toEqual({doc: loadedDoc, by: 'i#mira'});
    // Presenting it shows a copy, whose sliders move without it.
    const copy = openDoc('frozen')!;
    expect(blockText(findBlock(copy, 'p')!.block)!.toString()).toBe('base typed');
    blockText(findBlock(copy, 'p')!.block)!.insert(0, 'noor ');
    expect(page.text()).toBe('base typed');
    await page.now('mira', true);
    expect([pane().hasAttribute('inert'), shown.get('frozen') === loadedDoc, openDoc('frozen') === loadedDoc, heldDoc('frozen')]).toEqual([false, true, true, undefined]);
    expect(page.text()).toBe('base typed');
  } finally { page.close(); }
});

it.each([['somebody who can’t open the page', 'noor', async () => null], ['nobody', null, async () => { throw new Error('rejected (401)'); }], ['somebody the library hasn’t answered yet', 'noor', () => new Promise<null>(() => {})]])('the page is covered for %s, and is back with the person who typed', async (_who, next, getPage) => {
  const page = await typedOn('covered', 'mira');
  const mine = client;
  try {
    page.type();
    client = {...client, getPage} as unknown as DataClient;
    await page.now(next, next !== null);
    expect(page.view.container.textContent).toBe('i#mira');
    expect(page.view.queryByTestId('block-editor')).toBeNull();
    expect(registeredActions).toMatchObject({covered: true, exportKinds: [], deletePage: undefined, conflict: {typedBy: 'i#mira', exportLocal: undefined}});
    expect(openDoc('covered')).toBeUndefined();
    expect(shown.has('covered')).toBe(false);
    downloadLocal.mockClear();
    await registeredActions!.runExport('html');
    await registeredActions!.runExport('md');
    expect(downloadLocal).not.toHaveBeenCalled();
    expect(page.save).not.toHaveBeenCalled();
    client = mine;
    await page.now('mira', true);
    expect(page.view.getByTestId('block-editor')).toBeTruthy();
    expect(page.text()).toBe('base typed');
    await waitFor(() => expect(page.save).toHaveBeenCalledOnce());
    expect(JSON.stringify(page.save.mock.calls[0][0])).toContain('base typed');
  } finally { page.close(); }
});

it('what is covered can be discarded without asking the library: the page closes', async () => {
  const page = await typedOn('covered-discarded', 'mira');
  try {
    page.type();
    const getPage = vi.fn(async () => { throw new Error('rejected (401)'); });
    client = {...client, getPage} as unknown as DataClient;
    await page.now(null, false);
    confirmChoice.mockClear();
    await act(async () => { page.view.getByTestId('cover').click(); });
    expect(confirmChoice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({description: 'unsaved.discardClose'}));
    expect(page.onDiscard.mock.calls).toEqual([[null]]);
    expect(await registeredActions!.conflict!.confirmLeave()).toBe(true);
    expect(getPage).not.toHaveBeenCalled();
  } finally { page.close(); }
  expect(page.save).not.toHaveBeenCalled();
});

/** The page in another tab of this browser, where `who` is signed in. */
const otherTab = (initial: PageSnapshot, channel: string) => {
  const doc = decodeSnapshot(initial.blockdoc as BlockDocSnapshot);
  const connection = connectBroadcast(doc, channel);
  const text = () => blockText(findBlock(doc, 'p')!.block)!;
  return {text: () => text().toString(), type: (typed: string) => doc.transact(() => text().insert(text().length, typed), 'local'), close: () => { connection.disconnect(); doc.destroy(); }};
};
const soon = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

it('text from another tab stays with its person too, and doesn’t reach the next one’s tab', async () => {
  tabs = true;
  const page = await typedOn('two-tabs', 'mira');
  page.save.mockRejectedValue(new Error('refused'));
  const tab = otherTab(page.initial, 'page:two-tabs:i#mira');
  try {
    await soon();
    tab.type(' there');
    await waitFor(() => expect(page.text()).toBe('base there'));
    await page.now('noor', true);
    page.save.mockClear().mockResolvedValue();
    await soon();
    expect(page.save).not.toHaveBeenCalled();
    expect(registeredActions!.conflict!.typedBy).toBe('i#mira');
    tab.type(' and more');
    await soon();
    expect(page.text()).toBe('base there');
    await page.now('mira', true); // the tabs find each other again
    await waitFor(() => expect(page.text()).toBe('base there and more'));
    await waitFor(() => expect(JSON.stringify(page.save.mock.lastCall ?? '')).toContain('base there and more'));
  } finally { tab.close(); page.close(); }
});

it('and with nothing unsaved the next person’s tab hears nothing from it either', async () => {
  tabs = true;
  const page = await typedOn('two-tabs-clean', 'mira');
  const tab = otherTab(page.initial, 'page:two-tabs-clean:i#mira');
  try {
    await page.now('noor', true);
    expect(registeredActions!.conflict).toBeUndefined();
    tab.type(' there');
    await soon();
    expect(page.text()).toBe('base');
    page.type();
    await soon();
    expect(tab.text()).toBe('base there');
  } finally { tab.close(); page.close(); }
});

it('two tabs of one person edit together, each text is there once, also after both signed in', async () => {
  tabs = true;
  const page = await typedOn('one-person', null);
  let tab = otherTab(page.initial, 'page:one-person');
  try {
    await soon();
    tab.type(' a');
    await waitFor(() => expect(page.text()).toBe('base a'));
    await page.now('mira', true);
    tab.close();
    tab = otherTab(page.initial, 'page:one-person:i#mira');
    await waitFor(() => expect(tab.text()).toBe('base a'));
    tab.type(' b');
    await waitFor(() => expect(page.text()).toBe('base a b'));
    await waitFor(() => expect(JSON.stringify(page.save.mock.lastCall ?? '')).toContain('base a b'));
    expect(registeredActions!.conflict).toBeUndefined();
  } finally { tab.close(); page.close(); }
});

it('in the library kept on this device tabs don’t depend on who is signed in', async () => {
  tabs = true;
  const page = await typedOn('own-tabs', 'mira', true);
  const tab = otherTab(page.initial, 'page:own-tabs');
  try {
    await soon();
    tab.type(' there');
    await waitFor(() => expect(page.text()).toBe('base there'));
  } finally { tab.close(); page.close(); }
});

it('and the same person goes on with it', async () => {
  const page = await typedOn('back-again', 'mira');
  try {
    page.type();
    await page.now('noor', true);
    await page.now('mira', true);
    await waitFor(() => expect(page.save).toHaveBeenCalled());
    await waitFor(() => expect(pageSaveStatus('back-again')).toBe('saved'));
    expect(registeredActions!.conflict).toBeUndefined();
  } finally { page.close(); }
});

it('and it isn’t called saved when they are back but can only read now', async () => {
  const page = await typedOn('reader-now', 'mira');
  try {
    page.type();
    await page.now(null, false);
    await page.now('mira', false);
    expect(page.save).not.toHaveBeenCalled();
    expect(page.text()).toBe('base typed');
    expect(pageSaveStatus('reader-now')).toBe('view only');
    expect(registeredActions!.conflict!.typedBy).toBeUndefined();
  } finally { page.close(); }
});

it('text typed while nobody was signed in is saved by who signs in', async () => {
  const page = await typedOn('as-nobody', null);
  try {
    page.type();
    await page.now('mira', true);
    await waitFor(() => expect(page.save).toHaveBeenCalled());
    expect(registeredActions!.conflict).toBeUndefined();
  } finally { page.close(); }
});

it('and is theirs from then on', async () => {
  const page = await typedOn('nobody-then-two', null);
  try {
    page.type();
    await page.now(null, false);
    await page.now('mira', false);
    await page.now('noor', true);
    expect(page.save).not.toHaveBeenCalled();
    expect(registeredActions!.conflict!.typedBy).toBe('i#mira');
  } finally { page.close(); }
});

it('somebody else can discard the text after a question, and then writes as themselves', async () => {
  const page = await typedOn('discarded', 'mira');
  try {
    page.type();
    await page.now('noor', true);
    confirmChoice.mockClear().mockResolvedValueOnce(false);
    await act(async () => { await registeredActions!.conflict!.reload!(); });
    expect(confirmChoice).toHaveBeenCalledWith(expect.objectContaining({title: 'unsaved.discardTitle', description: 'unsaved.discardBody', confirmText: 'unsaved.discardConfirm', destructive: true}));
    expect(page.text()).toBe('base typed');
    expect(page.onDiscard).not.toHaveBeenCalled();
    confirmChoice.mockResolvedValueOnce(false);
    await act(async () => { await registeredActions!.conflict!.reload!('mira@example.com'); });
    expect(confirmChoice).toHaveBeenLastCalledWith(expect.objectContaining({title: 'unsaved.discardTitleBy'}));

    await act(async () => { await registeredActions!.conflict!.reload!(); });
    await waitFor(() => expect(page.text()).toBe('base'));
    expect(page.onDiscard).toHaveBeenCalledWith(expect.objectContaining({name: 'Saved title'}));
    expect(registeredActions!.conflict).toBeUndefined();
    expect(pageSaveStatus('discarded')).not.toBe('not yours');
    expect(page.save).not.toHaveBeenCalled();

    page.type();
    await waitFor(() => expect(page.save).toHaveBeenCalled());
    expect(JSON.stringify(page.save.mock.calls[0][0])).toContain('base typed');
  } finally { page.close(); }
});

it.each([['all of the text', false], ['only a part of it', true]])('a save that succeeds after its person left, with %s', async (_what, more) => {
  const page = await typedOn(`late-save-${more}`, 'mira');
  const id = `late-save-${more}`;
  let saved = () => {};
  page.save.mockImplementation(() => new Promise<void>(resolve => { saved = resolve; }));
  try {
    page.type();
    await waitFor(() => expect(page.save).toHaveBeenCalledOnce());
    if (more) act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(0, 'more '); });
    await page.now('noor', true);
    expect(pageSaveStatus(id)).toBe('not yours');
    await act(async () => { saved(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
    expect(pageSaveStatus(id) === 'not yours').toBe(more);
    expect(registeredActions!.conflict?.typedBy).toBe(more ? 'i#mira' : undefined);
    expect(page.text()).toBe(more ? 'more base typed' : 'base typed');
    expect(page.save).toHaveBeenCalledOnce();
  } finally { page.close(); }
});

it.each([['the title', true], ['the text', false]])('and it stays held while something else isn’t saved: %s arrives first', async (_what, titleFirst) => {
  const {ConnectedPageDocument} = await import('../ConnectedPageDocument');
  realSaver = true; saverDebounceMs = 20;
  signIn(identity('mira'));
  const page = {id: 'both', rev: 1, contentEpoch: 1, name: 'Before', data: await snapshotWithParagraph('base'), properties: {}, updatedAt: 't1'};
  let named = () => {}, stored = () => {}, savesStarted = 0;
  client = {
    ...client, connectionBaseUrl: 'https://books.example', getPage: async () => page, subscribePage: () => () => {},
    renamePage: () => new Promise(resolve => { named = () => resolve({...page, name: 'After', rev: 2}); }),
    savePage: () => { savesStarted++; return new Promise(resolve => { stored = () => resolve({...page, name: 'After', rev: 3}); }); },
  } as unknown as DataClient;
  const element = () => <ConnectedPageDocument pageId="both" />;
  const view = render(element());
  try {
    await waitFor(() => expect(header.title).toBe('Before'));
    act(() => { header.onTitleChange!('After'); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)); });
    act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' typed'); });
    await waitFor(() => expect(savesStarted).toBe(1));
    act(() => { accessPending = true; signIn(null); signIn(identity('noor')); view.rerender(element()); });
    act(() => { accessPending = false; view.rerender(element()); });
    expect(pageSaveStatus('both')).toBe('not yours');
    await act(async () => { (titleFirst ? named : stored)(); await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(pageSaveStatus('both')).toBe('not yours');
    await act(async () => { (titleFirst ? stored : named)(); await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(pageSaveStatus('both')).not.toBe('not yours');
    expect(registeredActions!.conflict).toBeUndefined();
  } finally { view.unmount(); signIn(null); }
});

it('closes the page when the text is discarded by somebody who can’t open it, and asks only once', async () => {
  const page = await typedOn('not-theirs', 'mira');
  try {
    page.type();
    await page.now('noor', true);
    client = {...client, getPage: vi.fn(async () => null)} as unknown as DataClient;
    page.view.rerender(page.element());
    confirmChoice.mockClear();
    await act(async () => { await registeredActions!.conflict!.reload!(); });
    expect(confirmChoice).toHaveBeenCalledWith(expect.objectContaining({title: 'unsaved.discardTitle', description: 'unsaved.discardClose'}));
    expect(page.onDiscard.mock.calls).toEqual([[null]]);
    expect(await registeredActions!.conflict!.confirmLeave()).toBe(true);
    expect(confirmChoice).toHaveBeenCalledOnce();
  } finally { page.close(); }
  expect(page.save).not.toHaveBeenCalled();
});

it('a title that isn’t saved is kept for the person who typed it in the same way', async () => {
  const {ConnectedPageDocument} = await import('../ConnectedPageDocument');
  realSaver = true;
  signIn(identity('mira'));
  const page = {id: 'title', rev: 1, contentEpoch: 1, name: 'Before', data: await snapshotWithParagraph('base'), properties: {}, updatedAt: 't1'};
  const renamePage = vi.fn(async () => { throw new Error('offline'); });
  client = {...client, connectionBaseUrl: 'https://books.example', getPage: async () => page, renamePage, savePage: async () => page, subscribePage: () => () => {}} as unknown as DataClient;
  const view = render(<ConnectedPageDocument pageId="title" />);
  try {
    await waitFor(() => expect(header.title).toBe('Before'));
    act(() => { header.onTitleChange!('After'); });
    await waitFor(() => expect(renamePage).toHaveBeenCalled(), {timeout: 3000});
    act(() => { accessPending = true; signIn(null); signIn(identity('noor')); view.rerender(<ConnectedPageDocument pageId="title" />); });
    renamePage.mockClear();
    act(() => { accessPending = false; view.rerender(<ConnectedPageDocument pageId="title" />); });
    expect(pageSaveStatus('title')).toBe('not yours');
    expect(registeredActions!.conflict!.typedBy).toBe('i#mira');
    await act(async () => {}); // the library opens the page for them
    await act(async () => { await registeredActions!.conflict!.reload!(); });
    expect(header.title).toBe('Before');
    expect(pageSaveStatus('title')).not.toBe('not yours');
    expect(registeredActions!.conflict).toBeUndefined();
    expect(renamePage).not.toHaveBeenCalled();
  } finally { view.unmount(); signIn(null); }
});

it('has nothing to say about a page without unsaved typing when the library turns view only', async () => {
  realSaver = true;
  const {markNetworkViewOnly} = await import('@book.dev/sdk');
  await renderDocument('only-read', await snapshotWithParagraph('base'), vi.fn(async () => {}));
  act(() => { writable = false; markNetworkViewOnly(client); });
  expect(pageSaveStatus('only-read')).not.toBe('view only');
  expect(registeredActions?.conflict).toBeUndefined();
  const close = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(close);
  expect(close.defaultPrevented).toBe(false);
});

/** A page where Mira records a meeting. The sound is still on its way to the library, or it is
 *  there and the transcript isn't. */
async function recordingOn(pageId: string, stage: 'upload' | 'transcript') {
  const {meetingRecorder, setMeetingSessionClient} = await import('@/blockeditor/meetingSessions');
  const {setAssetBridge} = await import('@/lib/assetBridge');
  const {present} = await import('@/lib/person');
  vi.stubGlobal('MediaRecorder', class {
    static isTypeSupported = () => true;
    state = 'inactive'; mimeType = 'audio/webm';
    ondataavailable?: (event: {data: Blob}) => void; onstop?: () => void;
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({data: Object.assign(new Blob(['sound'], {type: 'audio/webm'}), {arrayBuffer: async () => new ArrayBuffer(5)})}); this.onstop?.(); }
  });
  Object.defineProperty(navigator, 'mediaDevices', {configurable: true, value: {getUserMedia: async () => ({getTracks: () => [{stop() {}}], getAudioTracks: () => []})}});
  const page = await typedOn(pageId, 'mira', false, [{id: 'm', type: 'meeting', props: {}, children: []}]);
  const sentBy: (string | null)[] = [], saved: {who: string | null; said: boolean}[] = [];
  let uploaded = () => {}, heard = () => {};
  const upload = new Promise<void>((resolve) => { uploaded = resolve; }), hearing = new Promise<void>((resolve) => { heard = resolve; });
  setAssetBridge({
    putAsset: async () => { sentBy.push(present()); if (stage === 'upload') await upload; return {id: 'sound'}; },
    getAsset: async () => null,
    transcribeAsset: async () => { sentBy.push(present()); await hearing; return {text: 'the roof leaks', durationMs: 1000}; },
  });
  const saves = () => page.save.mockImplementation(async (data) => { saved.push({who: present(), said: JSON.stringify(data).includes('the roof leaks')}); });
  saves();
  const savePage = vi.fn(), applyPageUpdate = vi.fn();
  setMeetingSessionClient({...client, savePage, applyPageUpdate} as unknown as DataClient);
  const meeting = () => findBlock(loadedDoc!, 'm')!.block;
  const session = meetingRecorder({doc: loadedDoc!, readOnly: false} as never, meeting(), pageId);
  await act(async () => { await session.start(); });
  await soon();
  if (stage === 'transcript') { act(() => session.stop()); await soon(); }
  expect(pageSaveStatus(pageId)).toBe('saved');
  return {
    ...page, session, saves, saved, sentBy, savePage, applyPageUpdate,
    transcript: () => (blockProp<{text: string}[]>(meeting(), 'transcript') ?? []).map(({text}) => text),
    /** The library answers what it was asked. */
    finish: async () => { await act(async () => { uploaded(); await new Promise((resolve) => setTimeout(resolve, 20)); heard(); }); await soon(); await soon(); },
    close: () => { session.discard(); page.close(); setMeetingSessionClient(null); setAssetBridge(null); vi.unstubAllGlobals(); },
  };
}

describe.each(['upload', 'transcript'] as const)('a recording whose %s is still on its way when its author signs out', (stage) => {
  describe.each([['with nothing else unsaved', false], ['with other text unsaved', true]])('%s', (_what, more) => {
    it.each([['somebody who may write', 'noor', true], ['somebody who may only read', 'noor', false], ['nobody', null, false]] as const)('stays with its author when next there is %s', async (_who, next, access) => {
      const pageId = `meeting-${stage}-${more}-${next}-${access}`;
      const page = await recordingOn(pageId, stage);
      try {
        if (more) { page.save.mockRejectedValue(new Error('refused')); page.type(); }
        page.saved.length = 0;
        await page.now(next, access);
        expect(page.session.active).toBe(false);
        page.saves();
        await page.finish();
        expect(page.saved, 'nothing is saved by whoever is here now').toEqual([]);
        expect(page.savePage).not.toHaveBeenCalled(); expect(page.applyPageUpdate).not.toHaveBeenCalled();
        expect(pageSaveStatus(pageId)).toBe('not yours');
        expect(registeredActions!.conflict!.typedBy).toBe('i#mira');
        await page.now('mira', true);
        await soon(); await soon();
        expect(page.transcript()).toEqual(['the roof leaks']);
        expect(page.saved[page.saved.length - 1]).toEqual({who: 'i#mira', said: true});
        expect(new Set([...page.saved.map(({who}) => who), ...page.sentBy])).toEqual(new Set(['i#mira']));
        expect(pageSaveStatus(pageId)).toBe('saved');
        expect(registeredActions!.conflict).toBeUndefined();
      } finally { page.close(); }
    });
  });
});

it('a recording stops as soon as its author leaves, while the library hasn’t said yet what the next person may do', async () => {
  const page = await recordingOn('meeting-waiting', 'upload');
  try {
    expect(page.session.active).toBe(true);
    act(() => { accessPending = true; signIn(null); signIn(identity('noor')); page.view.rerender(page.element()); });
    expect(page.session.active).toBe(false);
    await soon();
    expect(page.sentBy).toEqual([]);
    expect(pageSaveStatus('meeting-waiting')).toBe('not yours');
  } finally { page.close(); }
});

it('discarding what is held for somebody discards their unfinished recording too', async () => {
  const page = await recordingOn('meeting-discarded', 'upload');
  try {
    await page.now('noor', true);
    expect(pageSaveStatus('meeting-discarded')).toBe('not yours');
    page.saved.length = 0;
    await act(async () => { await registeredActions!.conflict!.reload!(); });
    await soon();
    expect(pageSaveStatus('meeting-discarded')).not.toBe('not yours');
    expect(page.session.unsaved).toBe(false);
    await page.finish();
    await page.now('mira', true);
    expect([page.sentBy, page.transcript()]).toEqual([[], []]);
    expect(page.saved.filter(({said}) => said)).toEqual([]);
  } finally { page.close(); }
});

describe('a save that the server refuses', () => {
  /** A library that lets its reader change the page, until the test takes that back. */
  const open = async (pageId: string) => {
    realAccess = true; realSaver = true;
    let edit = true;
    let changed = () => {};
    const initial = await snapshotWithParagraph('base');
    const save = vi.fn<(data: PageSnapshot) => Promise<void>>(async () => { if (!edit) throw new Error('OpenBook request failed (403 Forbidden): you do not have write access to this page'); });
    client = {
      ...client, connectionBaseUrl: 'https://books.example',
      getInstanceInfo: async () => ({guestAccess: 'read', claimed: true, ownerSubject: 'i#owner', you: {verifiedVia: 'jws', subject: 'i#reader'}, youRole: 'viewer'}),
      getMyPageAccess: async () => ({edit}),
      subscribeAccess: (listener: () => void) => { changed = listener; return () => {}; },
    } as unknown as DataClient;
    await renderDocument(pageId, initial, save);
    await waitFor(() => expect(header.readOnly).toBe(false)); // a reader, but not on this page
    return {
      save,
      type: () => act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(4, ' typed'); }),
      text: () => blockText(findBlock(loadedDoc!, 'p')!.block)!.toString(),
      set: (next: boolean) => { edit = next; },
      tell: () => act(async () => changed()),
    };
  };

  it('ends editing, keeps the text, says so and offers a copy', async () => {
    const page = await open('refused');
    page.set(false);
    page.type();
    await waitFor(() => expect(pageSaveStatus('refused')).toBe('view only'));
    expect(header.readOnly).toBe(true);
    expect(page.text()).toBe('base typed');
    expect(anyPageSavePending()).toBe(true);
    const tries = page.save.mock.calls.length;
    await act(async () => { await new Promise((done) => setTimeout(done, 100)); });
    expect(page.save).toHaveBeenCalledTimes(tries); // it would be refused every time

    const close = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(close);
    expect(close.defaultPrevented).toBe(true);
    downloadLocal.mockClear();
    await registeredActions!.conflict!.exportLocal!();
    expect(downloadLocal).toHaveBeenCalledWith(expect.stringMatching(/-local-copy\.json$/), expect.stringContaining('base typed'), 'application/json');
  });

  it('saves the text after all once the page can be changed again', async () => {
    const page = await open('refused-then-allowed');
    page.set(false);
    page.type();
    await waitFor(() => expect(pageSaveStatus('refused-then-allowed')).toBe('view only'));
    page.set(true);
    await page.tell();
    await waitFor(() => expect(pageSaveStatus('refused-then-allowed')).toBe('saved'));
    expect(JSON.stringify(page.save.mock.calls[page.save.mock.calls.length - 1][0])).toContain('base typed');
  });

  it('isn’t needed for that: text typed before a change of access stays in the same way', async () => {
    saverDebounceMs = 60_000;
    const page = await open('taken-back');
    page.type();
    page.set(false);
    await page.tell();
    await waitFor(() => expect(pageSaveStatus('taken-back')).toBe('view only'));
    expect(header.readOnly).toBe(true);
    expect(page.text()).toBe('base typed');
  });
});
