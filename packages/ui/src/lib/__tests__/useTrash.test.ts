import {act, renderHook} from '@testing-library/react';
import {expect, test, vi} from 'vitest';
import {TrashOperationBlockedError, type PageMeta} from '@book.dev/sdk';
import {useTrash} from '../useTrash';
const mocks = vi.hoisted(() => ({purgePage: vi.fn(), listTrash: vi.fn().mockResolvedValue([]), showToast: vi.fn()}));
vi.mock('@/data', () => ({useData: () => mocks}));
vi.mock('@/providers', () => ({useConfirm: () => async () => true, useTranslation: () => ({t: (key: string) => key})}));
vi.mock('@/components/ui/toast', () => ({showToast: mocks.showToast}));
test('Z3 purge refusal is shown to the user and clears busy without an unhandled rejection', async () => {
  const error = new TrashOperationBlockedError('live-descendant');
  mocks.purgePage.mockRejectedValueOnce(error);
  const {result} = renderHook(() => useTrash());
  await act(async () => {await result.current.purge({id: 'root', name: 'Root'} as PageMeta);});
  expect(mocks.showToast).toHaveBeenCalledWith({message: error.message});
  expect(result.current.busy).toBeNull();
});
