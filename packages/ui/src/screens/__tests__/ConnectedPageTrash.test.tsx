import {act, cleanup, render} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import type {StoredPage} from '@book.dev/sdk';
import {pageSaveStatus, resumePageSaves, flushPageSaves} from '@/lib/pageSaveStatus';
let props: {onTitleChange(value: string): void; title: string};
let onPage: (page: StoredPage) => void;
const renamePage = vi.fn();
vi.mock('@/data', () => ({useData: () => ({renamePage, subscribePage: (_id: string, handlers: {onPage: typeof onPage}) => {onPage = handlers.onPage; return () => {};}})}));
vi.mock('@/providers', () => ({
  clearLastPage: vi.fn(), useConfirm: () => vi.fn(),
  useNavigation: () => ({pages: [], deletePage: vi.fn(), setPageHint: vi.fn(), closePage: vi.fn(), selectPage: vi.fn()}),
  usePreferences: () => ({preferences: {general: {confirmOnTrash: false}}}),
  useTranslation: () => ({t: (key: string) => key}),
}));
vi.mock('@/lib/pageIcon', () => ({hydratePageIcons: vi.fn(), usePageIcon: () => null, writePageIcon: vi.fn()}));
vi.mock('@/components/database/DatabaseView', () => ({DatabaseView: () => null}));
vi.mock('../BlockPageDocument', () => ({default: (value: typeof props) => { props = value; return <div>{value.title}</div>; }}));
import {ConnectedPageDocument} from '../ConnectedPageDocument';
afterEach(() => {cleanup(); vi.useRealTimers(); vi.clearAllMocks();});
test('R4 rename keeps its pending title, reports trash, stops retries and resumes on restore', async () => {
  vi.useFakeTimers();
  const error = Object.assign(new Error('page is in trash'), {code: 'page-trashed'});
  renamePage.mockRejectedValueOnce(error).mockImplementation(async (_id: string, name: string) => ({name, updatedAt: '2030-01-01'}));
  render(<ConnectedPageDocument pageId="title-trash" />);
  await act(async () => {props.onTitleChange('pending title'); await vi.advanceTimersByTimeAsync(600);});
  expect(pageSaveStatus('title-trash')).toBe('trashed');
  await act(async () => {await vi.advanceTimersByTimeAsync(60000);});
  expect(renamePage).toHaveBeenCalledTimes(1);
  await expect(flushPageSaves('title-trash')).rejects.toMatchObject({code: 'page-trashed'});
  await act(async () => {
    onPage({id: 'title-trash', name: 'old title', updatedAt: '2029-01-01', properties: {}, hostedDatabaseId: null, data: {editorjs: {blocks: []}, values: [], names: []}} as unknown as StoredPage);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(renamePage).toHaveBeenCalledTimes(2);
  expect(renamePage).toHaveBeenLastCalledWith('title-trash', 'pending title');
  expect(props.title).toBe('pending title');
  expect(pageSaveStatus('title-trash')).toBe('saved');
  resumePageSaves('title-trash');
  expect(renamePage).toHaveBeenCalledTimes(2);
});

test('W2 title flush terminates after edit and unmount during the rename', async () => {
  let resolve!: (page: unknown) => void;
  renamePage.mockImplementationOnce(() => new Promise(r => {resolve = r;})).mockResolvedValue({name: 'second', updatedAt: '2030'});
  const mounted = render(<ConnectedPageDocument pageId="title-dispose" />);
  await act(async () => {props.onTitleChange('first');});
  const flush = flushPageSaves('title-dispose');
  await act(async () => {props.onTitleChange('second');});
  mounted.unmount();
  resolve({name: 'first', updatedAt: '2030'});
  await flush;
  expect(renamePage.mock.calls.length).toBeLessThanOrEqual(2);
});

test('W3 title probes on editing without restore events and bounds live-event retries', async () => {
  vi.useFakeTimers();
  renamePage.mockRejectedValueOnce(Object.assign(new Error('trash'), {code: 'page-trashed'})).mockResolvedValue({name: 'latest', updatedAt: '2030'});
  render(<ConnectedPageDocument pageId="title-probe" />);
  await act(async () => {props.onTitleChange('first'); await vi.advanceTimersByTimeAsync(600);});
  await act(async () => {
    for (let i = 0; i < 20; i++) {resumePageSaves('title-probe'); await vi.advanceTimersByTimeAsync(100);}
  });
  expect(renamePage).toHaveBeenCalledTimes(1);
  await act(async () => {props.onTitleChange('latest'); await vi.advanceTimersByTimeAsync(61000);});
  expect(renamePage).toHaveBeenCalledTimes(2);
  expect(renamePage).toHaveBeenLastCalledWith('title-probe', 'latest');
});

test('rename departure starts its final attempt immediately, not after the old response', async () => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  let release!: (page: unknown) => void;
  const times: number[] = [];
  renamePage.mockImplementationOnce(() => {times.push(Date.now()); return new Promise(resolve => {release = resolve;});})
    .mockImplementation(async () => {times.push(Date.now()); return {name: 'last', updatedAt: '2030'};});
  const mounted = render(<ConnectedPageDocument pageId="departure-title" />);
  await act(async () => {props.onTitleChange('first'); await vi.advanceTimersByTimeAsync(600); props.onTitleChange('last');});
  mounted.unmount();
  expect(times).toEqual([600, 600]);
  await act(async () => {await vi.advanceTimersByTimeAsync(1000); release({name: 'first', updatedAt: '2030'}); await vi.advanceTimersByTimeAsync(10000);});
  expect(times).toEqual([600, 600]);
});
