/** Minimal Yjs read surface; no runtime dependency on Yjs. */
interface BlockArray { toArray(): unknown[] }
interface BlockNode {
  get(key: string): unknown;
  readonly _item: {readonly id: {readonly client: number; readonly clock: number}} | null;
}
interface BlockDocument { getArray(name: string): BlockArray }
interface BlockTypes {
  isArray(value: unknown): value is BlockArray;
  isMap(value: unknown): value is BlockNode;
}
export const BLOCK_MOVE_ORIGIN = '_openbookMoveOrigin';
export function blockInsertionIdentity(node: BlockNode): string {
  const id = node._item!.id;
  return `${id.client}.${id.clock}`;
}

/** Only explicitly marked clones share identity. Ambiguous legacy copies remain
 * visible with deterministic projected IDs. Unique descendants of losing copies
 * are appended to the winning container, in descending insertion-ID order of
 * their source container. No replicated state is changed by this projection. */
export function liveBlockIdentities(doc: BlockDocument, types: BlockTypes) {
  const root = doc.getArray('blocks');
  const arrays = new Map<BlockArray, BlockNode[]>();
  const nodes = (a: BlockArray): BlockNode[] => {
    let result = arrays.get(a);
    if (!result) { result = a.toArray().filter(types.isMap); arrays.set(a, result); }
    return result;
  };
  const children = (b: BlockNode): BlockArray | undefined => {
    const c = b.get('children'); return types.isArray(c) ? c : undefined;
  };
  const compare = (a: BlockNode, b: BlockNode): number => {
    const x = a._item!.id, y = b._item!.id;
    return y.client - x.client || y.clock - x.clock;
  };
  const all = [...nodes(root)];
  const rawIds = new Map<unknown, BlockNode>();
  let duplicates = false;
  let hasLayout = false;
  for (let i = 0; i < all.length; i++) {
    const b = all[i], id = b.get('id');
    const type = b.get('type');
    hasLayout ||= type === 'column' || type === 'columns';
    if (rawIds.has(id)) duplicates = true;
    rawIds.set(id, b);
    const c = children(b); if (c) all.push(...nodes(c));
  }
  if (!duplicates) return {
    has: (b: BlockNode) => rawIds.get(b.get('id')) === b,
    node: (id: string) => rawIds.get(id),
    id: (b: BlockNode) => String(b.get('id')),
    blocks: nodes,
    copies: (b: BlockNode) => [b],
    changed: false,
    hasLayout,
    parent: (b: BlockNode) => (b as BlockNode & {parent: BlockArray}).parent,
  };
  const groups = new Map<string, BlockNode[]>();
  const keys = new Map<BlockNode, string>();
  const pending = [...nodes(root)];
  for (let i = 0; i < pending.length; i++) {
    const b = pending[i];
    const origin = b.get(BLOCK_MOVE_ORIGIN);
    const key = JSON.stringify([String(b.get('id')), typeof origin === 'string' ? origin : blockInsertionIdentity(b)]);
    keys.set(b, key);
    const group = groups.get(key) ?? []; group.push(b); groups.set(key, group);
    const c = children(b); if (c) pending.push(...nodes(c));
  }
  const ids = new Map<BlockNode, string>();
  const used = new Set(pending.map(b => String(b.get('id'))));
  const claimed = new Set<string>();
  for (const [, group] of [...groups].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    group.sort(compare);
    const original = String(group[0].get('id'));
    let id = original;
    if (claimed.has(id)) {
      const origin = group[0].get(BLOCK_MOVE_ORIGIN) ?? blockInsertionIdentity(group[0]);
      id = `${original}~${encodeURIComponent(JSON.stringify(String(origin)))}`;
      while (used.has(id)) id += '~';
    }
    claimed.add(original); used.add(id);
    for (const b of group) ids.set(b, id);
  }
  const selected = new Set<BlockNode>();
  const winners = new Map<string, BlockNode>();
  const aliases = new Map<BlockArray, BlockArray>();
  const parents = new Map<BlockNode, BlockArray>();
  const lists = new Map<BlockArray, BlockNode[]>();
  let level: {list: BlockArray; candidates: BlockNode[]}[] = [{list: root, candidates: nodes(root)}];
  while (level.length) {
    const candidates = level.flatMap(e => e.candidates).sort(compare);
    for (const b of candidates) {
      const key = keys.get(b)!;
      if (!winners.has(key)) { winners.set(key, b); selected.add(b); }
    }
    const next: typeof level = [];
    for (const {list, candidates: local} of level) {
      const visible = local.filter(b => selected.has(b));
      lists.set(list, visible);
      for (const b of visible) parents.set(b, list);
      for (const b of visible) {
        const c = children(b);
        if (!c) continue;
        const copies = groups.get(keys.get(b)!)!;
        const merged = [...nodes(c)];
        for (const other of copies) {
          if (other === b) continue;
          const oc = children(other);
          if (oc) { aliases.set(oc, c); merged.push(...nodes(oc)); }
        }
        next.push({list: c, candidates: merged});
      }
    }
    level = next;
  }
  const byId = new Map([...selected].map(b => [ids.get(b)!, b]));
  return {
    node: (id: string) => byId.get(id),
    hasLayout,
    parent: (b: BlockNode) => parents.get(b),
    has: (b: BlockNode) => selected.has(b),
    id: (b: BlockNode) => ids.get(b) ?? String(b.get('id')),
    blocks: (a: BlockArray) => lists.get(aliases.get(a) ?? a) ?? [],
    copies: (b: BlockNode) => groups.get(keys.get(b)!) ?? [b],
    changed: selected.size !== pending.length || pending.some(b => ids.get(b) !== b.get('id')),
  };
}
