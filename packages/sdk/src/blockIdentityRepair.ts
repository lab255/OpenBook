/** Minimal Yjs surface, shared by editor and server without a Yjs dependency. */
interface BlockArray { toArray(): unknown[] }
interface BlockNode {
  get(key: string): unknown;
  set(key: string, value: unknown): unknown;
  readonly parent: unknown;
  readonly _item: {readonly id: {readonly client: number; readonly clock: number}} | null;
}
interface BlockDocument { getArray(name: string): BlockArray; transact(fn: () => void, origin?: unknown): void }
interface BlockTypes {
  isArray(value: unknown): value is BlockArray;
  isMap(value: unknown): value is BlockNode;
}
/** Only concurrent deterministic cell creation uses this marker. Moves omit it. */
export const BLOCK_CONSTITUENT = '_c';
export function blockInsertionIdentity(node: BlockNode): string {
  const id = node._item!.id;
  return `${id.client.toString(36)}.${id.clock.toString(36)}`;
}

/** Identity-only projection. Every move copy keeps its complete physical subtree.
 * For a collision, the smallest immutable Yjs insertion ID keeps the original ID.
 * Renames are materialized before editing/saving, so later moves and deletion of
 * the original-ID copy cannot change the other copy's identity.
 * The sole structural exception here is explicitly marked concurrent creation of
 * the same deterministic cell in the same physical row (TBL-8). */
export function liveBlockIdentities(doc: BlockDocument, types: BlockTypes) {
  const arrays = new Map<BlockArray, BlockNode[]>();
  const nodes = (a: BlockArray): BlockNode[] => {
    let list = arrays.get(a);
    if (!list) {
      const raw = a.toArray();
      list = raw.every(types.isMap) ? raw : raw.filter(types.isMap);
      arrays.set(a, list);
    }
    return list;
  };
  const all = [...nodes(doc.getArray('blocks'))];
  const groups = new Map<string, BlockNode[]>();
  const unique = new Map<string, BlockNode>();
  let hasLayout = false;
  for (let i = 0; i < all.length; i++) {
    const b = all[i], id = String(b.get('id'));
    const previous = unique.get(id);
    if (previous) { const group = groups.get(id) ?? [previous]; group.push(b); groups.set(id, group); }
    else unique.set(id, b);
    if (!hasLayout) { const type = b.get('type'); hasLayout = type === 'column' || type === 'columns'; }
    const children = b.get('children'); if (types.isArray(children)) all.push(...nodes(children));
  }
  if (!groups.size) {
    const byId = unique;
    return {hasLayout, node: (id: string) => byId.get(id), id: (b: BlockNode) => String(b.get('id')),
      has: () => true, blocks: nodes, copies: (b: BlockNode) => [b], parent: (b: BlockNode) => b.parent as BlockArray,
      changed: false, repair: () => 0};
  }
  for (const [id, b] of unique) if (!groups.has(id)) groups.set(id, [b]);
  const ids = new Map<BlockNode, string>();
  const exceptions = new Map<BlockNode, BlockNode[]>();
  const excluded = new Set<BlockNode>();
  const used = new Set(groups.keys());
  const compare = (a: BlockNode, b: BlockNode) => a._item!.id.client - b._item!.id.client || a._item!.id.clock - b._item!.id.clock;
  for (const [id, group] of groups) {
    group.sort(compare);
    const keeper = group[0]; ids.set(keeper, id);
    const creation = keeper.get(BLOCK_CONSTITUENT) === true && keeper.get('type') === 'cell';
    const family = [keeper];
    for (const b of group.slice(1)) {
      if (creation && b.get(BLOCK_CONSTITUENT) === true && b.get('type') === 'cell' && b.parent === keeper.parent) {
        ids.set(b, id); excluded.add(b); family.push(b); continue;
      }
      let alias = `~${blockInsertionIdentity(b)}`;
      while (used.has(alias)) alias += '~';
      ids.set(b, alias); used.add(alias);
    }
    for (const b of family) exceptions.set(b, family);
  }
  const byId = new Map(all.filter(b => !excluded.has(b)).map(b => [ids.get(b)!, b]));
  const renames = all.filter(b => ids.get(b) !== b.get('id'));
  return {
    hasLayout,
    node: (id: string) => byId.get(id),
    id: (b: BlockNode) => ids.get(b) ?? String(b.get('id')),
    has: (b: BlockNode) => !excluded.has(b),
    blocks: (a: BlockArray) => nodes(a).filter(b => !excluded.has(b)),
    copies: (b: BlockNode) => exceptions.get(b) ?? [b],
    parent: (b: BlockNode) => b.parent as BlockArray,
    changed: renames.length > 0 || excluded.size > 0,
    repair: () => {
      if (renames.length) doc.transact(() => {
        for (const b of renames) b.set('id', ids.get(b)!);
      }, 'block-identity');
      return renames.length;
    },
  };
}
