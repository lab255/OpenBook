import * as Y from 'yjs';
import {isNetworkViewOnly, type DataClient, type StoredPage} from '@book.dev/sdk';
import {isRefused} from '@/components/settings/adminGate';
import {SAVE_FLUSH_TIMEOUT_MS, waitForSave} from '@/lib/saveDeadline';
import type {PageCopy, Stored, UnsavedPage} from '@/lib/unsavedPages';
import {sharesHistory} from './jsonSeed';
import {docToJSON, rootBlocks, type BlockDocSnapshot, type NewBlock} from './model';
import {docOf} from './newPageText';
import {projectBlockPageSnapshot} from './saveProjection';
import type {UnsavedEdits} from './saver';

/** The document of a page that was left, and what in it wasn't saved then. */
export interface UnsavedText extends UnsavedEdits {
  doc: Y.Doc;
}

const isEmpty = (block: NewBlock): boolean => block.type === 'paragraph' && !block.text?.length && !block.children?.length;
const parentItem = (item: Y.Item): Y.Item | null => (item.parent as Y.AbstractType<unknown>)._item;

/** The lines, tables and other blocks that were changed: also those of somebody else, which only
 *  got a tick or a format, or lost a word. `counts` says which additions matter. */
function changedLines({doc, since, deleted}: UnsavedText, counts?: (item: Y.Item) => boolean): NewBlock[] {
  const root = rootBlocks(doc);
  const lines = new Set<unknown>();
  const add = (item: Y.Item | Y.GC): void => {
    let at: Y.Item | null = item instanceof Y.Item ? item : null;
    while (at && at.parent !== root) at = parentItem(at);
    if (at) lines.add((at.content as Y.ContentType).type);
  };
  for (const [author, from] of since) for (const item of doc.store.clients.get(author) ?? []) {
    if (item instanceof Y.Item && !item.deleted && item.id.clock + item.length > from && (!counts || counts(item))) add(item);
  }
  if (!counts) for (const [author, start, length] of deleted) {
    for (let clock = start; clock < Math.min(start + length, Y.getState(doc.store, author));) {
      const item = Y.getItem(doc.store, Y.createID(author, clock)) as Y.Item | Y.GC;
      add(item);
      clock = item.id.clock + item.length;
    }
  }
  const all = JSON.parse(JSON.stringify(docToJSON(doc))) as NewBlock[];
  return all.filter((block, i) => lines.has(root.get(i)) && !isEmpty(block)).map((block) => ({...block, id: undefined}));
}

/**
 * Brings what isn't stored into `stored`, the document as the library has it. `missing` is what that
 * lacked, `lost` the lines that somebody else deleted meanwhile: what was typed in them is stored,
 * but nobody sees it. Null: the page was replaced, and the two don't belong together.
 */
export function mergeUnsaved(stored: Y.Doc, text: UnsavedText): {missing: Uint8Array | null; lost: NewBlock[]} | null {
  if (!sharesHistory(stored, Y.encodeStateAsUpdate(text.doc))) return null;
  const before = Y.snapshot(stored);
  const missing = Y.encodeStateAsUpdate(text.doc, Y.encodeStateVector(stored));
  Y.applyUpdate(stored, missing);
  const lost = changedLines(text, (item) => {
    const line = parentItem(item);
    return !!line && (Y.getItem(stored.store, line.id) as Y.Item | Y.GC).deleted;
  });
  return {missing: Y.equalSnapshots(before, Y.snapshot(stored)) ? null : missing, lost};
}

export const isReplaced = (page: StoredPage, left: StoredPage | null): boolean =>
  page.contentEpoch !== undefined && left?.contentEpoch !== undefined && page.contentEpoch > left.contentEpoch;

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const updateOf = (page: StoredPage | null): string | undefined => (page?.data.blockdoc as BlockDocSnapshot | undefined)?.update;

/** Sends what is missing in the text, small enough to arrive after the window is gone. Not the
 *  title: that could replace a newer one of somebody else. */
export function sendUnsaved(client: DataClient, {pageId, text, page}: UnsavedPage): void {
  const stored = updateOf(page);
  if (!text || !stored || !client.applyPageUpdate || isNetworkViewOnly(client)) return;
  const state = Y.encodeStateVectorFromUpdate(Uint8Array.from(atob(stored), (c) => c.charCodeAt(0)));
  void client.applyPageUpdate(pageId, toBase64(Y.encodeStateAsUpdate(text.doc, state)), text.doc.clientID, true).catch(() => undefined);
}

/** One try. What the library has by now decides what is sent, so nothing gets there twice. */
export async function storeUnsaved(client: DataClient, left: UnsavedPage, goesOn: () => boolean): Promise<Stored> {
  const {pageId, text} = left;
  await waitForSave(left.settled(), Date.now() + SAVE_FLUSH_TIMEOUT_MS);
  const copy = (of: string, title: string | null | undefined, blocks: NewBlock[]): PageCopy | 'stored' =>
    title || blocks.length ? {of, title: title ?? '', blocks} : 'stored';
  const all = () => copy(left.name, left.title?.typed, text ? changedLines(text) : []);
  try {
    for (let tries = 0; tries < 3 && goesOn(); tries++) {
      const page = await client.getPage(pageId);
      if (!goesOn() || isNetworkViewOnly(client)) return 'again';
      if (!page || page.deletedAt) return all();
      const doc = text && await docOf(client, page);
      const merged = doc && (isReplaced(page, left.page) ? null : mergeUnsaved(doc, text));
      const refused = page.access?.edit === false;
      if (doc && merged?.missing) {
        if (refused) return all();
        if (!goesOn()) return 'again';
        if (updateOf(page) && client.applyPageUpdate && await client.applyPageUpdate(pageId, toBase64(merged.missing), text.doc.clientID)) continue;
        const data = await projectBlockPageSnapshot(doc, page.data);
        if (!goesOn()) return 'again';
        await client.savePage({id: pageId, name: page.name, data, revisionAware: true, expectedRev: page.rev});
        continue; // and look again: somebody can have deleted the line at that moment
      }
      const lost = text ? merged?.lost ?? changedLines(text) : [];
      let title: string | null | undefined; // theirs stays, and this one is offered
      if (left.title && (page.name ?? null) !== left.title.typed) {
        if (refused || !left.title.names.has(page.name ?? null)) title = left.title.typed;
        else {
          if (!goesOn()) return 'again';
          await client.renamePage(pageId, left.title.typed);
        }
      }
      if (title === undefined) left.title = undefined; // once: from now on it is anybody's to change
      return copy(title === undefined ? left.name : page.name ?? '', title, lost);
    }
  } catch (error) {
    if (isRefused(error) && !isNetworkViewOnly(client)) return all();
    // The last save of the page itself arrived.
    if (!left.title && left.isStored()) return 'stored';
  }
  return 'again';
}
