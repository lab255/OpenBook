import * as Y from 'yjs';
import {jsonPageSeed, seedBlockTree, type PageSnapshot, type SeedBlock} from '@book.dev/sdk';
import {makeBlock, type BlockDocSnapshot, type NewBlock} from './model';

const bases = new WeakMap<PageSnapshot, {revision: number | undefined; epoch: number | undefined}>();
export function rememberSnapshotRevision(snapshot: PageSnapshot, revision: number | undefined, contentEpoch?: number): void { bases.set(snapshot, {revision, epoch: contentEpoch}); }
export function snapshotRevision(snapshot: PageSnapshot) { return bases.get(snapshot); }
export function copySnapshotRevision(base: PageSnapshot | null, capture: PageSnapshot): void {
  const known = base && bases.get(base); if (known) bases.set(capture, known);
}

/** Freeze the token when a document incorporates a snapshot. Events may reuse
 * the same PageSnapshot object for later metadata revisions. */
export function documentSnapshotBase(snapshot: PageSnapshot): PageSnapshot {
  const base = {...snapshot}; copySnapshotRevision(snapshot, base); return base;
}

/** Both server and editor use the same seed identity and construction codec. */
export async function seedJsonPage(pageId: string, snapshot: PageSnapshot, contentEpoch = bases.get(snapshot)?.epoch): Promise<Y.Doc> {
  const plan = await jsonPageSeed(pageId, contentEpoch, ((snapshot.blockdoc as BlockDocSnapshot)?.blocks ?? []) as SeedBlock[]);
  const seed = new Y.Doc(); seed.clientID = plan.clientID;
  try {
    seed.getMap('_jsonSeed').set('hash', plan.hash);
    seed.getArray('blocks').push(plan.blocks.map(block => seedBlockTree(block, {
      map: entries => new Y.Map(entries), array: items => { const array = new Y.Array(); array.push(items); return array; },
      text: runs => { const text = new Y.Text(); let offset = 0; for (const run of runs) { text.insert(offset, run.t, run.a ?? {}); offset += run.t.length; } return text; },
    })));
    const update = Y.encodeStateAsUpdate(seed);
    // A plugin constructor outside the shared codec must use the visible
    // conflict fallback, never claim the canonical seed identity for other bytes.
    const check = new Y.Doc(); check.clientID = plan.clientID;
    try {
      check.getMap('_jsonSeed').set('hash', plan.hash);
      check.getArray('blocks').push(plan.blocks.map(block => makeBlock(block as NewBlock)));
      const actual = Y.encodeStateAsUpdate(check);
      if (actual.length !== update.length || actual.some((byte, i) => byte !== update[i])) throw new Error('JSON codec is not deterministic; use the conflict fallback');
    } finally { check.destroy(); }
    const doc = new Y.Doc(); Y.applyUpdate(doc, update); return doc;
  } finally { seed.destroy(); }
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
