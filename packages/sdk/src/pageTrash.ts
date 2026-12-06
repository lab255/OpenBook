/** A page (or its database host) must be restored before pending edits can save. */
export class PageTrashedError extends Error {
  readonly code = 'page-trashed';
  readonly status = 409;
  constructor(readonly containing = false) {
    super(containing ? 'containing page is in trash; restore it before editing' : 'page is in trash; restore it before editing');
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
  constructor(readonly reason: 'ancestor' | 'live-descendant', readonly page?: {id: string; name: string | null}) {
    // Stable machine-readable diagnostic. User-facing explanations belong to
    // the UI locale catalogues; the API carries reason and page separately.
    super(`trash-blocked:${reason}`);
    this.name = 'TrashOperationBlockedError';
  }
}

export interface TrashPurgeResult {
  purged: number;
  blockedCount: number;
  blocked: {id: string; name: string | null}[];
}
