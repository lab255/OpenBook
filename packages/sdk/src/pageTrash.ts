/** A page (or its database host) must be restored before pending edits can save. */
export class PageTrashedError extends Error {
  readonly code = 'page-trashed';
  readonly status = 409;
  constructor() {
    super('page is in trash; restore it before editing');
    this.name = 'PageTrashedError';
  }
}
/** Also recognizes errors crossing a worker/local-client boundary. */
export function isPageTrashedError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'page-trashed';
}
