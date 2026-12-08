import {act, cleanup, render, waitFor} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import type {DataClient, StoredPage} from '@book.dev/sdk';
import type {PageDocumentProps} from '../pageChrome';

let props: PageDocumentProps;
let client: DataClient;
let onPage: (page: StoredPage) => void;
const {noop} = vi.hoisted(() => ({noop: () => {}}));
vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/providers', () => ({
  clearLastPage: noop,
  useConfirm: () => noop,
  usePreferences: () => ({preferences: {general: {confirmOnTrash: false}}}),
  useTranslation: () => ({t: (key: string) => key}),
  useNavigation: () => ({pages: [], deletePage: noop, setPageHint: noop, closePage: noop, selectPage: noop}),
}));
vi.mock('@/lib/pageIcon', () => ({hydratePageIcons: () => {}, usePageIcon: () => null, writePageIcon: () => {}}));
vi.mock('@/components/database/DatabaseView', () => ({DatabaseView: () => null}));
vi.mock('../BlockPageDocument', () => ({default: (value: PageDocumentProps) => { props = value; return null; }}));
import ConnectedPageDocument from '../ConnectedPageDocument';
afterEach(cleanup);

test.each(['2026-12-06T00:00:02.000Z', '2026-12-06T00:00:01.500Z'])('C5-OBSERVATION revision admits distinct peer snapshot with non-increasing updatedAt %s', async stamp => {
  const page: StoredPage = {
    id: 'p', rev: 1, name: 'Page', data: {editorjs: {blocks: []}, values: [], names: []},
    hostedDatabaseId: null, databaseId: null, parentId: null, properties: {}, deletedAt: null,
    createdAt: '2026-12-06T00:00:00.000Z', updatedAt: '2026-12-06T00:00:01.000Z',
  };
  const saved = {...page, rev: 2, updatedAt: '2026-12-06T00:00:02.000Z'};
  client = {
    getPage: async () => page,
    savePage: async () => saved,
    subscribePage: (_id: string, handlers: {onPage: (page: StoredPage) => void}) => {
      onPage = handlers.onPage;
      return noop;
    },
  } as unknown as DataClient;
  render(<ConnectedPageDocument pageId="p" />);
  await waitFor(() => expect(onPage).toBeDefined());
  await act(async () => { await props.onLoad!(); await props.onSave!(page.data); });
  const stale = {...saved, rev: 3, updatedAt: stamp, data: {...page.data, editorjs: {blocks: [{type: 'paragraph', data: {text: 'different peer snapshot'}}]}}};
  act(() => { onPage(stale); });
  expect(props.incoming?.data).toEqual(stale.data);
  act(() => { onPage({...stale, updatedAt: '2026-12-06T00:00:03.000Z'}); });
  expect(props.incoming?.data).toEqual(stale.data);
});

test('a slow initial read cannot lower the revision learned from an event', async () => {
  const page = {id: 'p', rev: 1, contentEpoch: 1, name: 'old', data: {editorjs: {blocks: []}, values: [], names: []}, properties: {}, updatedAt: 't1'} as unknown as StoredPage;
  let release!: (page: StoredPage) => void;
  const savePage = vi.fn(async () => ({...page, rev: 4}));
  client = {getPage: () => new Promise<StoredPage>(resolve => { release = resolve; }), savePage,
    subscribePage: (_id: string, handlers: {onPage: (page: StoredPage) => void}) => { onPage = handlers.onPage; return noop; },
  } as unknown as DataClient;
  render(<ConnectedPageDocument pageId="p" />);
  let load!: Promise<unknown>;
  act(() => { load = props.onLoad!(); });
  const latest = {...page, rev: 3, name: 'new', updatedAt: 't3'};
  act(() => { onPage(latest); });
  await act(async () => { release(page); await load; });
  await act(async () => { await props.onSave!(latest.data); });
  expect(savePage.mock.calls[0]).toEqual([{id: 'p', name: 'new', data: latest.data, revisionAware:true, expectedRev: 3}]);
});

test.each(['not base64!', btoa('not a Yjs update')])('a corrupt stored binary is explicitly reseeded with its revision: %s', async update => {
  const page = {id: 'p', rev: 1, contentEpoch: 1, name: 'fallback', data: {blockdoc: {update, blocks: []}, editorjs: {blocks: []}, values: [], names: []}, properties: {}, updatedAt: 't1'} as unknown as StoredPage;
  const savePage = vi.fn(async () => ({...page, rev: 2, contentEpoch: 2}));
  client = {getPage: async () => page, savePage, subscribePage: () => noop} as unknown as DataClient;
  render(<ConnectedPageDocument pageId="p" />);
  await act(async () => { await props.onLoad!(); await props.onSave!(page.data); });
  expect(savePage.mock.calls[0]).toEqual([{id: 'p', name: 'fallback', data: page.data, revisionAware:true, expectedRev: 1, replace: true}]);
});

test('a conflict response advances the base revision for an adopted canonical seed', async () => {
  const {PageRevisionConflictError} = await import('@book.dev/sdk');
  const page = {id: 'p', rev: 1, contentEpoch: 1, name: 'seed', data: {editorjs: {blocks: []}, values: [], names: []}, properties: {}, updatedAt: 't1'} as unknown as StoredPage;
  const canonical = {...page, rev: 3, contentEpoch: 3};
  const savePage = vi.fn().mockRejectedValueOnce(new PageRevisionConflictError(canonical, 'foreign-history')).mockResolvedValue({...canonical, rev: 4});
  client = {getPage: async () => page, savePage, subscribePage: () => noop} as unknown as DataClient;
  render(<ConnectedPageDocument pageId="p" />);
  await act(async () => { await props.onLoad!(); await Promise.resolve(props.onSave!(page.data)).catch(() => undefined); });
  expect(props.incoming?.data).toEqual(canonical.data);
  await act(async () => { await props.onSave!(canonical.data); });
  expect(savePage.mock.calls[1][0].expectedRev).toBe(3);
});
