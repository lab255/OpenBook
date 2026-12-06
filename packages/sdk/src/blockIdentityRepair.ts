/** Minimal Yjs read surface; the SDK has no Yjs runtime dependency. */
interface BlockArray {
  readonly length: number;
  get(index: number): unknown;
}
interface BlockNode {
  get(key: string): unknown;
  readonly _item: {readonly id: {readonly client: number; readonly clock: number}} | null;
}
interface BlockDocument {
  getArray(name: string): BlockArray;
}
interface BlockTypes {
  isArray(value: unknown): value is BlockArray;
  isMap(value: unknown): value is BlockNode;
}

/**
 * The live block tree is a deterministic view of clone-based move conflicts.
 * Prefer the shallowest reachable copy, then the greatest immutable Yjs insertion
 * ID (client, clock). Process parents before children: a copy inside a suppressed
 * parent is never allowed to suppress a reachable copy elsewhere.
 *
 * Losing copies stay in replicated state, like retained conflict history. Never
 * delete them as a repair: with partial delivery, deleting a parent can destroy
 * the child another peer selected, and merging the two repairs loses every copy.
 * This read repair emits no updates, cannot ping-pong, and runs identically on
 * live clients, binary reloads, server projections and exports. Explicit user
 * moves/deletes consume all currently known copies of the affected logical IDs.
 */
export function liveBlockIdentities(doc: BlockDocument, types: BlockTypes): ReadonlySet<BlockNode> {
  const selected = new Set<BlockNode>();
  const ids = new Set<string>();
  const nodes = (array: BlockArray): BlockNode[] => {
    const result: BlockNode[] = [];
    for (let i = 0; i < array.length; i++) {
      const node = array.get(i);
      if (types.isMap(node)) result.push(node);
    }
    return result;
  };
  let level = nodes(doc.getArray('blocks'));
  while (level.length) {
    level.sort((a, b) => {
      const x = a._item?.id;
      const y = b._item?.id;
      return (y?.client ?? 0) - (x?.client ?? 0) || (y?.clock ?? 0) - (x?.clock ?? 0);
    });
    const next: BlockNode[] = [];
    for (const node of level) {
      const id = node.get('id');
      if (typeof id === 'string' && ids.has(id)) continue;
      if (typeof id === 'string') ids.add(id);
      selected.add(node);
      const children = node.get('children');
      if (types.isArray(children)) next.push(...nodes(children));
    }
    level = next;
  }
  return selected;
}
