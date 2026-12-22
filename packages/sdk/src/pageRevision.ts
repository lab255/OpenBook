import type {DataClient} from './client.js';
import type {PageInput, StoredPage} from './types.js';

/** A stale base or an incompatible binary history. Re-read before reapplying intent. */
export const PageRevisionConflictError = /* @__PURE__ */ (() => class PageRevisionConflictError extends Error {
  readonly code = 'page-revision-conflict';
  constructor(readonly page: StoredPage, readonly reason: string = 'stale-base') {
    super(`Page changed (${reason}); re-read and reapply the edit`);
    this.name = 'PageRevisionConflictError';
  }
})();
export type PageRevisionConflictError = InstanceType<typeof PageRevisionConflictError>;

/** Retry the operation, never its stale snapshot. Legacy servers omit rev. */
export async function modifyPage(
  client: Pick<DataClient, 'getPage' | 'savePage'>,
  id: string,
  edit: (page: StoredPage) => PageInput | Promise<PageInput>,
  initial?: StoredPage,
): Promise<StoredPage> {
  for (let attempt = 0; ; attempt++) {
    const page = attempt === 0 && initial ? initial : await client.getPage(id);
    if (!page) throw new Error('page not found');
    const input = await edit(page);
    try { return await client.savePage({...input, id, expectedRev: page.rev}); }
    catch (error) {
      if (!(error instanceof PageRevisionConflictError) || error.reason !== 'stale-base' || attempt >= 2) throw error;
    }
  }
}
