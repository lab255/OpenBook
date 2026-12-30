import * as Y from 'yjs';
import type {DataClient, PageSnapshot} from '@book.dev/sdk';
import {fingerprint, openLegacyPage} from './legacyPage';
import {blockChildren, blockText, decodeSnapshot, docToJSON, freshBlockInput, makeBlock, migrateLegacyBlocks, rootBlocks, type BlockDocSnapshot, type BlockJSON, type BlockMap, type NewBlock} from './model';

/**
 * Up to 4.6.3, accepting a suggestion on a closed page in the old format started from an
 * empty document. Everything written before then stayed stored but was no longer shown.
 * This finds that text, and puts it back when someone asks for it.
 */

type LegacyBlocks = Parameters<typeof migrateLegacyBlocks>[0];
export type OlderTextClient = Pick<DataClient, 'getPage' | 'listVersions' | 'getVersion'>;

const legacyBlocks = (data: PageSnapshot): LegacyBlocks => {
  const blocks = (data.editorjs as {blocks?: unknown} | null | undefined)?.blocks;
  return Array.isArray(blocks) ? blocks as LegacyBlocks : [];
};
const shownBlocks = (data: PageSnapshot): BlockJSON[] => (data.blockdoc as BlockDocSnapshot | undefined)?.blocks ?? [];

function flatten<Block extends {children?: Block[]}>(blocks: Block[]): Block[] {
  return blocks.flatMap((block) => [block, ...flatten(block.children ?? [])]);
}

/** What a reader would miss: each line of text, and each embed. */
function contentOf(blocks: Array<NewBlock | BlockJSON>): string[] {
  return flatten(blocks as NewBlock[]).flatMap(({type, text, props}) => {
    const line = (typeof text === 'string' ? text : (text ?? []).map((run) => run.t).join('')).trim();
    if (line) return [line];
    const embed = props?.pageId ?? props?.source ?? props?.name;
    return typeof embed === 'string' && embed ? [`${type}:${embed}`] : [];
  });
}

/** More than half, so that a page whose text was put back by hand is left alone. */
function mostlyMissing(older: PageSnapshot, shown: BlockJSON[]): boolean {
  const lines = contentOf(migrateLegacyBlocks(legacyBlocks(older), {values: older.values, names: older.names}));
  const present = new Set(contentOf(shown));
  return lines.filter((line) => !present.has(line)).length > lines.length / 2;
}

/**
 * Whether a stored state holds text in the old format that its document doesn't show. An
 * ordinary page keeps a copy of its own blocks in the same place, under the same ids.
 */
function hidesOlderText(data: PageSnapshot): boolean {
  const own = new Set(flatten(shownBlocks(data)).map((block) => block.id));
  return !legacyBlocks(data).some((block) => own.has((block as {id?: string}).id ?? '')) && mostlyMissing(data, shownBlocks(data));
}

// What was decided about the older text, stored with the page. The server reads it too: it
// keeps the version that has the text until then, and for 30 days more (`olderTextDecided`
// in `pageContent.ts`). Every change is sent as an edit made here, or the other devices
// would hold back what is typed after it.
const decision = (doc: Y.Doc): Y.Map<unknown> => doc.getMap('_olderText');
const decide = (doc: Y.Doc, what: 'shown' | 'notNeeded', value: unknown): void =>
  doc.transact(() => { decision(doc).set(what, value); }, 'local');
/** The older text is in the document, or was deleted from it by hand. */
const isShown = (doc: Y.Doc): boolean => !!decision(doc).get('shown');
/** Whether somebody had the older text put back, or said that it isn't needed. */
export const isOlderTextSettled = (doc: Y.Doc): boolean => isShown(doc) || !!decision(doc).get('notNeeded');

/** Calls back when somebody, here or elsewhere, decides or undoes that. */
export function onOlderTextSettled(doc: Y.Doc, changed: () => void): () => void {
  const map = decision(doc);
  map.observe(changed);
  return () => map.unobserve(changed);
}

/** Says that nobody needs the older text, and when. Returns a way to take that back. */
export function declineOlderText(doc: Y.Doc): () => void {
  decide(doc, 'notNeeded', Date.now());
  return () => decide(doc, 'notNeeded', false);
}

/** A page that was converted, or written as a whole, says so in its history. */
function mayHideOlderText(doc: Y.Doc): boolean {
  return !isOlderTextSettled(doc)
    && !doc.getMap('_jsonSeed').has('hash')
    && !Y.decodeStateVector(Y.encodeStateVector(doc)).has(1); // the author of every conversion
}

/**
 * The stored state that holds the older text, or null. The first edit after the text went
 * out of sight writes over it, and from then on only the page's history has it.
 */
export async function findOlderText(client: OlderTextClient, pageId: string, stored: PageSnapshot, doc: Y.Doc): Promise<PageSnapshot | null> {
  if (!stored.blockdoc || !mayHideOlderText(doc)) return null;
  if (hidesOlderText(stored)) return stored;

  const versions = await client.listVersions(pageId, {limit: 1000}); // newest first
  const read = new Map<number, PageSnapshot | null>();
  const version = async (index: number): Promise<PageSnapshot | null> => {
    if (!read.has(index)) read.set(index, (await client.getVersion(pageId, versions[index].id))?.data ?? null);
    return read.get(index) ?? null;
  };
  const isOlder = async (index: number): Promise<boolean> => {
    const data = await version(index);
    return !!data && (!data.blockdoc || hidesOlderText(data));
  };
  let last = versions.length - 1;
  if (last < 0 || !await isOlder(last)) return null;
  for (let first = 0; first < last;) {
    const middle = Math.floor((first + last) / 2);
    if (await isOlder(middle)) last = middle;
    else first = middle + 1;
  }
  const older = await version(last);
  const next = last > 0 ? await version(last - 1) : stored;
  // Gone at once, not edited away line by line, and still not there. Where somebody had it put
  // back and undid that, the state after it may well show it.
  const undone = decision(doc).get('shown') === false;
  return older && next && (undone || mostlyMissing(older, shownBlocks(next))) && mostlyMissing(older, docToJSON(doc)) ? older : null;
}

/**
 * Reads the older text. What it returns puts that above everything else in a document, as one
 * step that the editor can undo, and returns a way to take it out again.
 */
export async function readOlderText(client: Pick<DataClient, 'getPage'>, pageId: string, older: PageSnapshot): Promise<(doc: Y.Doc) => () => void> {
  const converted = await openLegacyPage(pageId, older, (id) => client.getPage(id));
  // The same text gets the same ids on every device, so that it is known when it comes twice.
  const blocks = docToJSON(converted).map((block, index) => (
    {...freshBlockInput(block as NewBlock), id: `older-${fingerprint(JSON.stringify([index, block])).toString(36)}`}));
  converted.destroy();
  return (doc) => putBack(doc, blocks);
}

/** All that a block says and shows, without its ids. */
const wording = (block: BlockMap): unknown => [
  block.get('type'), blockText(block)?.toDelta(), (block.get('props') as Y.Map<unknown> | undefined)?.toJSON(), blockChildren(block)?.map(wording),
];

function putBack(doc: Y.Doc, blocks: Array<NewBlock & {id: string}>): () => void {
  const root = rootBlocks(doc);
  const ids = new Set(blocks.map((block) => block.id));
  const present = (): Array<{index: number; id: string; block: BlockMap}> => root.toArray()
    .map((block, index) => ({index, id: String(block.get('id')), block})).filter(({id}) => ids.has(id));

  if (isShown(doc)) return () => {}; // someone else was faster
  doc.transact(() => {
    if (present().length === 0) root.insert(0, blocks.map(makeBlock));
    decide(doc, 'shown', Date.now());
  }, 'local');

  // Two devices that put it back before they heard of each other both have it twice then. Both
  // take out the same copies. One that was changed since stays: it may say something new.
  const dropCopies = (): void => {
    const first = new Map<string, BlockMap>();
    const extra = present().filter(({id, block}) => {
      const other = first.get(id);
      if (!other) first.set(id, block);
      return !!other && JSON.stringify(wording(other)) === JSON.stringify(wording(block));
    });
    if (extra.length > 0) doc.transact(() => { for (const {index} of extra.reverse()) root.delete(index, 1); }, 'block-identity');
  };
  // Undo and redo only know about blocks. Keep the mark in step with them, but only when it was
  // they who took the text out or brought it back: it may also have been deleted on purpose.
  let there = true;
  doc.on('afterTransaction', ({changed, origin}: Y.Transaction) => {
    if (!changed.has(root as never)) return;
    const was = there;
    there = present().length > 0;
    if (!(origin instanceof Y.UndoManager)) {
      if (origin !== 'local') dropCopies();
    } else if (was !== there && isShown(doc) !== there && (there || origin.undoing)) decide(doc, 'shown', there && Date.now());
  });
  return () => doc.transact(() => {
    for (const {index} of present().reverse()) root.delete(index, 1);
    decide(doc, 'shown', false);
  }, 'local');
}

/** Whether an entry of the page's history has older text that its document doesn't show. */
export function versionHidesOlderText(data: PageSnapshot): boolean {
  if (!data.blockdoc) return false;
  const doc = decodeSnapshot(data.blockdoc as BlockDocSnapshot);
  try { return mayHideOlderText(doc) && hidesOlderText(data); } finally { doc.destroy(); }
}

/**
 * The document of an entry of the page's history, with all of its text: also what was stored
 * before pages had a document, and what a document left out of sight. The caller destroys it.
 */
export async function openVersion(client: Pick<DataClient, 'getPage'>, pageId: string, data: PageSnapshot): Promise<Y.Doc> {
  if (!data.blockdoc) return openLegacyPage(pageId, data, (id) => client.getPage(id));
  const show = versionHidesOlderText(data) ? await readOlderText(client, pageId, data) : null;
  const doc = decodeSnapshot(data.blockdoc as BlockDocSnapshot);
  show?.(doc);
  return doc;
}
