import React from 'react';
import {act, cleanup, render, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {appendTextToSnapshot, type DataClient, type PageSnapshot} from '@book.dev/sdk';
import type * as Y from 'yjs';
import type {ConnectSaverOptions} from '@/blockeditor/saver';
import {blockText, createDoc, findBlock, decodeSnapshot, type BlockDocSnapshot} from '@/blockeditor/model';
import {projectBlockPageSnapshot} from '@/blockeditor/saveProjection';
import {pageSaveStatus} from '@/lib/pageSaveStatus';

const downloadLocal = vi.hoisted(() => vi.fn());
vi.mock('@/lib/download', async importOriginal => ({...await importOriginal<typeof import('@/lib/download')>(), downloadText:downloadLocal}));

let registeredActions: import('@/lib/pageDocActions').PageDocActions | undefined;
const confirmChoice = vi.fn().mockResolvedValue(true);
let realSaver = false;
let writable = true;
let loadedDoc: Y.Doc | null = null;
let saverOptions: ConnectSaverOptions | null = null;
let client: DataClient;
let acceptRelay: ((update: Uint8Array) => boolean) | undefined;
const observeServerSnapshot = vi.fn();

vi.mock('@/data', () => ({useData: () => client}));

vi.mock('@/providers', () => ({
  useConfirm: () => confirmChoice,
  useNavigation: () => ({blockAnchor: null, clearBlockAnchor: vi.fn(), primaryPageId: null}),
  usePreferences: () => ({
    preferences: {
      general: {spellcheck: true},
      profile: {displayName: 'Test Writer', name: 'Test Writer'},
    },
  }),
  useTheme: () => ({appearance: {dataColors: []}}),
  useTranslation: () => ({t: (key: string) => key}),
}));

vi.mock('@/lib/useCanWrite', () => ({useCanWrite: () => writable}));

vi.mock('@/blockeditor/BlockEditor', () => ({
  BlockEditor: ({doc}: {doc: Y.Doc}) => {
    loadedDoc = doc;
    return <div data-testid="block-editor" />;
  },
}));

vi.mock('@/blockeditor/saver', async importOriginal => {
  const actual = await importOriginal<typeof import('@/blockeditor/saver')>();
  return {
    connectPageSaver: (doc: Y.Doc, _awareness: unknown, options: ConnectSaverOptions) => {
      saverOptions = options;
      if (realSaver) return actual.connectPageSaver(doc, null, {...options, debounceMs: 10});
      return {disconnect: vi.fn(), isSaver: () => true, observeServerSnapshot};
    },
  };
});

vi.mock('@/blockeditor/provider', () => ({
  connectBroadcast: () => ({disconnect: vi.fn()}),
}));

vi.mock('@/blockeditor/relay', () => ({
  connectPageRelay: (_doc: unknown, _id: unknown, _client: unknown, accept: (update: Uint8Array) => boolean) => { acceptRelay = accept; return {disconnect: vi.fn()}; },
}));

vi.mock('@/blockeditor/awareness', () => ({
  blockSelection: vi.fn(),
  connectPageAwareness: () => ({awareness: {}, disconnect: vi.fn(), setSelection: vi.fn()}),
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
vi.mock('@/components/PageProperties', () => ({PageProperties: () => null}));
vi.mock('@/components/PageHeaderControls', () => ({PageHeaderControls: () => null}));
vi.mock('@/components/PageCover', () => ({PageCoverBanner: () => null}));
vi.mock('@/components/presence/PresenceAvatars', () => ({PresenceAvatars: () => null}));
vi.mock('@/components/presence/RemoteCursors', () => ({RemoteCursors: () => null}));
vi.mock('@/components/review/SuggestHost', () => ({SuggestHost: () => null}));
vi.mock('@/components/review/BlockReviewMarkers', () => ({BlockReviewMarkers: () => null}));
vi.mock('@/screens/pageChrome', () => ({PageHeader: () => null}));

vi.mock('@/components/appearance/PageCustomiseBody', () => ({
  usePageHasBackground: () => false,
  usePageThemeStyle: () => undefined,
}));
vi.mock('@/lib/pageFullWidth', () => ({usePageFullWidth: () => false}));
vi.mock('@/lib/pageFont', () => ({pageFontStyle: () => undefined, usePageFonts: () => undefined}));
vi.mock('@/plugins', () => ({pageHasPluginManifest: () => false}));
vi.mock('@/lib/pageDocActions', () => ({registerPageDocActions: (_id: string, actions: import('@/lib/pageDocActions').PageDocActions) => { registeredActions = actions; return () => { if (registeredActions === actions) registeredActions = undefined; }; }}));
vi.mock('@/lib/openDocs', () => ({registerOpenDoc: () => vi.fn()}));
vi.mock('@/lib/aiBridge', () => ({registerBlockEditorDoc: () => vi.fn()}));

import BlockPageDocument from '../BlockPageDocument';

const emptySnapshot = (): PageSnapshot => ({editorjs: {blocks: []}, values: [], names: []});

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
  writable = true;
  observeServerSnapshot.mockClear();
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
    await waitFor(() => expect(saverOptions).not.toBeNull());
    view.rerender(<BlockPageDocument pageId="incoming-page" onLoad={onLoad} onSave={onSave}
      incoming={{version: 1, data: initial}} />);
    await waitFor(() => expect(observeServerSnapshot).toHaveBeenCalledTimes(1));
    const bytes = observeServerSnapshot.mock.calls[0][0] as Uint8Array;
    const blockdoc = initial.blockdoc as {update: string};
    expect(btoa(String.fromCharCode(...bytes))).toBe(blockdoc.update);
  });

  it('C5-JSON stale agent append is refused/reapplied and both edits survive the next keystroke', async () => {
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
      await expect(store.upsertPage({...base, data: staleAgentWrite, expectedRev: base.rev})).rejects.toBeInstanceOf(PageRevisionConflictError);
      const agent = await modifyPage({getPage: id => store.getPage(id), savePage: input => store.upsertPage(input)}, base.id,
        page => ({...page, data: appendTextToSnapshot(page.data, 'agent addition', 'agent')}));
      durable = agent.data;
      view.rerender(<BlockPageDocument pageId={base.id} onLoad={onLoad} onSave={onSave}
        incoming={{version: 1, data: agent.data}} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      const reload = decodeSnapshot((await store.readFresh(base.id))!.data.blockdoc as BlockDocSnapshot);
      try {
        expect(blockText(findBlock(reload, 'p')!.block)!.toString()).toBe('base user edit');
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(blockText(findBlock(loadedDoc!, 'p')!.block)!.toString()).toBe('base user edit');
        expect(blockText(findBlock(loadedDoc!, 'agent-0')!.block)!.toString()).toBe('agent addition');
        expect(blockText(findBlock(reload, 'agent-0')!.block)!.toString()).toBe('agent addition');
      } finally { reload.destroy(); }
      saved = new Promise<void>(resolve => { committed = resolve; });
      act(() => { blockText(findBlock(loadedDoc!, 'p')!.block)!.insert(14, '!'); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10); await saved; });
      expect(onSave).toHaveBeenCalledTimes(2);
      expect((durable.blockdoc as BlockDocSnapshot).blocks[0].text?.[0].t).toBe('base user edit!');
      const afterTyping = decodeSnapshot((await store.readFresh(base.id))!.data.blockdoc as BlockDocSnapshot);
      try {
        expect(blockText(findBlock(afterTyping, 'agent-0')!.block)!.toString()).toBe('agent addition');
        expect(blockText(findBlock(afterTyping, 'p')!.block)!.toString()).toBe('base user edit!');
      } finally { afterTyping.destroy(); }
    } finally { cleanup(); vi.useRealTimers(); await store.close(); }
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
  render(<BlockPageDocument pageId={`load-${kind}`} onLoad={() => Promise.resolve(initial)} onSave={save} />);
  await waitFor(() => expect(loadedDoc).not.toBeNull());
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
  await registeredActions!.conflict!.exportLocal();
  expect(downloadLocal).toHaveBeenLastCalledWith(expect.stringMatching(/-local-copy\.json$/),expect.stringContaining('local typing'),'application/json');
  confirmChoice.mockResolvedValueOnce(false);
  await act(async()=>{await registeredActions!.conflict!.reload();});
  expect(blockText(findBlock(loadedDoc!,'p')!.block)!.toString()).toBe('base local typing');
  expect(pageSaveStatus('recover-conflict')).toBe('conflict');
  const close = new Event('beforeunload', {cancelable: true}); window.dispatchEvent(close);
  expect(close.defaultPrevented).toBe(true);
  await act(async () => { await registeredActions!.conflict!.reload(); });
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
