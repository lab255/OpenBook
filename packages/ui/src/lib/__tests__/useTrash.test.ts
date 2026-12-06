import {act, renderHook} from '@testing-library/react';
import {expect, test, vi} from 'vitest';
import {TrashOperationBlockedError, type PageMeta} from '@book.dev/sdk';
import {useTrash} from '../useTrash';
import {t} from '@/i18n';
const mocks = vi.hoisted(() => ({purgePage: vi.fn(), emptyTrash: vi.fn().mockResolvedValue(0), emptyTrashDetails: vi.fn(), listTrash: vi.fn().mockResolvedValue([]), showToast: vi.fn()}));
vi.mock('@/data', () => ({useData: () => mocks}));
vi.mock('@/providers', async () => {const {t} = await import('@/i18n'); return {useConfirm: () => async () => true, useTranslation: () => ({t})};});
vi.mock('@/components/ui/toast', () => ({showToast: mocks.showToast}));
test('Z3 purge refusal is shown to the user and clears busy without an unhandled rejection', async () => {
  const error = new TrashOperationBlockedError('live-descendant');
  mocks.purgePage.mockRejectedValueOnce(error);
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.purge({id: 'root', name: 'Root'} as PageMeta);});
  expect(mocks.showToast).toHaveBeenCalledWith({message: t('trash.blockedLive', {page: t('common.untitled')})});
  expect(result.current.busy).toBeNull();
});

test('AA3 empty trash explains blocked roots and the restore remedy', async () => {
  mocks.emptyTrashDetails.mockResolvedValueOnce({purged: 0, blockedCount: 2, blocked: [{id: 'a', name: 'Alpha'}, {id: 'b', name: 'Beta'}]});
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.emptyTrash();});
  expect(mocks.showToast).toHaveBeenCalledWith({message: expect.stringMatching(/Alpha.*Beta.*Restore/)});
  expect(result.current.busy).toBeNull();
});
