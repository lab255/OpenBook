import {act, renderHook} from '@testing-library/react';
import {expect, test, vi} from 'vitest';
import {TrashOperationBlockedError, type PageMeta} from '@book.dev/sdk';
import {useTrash} from '../useTrash';
const mocks = vi.hoisted(() => ({purgePage: vi.fn(), emptyTrash: vi.fn().mockResolvedValue(0), emptyTrashDetails: vi.fn(), listTrash: vi.fn().mockResolvedValue([]), showToast: vi.fn(), getMyPageAccess: vi.fn(), rights: {change: true, manage: true, erase: true, settled: true}}));
vi.mock('../rights', () => ({useLibraryRights: () => mocks.rights}));
vi.mock('@/data', () => ({useData: () => mocks}));
vi.mock('@/providers', async () => {const {t} = await import('@/i18n'); return {useConfirm: () => async () => true, useTranslation: () => ({t})};});
vi.mock('@/components/ui/toast', () => ({showToast: mocks.showToast}));
test('Z3 purge refusal is shown to the user and clears busy without an unhandled rejection', async () => {
  const error = new TrashOperationBlockedError('live-descendant');
  mocks.purgePage.mockRejectedValueOnce(error);
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.purge!({id: 'root', name: 'Root'} as PageMeta);});
  expect(mocks.showToast).toHaveBeenCalledWith({message: expect.stringContaining('cannot access')});
  expect(result.current.busy).toBeNull();
});

test('AA3 empty trash explains blocked roots and the restore remedy', async () => {
  mocks.emptyTrashDetails.mockResolvedValueOnce({purged: 0, blockedCount: 2, blocked: [{id: 'a', name: 'Alpha'}, {id: 'b', name: 'Beta'}]});
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.emptyTrash!();});
  expect(mocks.showToast).toHaveBeenCalledWith({message: expect.stringMatching(/Alpha.*Beta.*Restore/)});
  expect(result.current.busy).toBeNull();
});

test('a reader finds only what they may put back, and can’t empty it for everybody', async () => {
  mocks.rights = {change: false, manage: false, erase: true, settled: true};
  mocks.listTrash.mockResolvedValue([{id: 'mine', name: 'Mine'}, {id: 'theirs', name: 'Theirs'}, {id: 'unanswered', name: 'Unanswered'}]);
  mocks.getMyPageAccess.mockImplementation(async (id: string) => { if (id === 'unanswered') throw new Error('offline'); return {edit: id === 'mine'}; });
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.refresh();});
  expect(result.current.items.map(({id}) => id)).toEqual(['mine', 'unanswered']);
  expect(result.current.emptyTrash).toBeUndefined();
  mocks.rights = {change: true, manage: true, erase: true, settled: true};
  mocks.listTrash.mockResolvedValue([]);
});

test('a reader’s long trash is asked about a few pages at a time, and not again after each restore', async () => {
  mocks.rights = {change: false, manage: false, erase: true, settled: true};
  const all = Array.from({length: 50}, (_, i) => ({id: String(i), name: `Page ${i}`}));
  mocks.listTrash.mockResolvedValue(all);
  let now = 0;
  let most = 0;
  mocks.getMyPageAccess.mockReset().mockImplementation(async () => { most = Math.max(most, ++now); await Promise.resolve(); now--; return {edit: true}; });
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.refresh();});
  expect(result.current.items).toHaveLength(50);
  expect(most).toBeLessThanOrEqual(6);
  mocks.purgePage.mockResolvedValueOnce(undefined);
  mocks.listTrash.mockResolvedValue(all.slice(1));
  await act(async () => {await result.current.purge!(all[0] as PageMeta);});
  expect(result.current.items).toHaveLength(49);
  expect(mocks.getMyPageAccess).toHaveBeenCalledTimes(50);
  mocks.rights = {change: true, manage: true, erase: true, settled: true};
  mocks.listTrash.mockResolvedValue([]);
});

test('a slower look from before doesn’t bring back a page that is gone', async () => {
  let answer!: (pages: object[]) => void;
  mocks.listTrash.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; })).mockResolvedValueOnce([{id: 'b', name: 'B'}]);
  const {result} = renderHook(() => useTrash());
  let slow!: Promise<void>;
  act(() => { slow = result.current.refresh(); });
  await act(async () => {await result.current.refresh();});
  await act(async () => { answer([{id: 'a', name: 'A'}, {id: 'b', name: 'B'}]); await slow; });
  expect(result.current.items.map(({id}) => id)).toEqual(['b']);
  expect(result.current.loading).toBe(false);
});

test('nothing is asked until it is known who is here', async () => {
  mocks.rights = {change: false, manage: false, erase: false, settled: false};
  mocks.listTrash.mockClear();
  const {result, rerender} = renderHook(() => useTrash());
  await act(async () => {await result.current.refresh();});
  expect(result.current.loading).toBe(true);
  expect(mocks.listTrash).not.toHaveBeenCalled();
  mocks.rights = {change: true, manage: true, erase: true, settled: true};
  mocks.getMyPageAccess.mockClear();
  rerender();
  await act(async () => {await result.current.refresh();});
  expect(result.current.loading).toBe(false);
  expect(mocks.listTrash).toHaveBeenCalledTimes(1);
  expect(mocks.getMyPageAccess).not.toHaveBeenCalled();
});

test('bulk refusal limits names while preserving the total blocked count', async () => {
  mocks.emptyTrashDetails.mockResolvedValueOnce({purged: 0, blockedCount: 20, blocked: Array.from({length: 20}, (_, i) => ({id: String(i), name: `Root-${i}`}))});
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.emptyTrash!();});
  const message = mocks.showToast.mock.calls[mocks.showToast.mock.calls.length - 1]![0].message;
  expect(message).toContain('20');
  expect(message).toContain('Root-0');
  expect(message).not.toContain('Root-5');
  expect(message).toContain('15 more');
});

test('a connected computer empties nothing and deletes nothing for good, whatever it may change', async () => {
  mocks.rights = {change: true, manage: false, erase: false, settled: true};
  mocks.listTrash.mockResolvedValueOnce([{id: 'a', name: 'A'}]);
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.refresh();});
  expect(result.current.items).toHaveLength(1);
  expect([result.current.emptyTrash, result.current.purge]).toEqual([undefined, undefined]);
  mocks.rights = {change: true, manage: true, erase: true, settled: true};
});
