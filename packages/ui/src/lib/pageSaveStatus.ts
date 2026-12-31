import {SAVE_FLUSH_TIMEOUT_MS, waitForSave} from './saveDeadline';
/**
 * Per-page save status, published by the open document(s) and read by the shell
 * chrome (the page-actions cluster shows the *targeted* page's status). A module
 * singleton with a small listener registry — same bridge pattern as
 * {@link lib/pageDocActions} — so the documents and the chrome never reference
 * each other, and a split view can show each pane's page status independently.
 */
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'save failed' | 'trashed' | 'conflict' | 'view only' | 'not yours';

type SaveSource = 'body' | 'title' | `schema:${string}`;
type PageStatuses = Partial<Record<SaveSource, SaveStatus>>;
const statuses = new Map<string, PageStatuses>();

// A successful write only confirms its own part of the page.
const priority: SaveStatus[] = ['trashed', 'conflict', 'not yours', 'view only', 'save failed', 'saving', 'saved'];
function combinedStatus(page: PageStatuses): SaveStatus {
  const active = Object.values(page);
  return priority.find(status => active.includes(status)) ?? 'idle';
}

const listeners = new Set<() => void>();
let version = 0;

/** Publish a page's save status (call from the document; clears on unmount). */
export function setPageSaveStatus(pageId: string | null | undefined, status: SaveStatus | null, source: SaveSource = 'body'): void {
  if (!pageId) return;
  const page = statuses.get(pageId) ?? {};
  if (page[source] === 'trashed' && status !== null && status !== 'trashed' && status !== 'saved') return;
  if (status === null) delete page[source];
  else page[source] = status;
  if (!Object.keys(page).length) statuses.delete(pageId);
  else statuses.set(pageId, page);
  version += 1;
  listeners.forEach((cb) => cb());
}

export const pageSaveStatus = (pageId: string | null | undefined): SaveStatus =>
  combinedStatus((pageId && statuses.get(pageId)) || {});

export const subscribePageSaveStatus = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** Monotonic change counter — pair with useSyncExternalStore. */
export const pageSaveStatusVersion = (): number => version;

/** True while any open page has a save in flight or a failed last save — the
 *  update scheduler's "is a restart risky right now?" probe. */
export function anyPageSavePending(): boolean {
  for (const page of statuses.values()) {
    // Rolled-back edits have no local work to lose. Check every source so
    // the visible failure cannot mask another save still in progress.
    for (const [source, status] of Object.entries(page)) {
      if (source.endsWith(':rollback') && status === 'save failed') continue;
      if (status === 'saving' || status === 'save failed' || status === 'trashed' || status === 'conflict' || status === 'view only' || status === 'not yours') return true;
    }
  }
  return false;
}

/** Open content/title savers register here so every trash affordance can flush. */
export interface PageSaveLifecycle {
  flush(): Promise<void>;
  resume(): void;
  /** Send what is unsaved now, without waiting: the browser is about to drop this page. */
  leave(): void;
  /** Whether the server hasn't confirmed something typed here yet. */
  hasUnsavedEdits(): boolean;
  /** The last save failed, or has had no answer for a while (`ANSWER_EXPECTED_MS`). */
  isStuck?(): boolean;
  /** It saves the title, not the text. */
  title?: true;
  /** What is on its way has arrived or failed, also after the page was left. */
  settled?(): Promise<unknown>;
}
const savers = new Map<string, Set<PageSaveLifecycle>>();
export function registerPageSaver(pageId: string, saver: PageSaveLifecycle): () => void {
  const entries = savers.get(pageId) ?? new Set<PageSaveLifecycle>();
  entries.add(saver);
  savers.set(pageId, entries);
  return () => {
    entries.delete(saver);
    if (!entries.size) savers.delete(pageId);
  };
}
export async function flushPageSaves(pageId: string): Promise<void> {
  const deadline = Date.now() + SAVE_FLUSH_TIMEOUT_MS;
  for (const saver of [...(savers.get(pageId) ?? [])]) {
    if (Date.now() >= deadline || !await waitForSave(saver.flush(), deadline)) return;
  }
}
export function sendUnsavedEdits(): void {
  for (const saver of [...savers.values()].flatMap(entries => [...entries])) saver.leave();
}
export const openPageIds = (): string[] => [...savers.keys()];
export const pageHasUnsavedEdits = (pageId: string): boolean =>
  [...(savers.get(pageId) ?? [])].some(saver => saver.hasUnsavedEdits());
/** Something is unsaved, and a last request can't be trusted to save it. */
export const isPageStuck = (pageId: string): boolean =>
  [...(savers.get(pageId) ?? [])].some(saver => saver.hasUnsavedEdits() && saver.isStuck?.());
/** Follows an open page beyond the moment it is left. Null if it isn't open. */
export function followPage(pageId: string): {unsaved(): boolean; titleUnsaved(): boolean; settled(): Promise<unknown>} | null {
  const all = [...(savers.get(pageId) ?? [])];
  return all.length ? {
    unsaved: () => all.some(saver => saver.hasUnsavedEdits()),
    titleUnsaved: () => all.some(saver => saver.title && saver.hasUnsavedEdits()),
    settled: () => Promise.all(all.map(saver => saver.settled?.())),
  } : null;
}
export function resumePageSaves(pageId: string): void {
  for (const saver of savers.get(pageId) ?? []) saver.resume();
}
export async function trashAfterSaving(pageId: string, remove: () => Promise<unknown>): Promise<void> {
  try { await waitForSave(flushPageSaves(pageId), Date.now() + SAVE_FLUSH_TIMEOUT_MS); }
  catch { /* Best effort: transport failures and already-trashed pages must not block delete. */ }
  await remove();
}
