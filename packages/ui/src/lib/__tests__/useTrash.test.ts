import {act, renderHook} from '@testing-library/react';
import {expect, test, vi} from 'vitest';
import {TrashOperationBlockedError, type PageMeta} from '@book.dev/sdk';
import {useTrash} from '../useTrash';
const mocks = vi.hoisted(() => ({purgePage: vi.fn(), emptyTrash: vi.fn().mockResolvedValue(0), emptyTrashDetails: vi.fn(), listTrash: vi.fn().mockResolvedValue([]), showToast: vi.fn()}));
vi.mock('@/data', () => ({useData: () => mocks}));
vi.mock('@/providers', async () => {const {t} = await import('@/i18n'); return {useConfirm: () => async () => true, useTranslation: () => ({t})};});
vi.mock('@/components/ui/toast', () => ({showToast: mocks.showToast}));
test('Z3 purge refusal is shown to the user and clears busy without an unhandled rejection', async () => {
  const error = new TrashOperationBlockedError('live-descendant');
  mocks.purgePage.mockRejectedValueOnce(error);
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.purge({id: 'root', name: 'Root'} as PageMeta);});
  expect(mocks.showToast).toHaveBeenCalledWith({message: expect.stringContaining('cannot access')});
  expect(result.current.busy).toBeNull();
});

test('AA3 empty trash explains blocked roots and the restore remedy', async () => {
  mocks.emptyTrashDetails.mockResolvedValueOnce({purged: 0, blockedCount: 2, blocked: [{id: 'a', name: 'Alpha'}, {id: 'b', name: 'Beta'}]});
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.emptyTrash();});
  expect(mocks.showToast).toHaveBeenCalledWith({message: expect.stringMatching(/Alpha.*Beta.*Restore/)});
  expect(result.current.busy).toBeNull();
});

test('bulk refusal limits names while preserving the total blocked count', async () => {
  mocks.emptyTrashDetails.mockResolvedValueOnce({purged: 0, blockedCount: 20, blocked: Array.from({length: 20}, (_, i) => ({id: String(i), name: `Root-${i}`}))});
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.emptyTrash();});
  const message = mocks.showToast.mock.calls[mocks.showToast.mock.calls.length - 1]![0].message;
  expect(message).toContain('20');
  expect(message).toContain('Root-0');
  expect(message).not.toContain('Root-5');
  expect(message).toContain('15 more');
});
