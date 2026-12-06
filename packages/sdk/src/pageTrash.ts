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

/** A trash operation must act on a complete, independently trashed root. */
export class TrashOperationBlockedError extends Error {
  readonly code = 'trash-blocked';
  readonly status = 409;
  constructor(readonly reason: 'ancestor' | 'live-descendant') {
    super(reason === 'ancestor'
      ? 'A containing page is in trash. Restore or delete that page first.'
      : 'This page contains a live page and cannot be permanently deleted. Restore it before managing its contents.');
    this.name = 'TrashOperationBlockedError';
  }
}
