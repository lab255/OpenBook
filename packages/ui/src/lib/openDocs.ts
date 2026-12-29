import type * as Y from 'yjs';

/**
 * The live Y.Doc of each open block-editor page, keyed by page id — the
 * bridge that lets sibling surfaces (the dataflow split view) read and
 * subscribe to a document another pane owns, without the two components
 * knowing each other. Same module-singleton pattern as pageDocActions.
 */

const docs = new Map<string, Y.Doc>();
const subscribers = new Set<() => void>();

const notify = (): void => subscribers.forEach((cb) => cb());

export function registerOpenDoc(pageId: string, doc: Y.Doc): () => void {
  docs.set(pageId, doc);
  notify();
  return () => {
    if (docs.get(pageId) === doc) {
      docs.delete(pageId);
      notify();
    }
  };
}

export const openDoc = (pageId: string | null | undefined): Y.Doc | undefined =>
  pageId ? docs.get(pageId) : undefined;

/** Documents with unsaved text of somebody who isn't here. They aren't open to anything that
 *  shows or changes pages, but what their author still records has its place in them. */
const held = new Map<string, {doc: Y.Doc; by: string}>();
export function holdDoc(pageId: string, doc: Y.Doc, by: string): () => void {
  const entry = {doc, by};
  held.set(pageId, entry);
  return () => { if (held.get(pageId) === entry) held.delete(pageId); };
}
/** The held document of a page, and whose text is in it. */
export const heldDoc = (pageId: string): {doc: Y.Doc; by: string} | undefined => held.get(pageId);

/** Fires when a doc is registered/removed (not on edits — subscribe to the doc). */
export const subscribeOpenDocs = (cb: () => void): (() => void) => {
  subscribers.add(cb);
  return () => subscribers.delete(cb);
};
