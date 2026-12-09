import {expect, test, vi} from 'vitest';
import {modifyPage, PageRevisionConflictError} from './pageRevision';
import {emptyPageSnapshot, type StoredPage} from './index';
const page = (rev?: number): StoredPage => ({id: 'p', rev, name: 'page', data: emptyPageSnapshot(), properties: {}, parentId: null, databaseId: null, hostedDatabaseId: null, deletedAt: null, createdAt: '', updatedAt: ''});

test('retry re-reads and reapplies intent; never resends a stale snapshot', async () => {
  let current = page(1);
  const save = vi.fn(async input => {
    if (input.expectedRev === 1) { current = {...page(2), name: 'peer'}; throw new PageRevisionConflictError(current); }
    expect(input.name).toBe('peer edited'); expect(input.expectedRev).toBe(2);
    return {...current, ...input, rev: 3};
  });
  const result = await modifyPage({getPage: async () => current, savePage: save}, 'p', fresh => ({...fresh, name: `${fresh.name} edited`}));
  expect(result.rev).toBe(3); expect(save).toHaveBeenCalledTimes(2);
});

test('retries are bounded, foreign histories are not retried, legacy servers still work', async () => {
  for (const reason of ['stale-base', 'foreign-history']) {
    const save = vi.fn(async () => { throw new PageRevisionConflictError(page(2), reason); });
    await expect(modifyPage({getPage: async () => page(1), savePage: save}, 'p', fresh => fresh)).rejects.toBeInstanceOf(PageRevisionConflictError);
    expect(save).toHaveBeenCalledTimes(reason === 'stale-base' ? 3 : 1);
  }
  const save = vi.fn(async input => { expect(input.expectedRev).toBeUndefined(); return page(); });
  await modifyPage({getPage: async () => page(), savePage: save}, 'p', fresh => fresh);
  expect(save).toHaveBeenCalledTimes(1);
});
