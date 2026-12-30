/**
 * Bridge between the open page documents and the shell: a document registers
 * its export/delete capabilities here (keyed by page id), and the nav-bar
 * page menu renders whatever the *current* page can do. A module singleton,
 * like the plugin command registry — the shell and the documents never hold
 * references to each other.
 */

import {useSyncExternalStore} from 'react';

export type ExportKind =
  | 'md'
  | 'pdf-paged'
  | 'pdf-continuous'
  | 'pdf-slides'
  | 'html'
  | 'html-slides'
  | 'plugin';

export interface PageDocActions {
  /** Registered only while this live document holds changes that can't be saved as they are. */
  conflict?: {
    /** Missing while the page is covered. */
    exportLocal?(): Promise<void>;
    /** `whose`: how the app names the account the changes are from, if it can. */
    reload?(whose?: string): Promise<void>;
    /** Whose changes they are, as `issuer#subject`, if not of the person who uses the app now. */
    typedBy?: string;
    confirmLeave(): Promise<boolean>;
  };
  /** Nothing of the page may show: it has unsaved text of somebody else, and the library hasn't
   *  said that who is here now can open it. */
  covered?: boolean;
  /** Whether it has text that isn't saved because of a change of who is signed in, also while
   *  its author is only just back. */
  keepsText?(): boolean;
  /** Which export formats this document offers (order = menu order). */
  exportKinds: ExportKind[];
  runExport: (kind: ExportKind) => void | Promise<void>;
  /** Move the page to the trash (confirms per user preference). */
  deletePage?: () => void | Promise<void>;
}

const registry = new Map<string, PageDocActions>();
const subscribers = new Set<() => void>();
let version = 0;

const notify = (): void => {
  version += 1;
  subscribers.forEach((cb) => cb());
};

export function registerPageDocActions(pageId: string, actions: PageDocActions): () => void {
  registry.set(pageId, actions);
  notify();
  return () => {
    if (registry.get(pageId) === actions) {
      registry.delete(pageId);
      notify();
    }
  };
}

export const pageDocActions = (pageId: string | null | undefined): PageDocActions | undefined =>
  pageId ? registry.get(pageId) : undefined;

export const subscribePageDocActions = (cb: () => void): (() => void) => {
  subscribers.add(cb);
  return () => subscribers.delete(cb);
};

/** Monotonic change counter — pair with useSyncExternalStore. */
export const pageDocActionsVersion = (): number => version;

/** Navigation asks only documents that would actually leave the visible panes. */
export function hasPageLeaveGuard(ids: Iterable<string>): boolean {
  return [...ids].some(id => !!registry.get(id)?.conflict);
}
export const conflictedPageIds = (): string[] => [...registry.keys()].filter(id => registry.get(id)?.conflict);
/** Pages with changes of somebody who signed out. */
const heldPageIds = (): string[] => [...registry.keys()].filter(id => registry.get(id)?.conflict?.typedBy !== undefined);
/** Pages that stay open also when the library doesn't show them to who asks at the moment. */
export const keptPageIds = (): string[] => [...registry.keys()].filter(id => registry.get(id)?.conflict?.typedBy !== undefined || registry.get(id)?.keepsText?.());
const coveredPageIds = (): string[] => [...registry.keys()].filter(id => registry.get(id)?.covered);
/** Covered pages, one per line, so that it only changes when they do. */
export const useCoveredPages = (): string => useSyncExternalStore(subscribePageDocActions, () => coveredPageIds().join('\n'), () => '');
export const useHeldPages = (): string => useSyncExternalStore(subscribePageDocActions, () => heldPageIds().join('\n'), () => '');
export const isCovered = (pageId: string | null | undefined): boolean => !!pageDocActions(pageId)?.covered;
export const useCovered = (pageId: string | null | undefined): boolean => useSyncExternalStore(subscribePageDocActions, () => isCovered(pageId), () => false);
export async function confirmPageLeave(ids: Iterable<string>): Promise<boolean> {
  for (const id of new Set(ids)) if (registry.get(id)?.conflict && !await registry.get(id)!.conflict!.confirmLeave()) return false;
  return true;
}
