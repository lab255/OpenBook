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

test.each(['2026-12-06T00:00:02.000Z', '2026-12-06T00:00:01.500Z'])('KNOWN VIOLATION C5-OBSERVATION non-increasing updatedAt %s suppresses a distinct peer snapshot', async stamp => {
  const page: StoredPage = {
    id: 'p', name: 'Page', data: {editorjs: {blocks: []}, values: [], names: []},
    hostedDatabaseId: null, databaseId: null, parentId: null, properties: {}, deletedAt: null,
    createdAt: '2026-12-06T00:00:00.000Z', updatedAt: '2026-12-06T00:00:01.000Z',
  };
  const saved = {...page, updatedAt: '2026-12-06T00:00:02.000Z'};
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
  const stale = {...saved, updatedAt: stamp, data: {...page.data, editorjs: {blocks: [{type: 'paragraph', data: {text: 'different peer snapshot'}}]}}};
  act(() => { onPage(stale); });
  expect(props.incoming).toBeUndefined();
  act(() => { onPage({...stale, updatedAt: '2026-12-06T00:00:03.000Z'}); });
  expect(props.incoming?.data).toEqual(stale.data);
});
