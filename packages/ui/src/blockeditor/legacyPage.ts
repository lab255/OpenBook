import * as Y from 'yjs';
import {CONVERSION_MARK, isConversionMark, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {createSeededDoc, docToJSON, makeBlock, migrateLegacyBlocks, rootBlocks, type NewBlock} from './model';

type LegacyBlocks = Parameters<typeof migrateLegacyBlocks>[0];

const legacyBlocks = (data: PageSnapshot | null | undefined): LegacyBlocks => (data?.editorjs as {blocks?: LegacyBlocks} | undefined)?.blocks ?? [];
const linkedPages = (blocks: LegacyBlocks): string[] =>
  [...new Set(blocks.filter((b) => b.type === 'subpage' || b.type === 'database').map((b) => b.data?.pageId).filter((v): v is string => typeof v === 'string'))];

const HISTORY = '_jsonSeed'; // the mark that the server and every editor compare before they merge

/** 52 bits of a text, for telling two conversions apart. Not for anything secret. */
export function fingerprint(text: string): number {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ text.charCodeAt(i), 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b & 0xfffff) * 2 ** 32 + (a >>> 0);
}

/**
 * The document of a page that is still stored in the old format. Everyone who converts the
 * same page to the same content gets the same document, so their edits merge.
 *
 * The names of linked pages are part of the content, and they can differ: a page that one
 * device can't read, or one renamed since. Edits must never merge across that difference,
 * they would land in the wrong place. So a page with links is converted under an author of
 * its content's own, and a different conversion is seen as what it is: another history.
 */
export function convertLegacyPage(pageId: string, data: PageSnapshot | null | undefined, pageLabels?: Map<string, string>): Y.Doc {
  const blocks = legacyBlocks(data);
  // The reactive context (cell values + the name index) rides along so
  // sliders keep their live values and expr sources resolve to names.
  const doc = createSeededDoc(migrateLegacyBlocks(blocks, {values: data?.values, names: data?.names, pageLabels}), `mig-${pageId}`);
  if (linkedPages(blocks).length === 0) return doc;
  const content = docToJSON(doc);
  doc.destroy();
  const print = fingerprint(JSON.stringify(content));
  const seed = new Y.Doc();
  seed.clientID = 2 ** 32 + print; // above every author that an editor picks for itself
  seed.getMap(HISTORY).set('hash', `${CONVERSION_MARK}${print.toString(16)}`);
  rootBlocks(seed).push(content.map((block) => makeBlock(block as NewBlock)));
  const converted = new Y.Doc();
  Y.applyUpdate(converted, Y.encodeStateAsUpdate(seed));
  seed.destroy();
  return converted;
}

/** Converts a page after asking for the names of the pages it links to. */
export async function openLegacyPage(pageId: string, data: PageSnapshot | null | undefined, getPage: (id: string) => Promise<StoredPage | null>): Promise<Y.Doc> {
  const pageLabels = new Map<string, string>();
  await Promise.all(
    linkedPages(legacyBlocks(data)).map(async (linkId) => {
      const linked = await getPage(linkId).catch(() => null);
      if (linked?.name) pageLabels.set(linkId, linked.name);
    }),
  );
  return convertLegacyPage(pageId, data, pageLabels);
}

/** Whether the document began as a conversion that others may have made differently. */
export function hasOwnConversion(doc: Y.Doc): boolean {
  return isConversionMark(doc.getMap(HISTORY).get('hash'));
}

/**
 * Whether an edit from elsewhere builds on something that this document doesn't have. Yjs
 * keeps such an edit aside, and it would be stored with the next save: the page would then
 * look related to the other conversion, and merging the two would show everything twice.
 */
export function buildsOnOtherHistory(doc: Y.Doc, update: Uint8Array): boolean {
  const known = Y.decodeStateVector(Y.encodeStateVector(doc));
  const {structs, ds} = Y.decodeUpdate(update);
  for (const struct of structs) {
    if (struct instanceof Y.Skip) continue;
    const {client, clock} = struct.id;
    if (clock > (known.get(client) ?? 0)) return true;
    known.set(client, Math.max(known.get(client) ?? 0, clock + struct.length));
  }
  const missing = (id: unknown): boolean => id instanceof Y.ID && id.clock >= (known.get(id.client) ?? 0);
  return structs.some((struct) => struct instanceof Y.Item && (missing(struct.origin) || missing(struct.rightOrigin) || missing(struct.parent)))
    || [...ds.clients].some(([client, ranges]) => ranges.some((range) => range.clock + range.len > (known.get(client) ?? 0)));
}
