import * as Y from 'yjs';
import type {PageSnapshot} from '@book.dev/sdk';
import {encodeSnapshot, makeBlock, type BlockDocSnapshot, type NewBlock} from './model';

const revisions = new WeakMap<PageSnapshot, number | undefined>();
export function rememberSnapshotRevision(snapshot: PageSnapshot, revision: number | undefined): void { revisions.set(snapshot, revision); }
const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, stable(child)])) : value;

/** Default Yjs users use random uint32 IDs. Seeds occupy [2^32, 2^53),
 * disjoint from those users; the full digest also detects a truncated-ID collision. */
export async function seedJsonPage(pageId: string, snapshot: PageSnapshot, revision = revisions.get(snapshot)): Promise<Y.Doc> {
  const blocks = (snapshot.blockdoc as BlockDocSnapshot).blocks;
  const json = stable({pageId, revision: revision ?? null, blocks});
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(json))));
  const hash = [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
  const value = Number.parseInt(hash.slice(0, 13), 16); // exactly 52 bits
  const withIds = (list: NewBlock[], path: string): NewBlock[] => list.map((block, i) => ({
    ...block, id: block.id ?? `${path}-${i}`,
    ...(block.children ? {children: withIds(block.children, `${path}-${i}`)} : {}),
  }));
  const build = (): string => {
    const seed = new Y.Doc(); seed.clientID = 2 ** 32 + value;
    try {
      seed.getMap('_jsonSeed').set('hash', hash);
      const normalized = (stable(blocks) as NewBlock[] | undefined) ?? [];
      seed.getArray('blocks').push(withIds(normalized.length ? normalized : [{type: 'paragraph'}], `seed-${hash}`).map(makeBlock));
      // Resolve #464 identity/alias metadata while the deterministic seed owns it.
      return encodeSnapshot(seed).update;
    } finally { seed.destroy(); }
  };
  const update = build();
  if (update !== build()) throw new Error('JSON codec is not deterministic; use the conflict fallback');
  const doc = new Y.Doc(); Y.applyUpdate(doc, Uint8Array.from(atob(update), c => c.charCodeAt(0)));
  return doc;
}

/** Full snapshots with no shared history must not be merged into another base. */
export function sharesHistory(doc: Y.Doc, update: Uint8Array): boolean {
  const hash = doc.getMap('_jsonSeed').get('hash');
  if (hash) for (const struct of Y.decodeUpdate(update).structs) {
    if (struct instanceof Y.Item && (struct.parent as unknown) === '_jsonSeed' && struct.parentSub === 'hash' && struct.content.getContent()[0] !== hash) return false;
  }
  const own = Y.decodeStateVector(Y.encodeStateVector(doc));
  const other = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update));
  return !own.size || !other.size || [...other].some(([id, clock]) => clock > 0 && (own.get(id) ?? 0) > 0);
}

/** Incremental peer edits refer to existing parent/origin items. An unrelated
 * full seed instead introduces a root with no dependency on our history. */
export function hasForeignRoot(doc: Y.Doc, update: Uint8Array): boolean {
  const own = Y.decodeStateVector(Y.encodeStateVector(doc));
  let root = false;
  const known = (id: unknown): boolean => id instanceof Y.ID && (own.get(id.client) ?? 0) > id.clock;
  for (const struct of Y.decodeUpdate(update).structs) {
    if (known(struct.id)) return false;
    if (struct instanceof Y.Item) {
      if (known(struct.parent) || known(struct.origin) || known(struct.rightOrigin)) return false;
      if ((struct.parent as unknown) === 'blocks') root = true;
    }
  }
  return root;
}
