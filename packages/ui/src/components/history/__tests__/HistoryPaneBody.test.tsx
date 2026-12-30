import {afterEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';

const {confirmRestore, getPage, getVersion, listVersions, restoreVersion, savePage, shown, toast} = vi.hoisted(() => ({
  getPage: vi.fn(async (): Promise<unknown> => null),
  getVersion: vi.fn(async (): Promise<unknown> => null),
  savePage: vi.fn(async (page: unknown) => page),
  shown: {lines: [] as string[]},
  toast: vi.fn(),
  confirmRestore: vi.fn(async () => true),
  listVersions: vi.fn(async () => [
    {
      id: 'version-1',
      pageId: 'page-1',
      authorSubject: null,
      authorIssuer: null,
      authorName: null,
      createdAt: '2026-08-11T00:00:00.000Z',
    },
  ]),
  restoreVersion: vi.fn(async ():Promise<{id:string; data:unknown}|null> => ({id: 'page-1', data: {}})),
}));

vi.mock('@/components/ui/toast', () => ({showToast: toast}));

vi.mock('@/data', () => {
  const client = {
    getPage,
    getVersion,
    savePage,
    listVersions,
    restoreVersion,
  };
  return {useData: () => client};
});

vi.mock('@/lib/historyPane', () => ({
  getHistoryTarget: () => ({pageId: 'page-1', revision: 1}),
  subscribeHistoryPane: () => () => undefined,
}));

vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {
    useConfirm: () => confirmRestore,
    useNavigation: () => ({pageLabel: () => 'Test page'}),
    useTranslation: () => ({locale: 'en', t}),
  };
});

vi.mock('@/blockeditor/PresentBlocks', () => ({
  PresentBlocks: ({blocks}: {blocks: Array<{get: (key: string) => unknown}>}) => {
    shown.lines = blocks.map((block) => String(block.get('text'))).filter(Boolean);
    return null;
  },
}));
vi.mock('../VersionDiff', () => ({VersionDiff: () => <div>Version diff</div>}));

import {MENU_DESTRUCTIVE_CLASS} from '@/components/ui/menu-components';
import {HistoryPaneBody} from '../HistoryPaneBody';
import {decodeSnapshot, docToJSON, encodeSnapshot, makeBlock, rootBlocks, type BlockDocSnapshot} from '@/blockeditor/model';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('names who a version is from, a visitor with a mark that is never cut', async () => {
  const version = (id: string, over: object) => ({id, pageId: 'page-1', authorSubject: 's', authorIssuer: 'i', authorName: null, createdAt: '2026-08-11T00:00:00.000Z', ...over});
  listVersions.mockResolvedValueOnce([
    version('a', {authorName: 'Eliot (visitor)', visitor: 'Eliot'}), version('b', {authorName: 'Visitor', visitor: ''}),
    version('c', {authorName: '\u202EavE'}), version('d', {authorName: '\u2800'}), version('e', {authorSubject: null, authorIssuer: null}),
  ] as never);
  const {container} = render(<HistoryPaneBody />);
  await screen.findByText('Automatic checkpoint');
  const plain = (text: string | null | undefined) => (text ?? '').replace(/[\u2068\u2069]/g, '');
  const rows = [...container.querySelectorAll('[role=option]')].slice(1).map((row) => {
    const [name, mark] = row.lastElementChild!.children;
    return [plain(name.textContent), mark?.textContent, name.className, mark?.className];
  });
  expect(rows).toEqual([
    ['Eliot', '(visitor)', 'truncate', 'shrink-0'], ['Visitor', undefined, 'truncate', undefined], ['�avE', undefined, 'truncate', undefined],
    ['Unnamed collaborator', undefined, 'truncate', undefined], ['Automatic checkpoint', undefined, 'truncate', undefined],
  ]);
  fireEvent.click(screen.getByText(/Eliot/));
  expect(plain(container.querySelector('.sticky p')?.textContent)).toMatch(/^Previewing .* · Eliot\(visitor\)$/);
});

describe('HistoryPaneBody entry context menu', () => {
  it('renders version actions and reuses the confirmation-backed restore handler', async () => {
    render(<HistoryPaneBody />);

    fireEvent.contextMenu(await screen.findByText('Automatic checkpoint'));

    expect(screen.getByRole('menuitem', {name: 'Compare with current'})).toBeTruthy();
    const restore = screen.getByRole('menuitem', {name: 'Restore this version'});
    for (const className of MENU_DESTRUCTIVE_CLASS.split(' ')) {
      expect(restore.className.split(' ')).not.toContain(className);
    }
    fireEvent.click(restore);

    await waitFor(() => expect(confirmRestore).toHaveBeenCalledOnce());
    await waitFor(() => expect(restoreVersion).toHaveBeenCalledWith('page-1', 'version-1'));
  });
});

it('R8-6 expired restore reports the missing version and refreshes history',async()=>{
  restoreVersion.mockResolvedValueOnce(null);
  render(<HistoryPaneBody />);
  fireEvent.contextMenu(await screen.findByText('Automatic checkpoint'));
  fireEvent.click(screen.getByRole('menuitem',{name:'Restore this version'}));
  await waitFor(()=>expect(toast).toHaveBeenCalledWith({message:'Version no longer exists.'}));
  expect(listVersions).toHaveBeenCalledTimes(2);
});

describe('a version whose document leaves older text out', () => {
  // As 4.6.3 left a page: the older text beside a document that doesn't have it.
  const hidden = () => {
    const doc = decodeSnapshot(undefined);
    rootBlocks(doc).push([makeBlock({type: 'paragraph', text: 'Accepted suggestion'})]);
    return {editorjs: {blocks: [{id: 'o1', type: 'paragraph', data: {text: 'Older line'}}]}, values: [], names: [], editor: 'blocks', blockdoc: encodeSnapshot(doc)};
  };
  const restoreIt = async () => {
    fireEvent.contextMenu(await screen.findByText('Automatic checkpoint'));
    fireEvent.click(screen.getByRole('menuitem', {name: 'Restore this version'}));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({message: 'Version restored.'}));
  };

  it('is previewed with that text, and restoring it puts the text into the page', async () => {
    const data = hidden();
    getVersion.mockResolvedValue({id: 'version-1', data});
    getPage.mockResolvedValue({id: 'page-1', name: 'Test page', rev: 7, contentEpoch: 2, data});
    restoreVersion.mockResolvedValueOnce({id: 'page-1', data});
    render(<HistoryPaneBody />);
    fireEvent.click(await screen.findByText('Automatic checkpoint'));
    await waitFor(() => expect(shown.lines).toEqual(['Older line', 'Accepted suggestion']));
    expect(savePage).not.toHaveBeenCalled();

    await restoreIt();
    const saved = savePage.mock.calls[0][0] as {data: {blockdoc: BlockDocSnapshot}};
    expect(docToJSON(decodeSnapshot(saved.data.blockdoc)).map((block) => block.text?.[0]?.t).filter(Boolean)).toEqual(['Older line', 'Accepted suggestion']);
  });

  it('counts as restored when only the second step fails: the page then offers the text', async () => {
    const data = hidden();
    getPage.mockResolvedValue(null);
    restoreVersion.mockResolvedValueOnce({id: 'page-1', data});
    render(<HistoryPaneBody />);
    await restoreIt();
    expect(savePage).not.toHaveBeenCalled();
  });

  it('counts as restored when what came back cannot be read', async () => {
    restoreVersion.mockResolvedValueOnce({id: 'page-1', data: {...hidden(), editorjs: {blocks: [null]}}});
    render(<HistoryPaneBody />);
    await restoreIt();
    expect(savePage).not.toHaveBeenCalled();
  });
});
