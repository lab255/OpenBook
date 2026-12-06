/** Minimal Yjs surface, shared by editor and server without a Yjs dependency. */
interface BlockArray { toArray(): unknown[]; push(items: unknown[]): void }
interface BlockNode {
  get(key: string): unknown;
  set(key: string, value: unknown): unknown;
  readonly parent: unknown;
  readonly _item: {readonly id: {readonly client: number; readonly clock: number}; readonly deleted?: boolean} | null;
}
interface BlockDocument { readonly share: ReadonlyMap<string, unknown>; getArray(name: string): BlockArray; transact(fn: () => void, origin?: unknown): void }
interface BlockTypes {
  isArray(value: unknown): value is BlockArray;
  isMap(value: unknown): value is BlockNode;
}
/** Only concurrent deterministic cell creation uses this marker. Moves set false for deterministic cells. */
export const BLOCK_CONSTITUENT = '_c';
export function blockInsertionIdentity(node: BlockNode): string {
  const id = node._item!.id;
  return `${id.client.toString(36)}.${id.clock.toString(36)}`;
}

/** Append-only, compact alias batches. One Yjs item amortizes the metadata cost
 * across a clone subtree; concurrent fallback batches cannot overwrite each other. */
function persistedAliases(doc: BlockDocument): Map<string, string> {
  const result = new Map<string, string>();
  if (!doc.share.has('_blockIds')) return result;
  for (const batch of doc.getArray('_blockIds').toArray()) {
    if (typeof batch !== 'string') continue;
    if (batch.startsWith('!')) {
      try { for (const [key, id] of JSON.parse(batch.slice(1)) as [string, string][]) result.set(key, id); } catch { /* Ignore malformed metadata. */ }
    } else {
      const [client, clocks] = batch.split(':');
      if (!client || !clocks) continue;
      for (const clock of clocks.split(',')) result.set(`${client}.${clock}`, `~${client}.${clock}`);
    }
  }
  return result;
}

/** Identity-only projection. Every move copy keeps its complete physical subtree.
 * For a fresh collision, the smallest immutable Yjs insertion ID keeps the original ID.
 * Read aliases are immediate; a designated editor later appends a compact alias
 * batch outside user transactions. Aliases travel with later clones in `_a`; a
 * sole survivor reclaims the original ID and also answers to its retired alias.
 * Original-ID references take priority. Offline unseen repairs remain
 * a known stability limit. The structural exception is deterministic concurrent
 * cell creation in the same physical row (including unmarked legacy cells). */
export function liveBlockIdentities(doc: BlockDocument, types: BlockTypes) {
  const persisted = persistedAliases(doc);
  const assignedAlias = (b: BlockNode): string | undefined => typeof b.get('_a') === 'string' ? b.get('_a') as string : (persisted.size ? persisted.get(blockInsertionIdentity(b)) : undefined);
  const effectiveId = (b: BlockNode) => String(b.get('id'));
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
  let hasAliases = persisted.size > 0;
  for (let i = 0; i < all.length; i++) {
    const b = all[i], id = effectiveId(b);
    hasAliases ||= typeof b.get('_a') === 'string';
    const previous = unique.get(id);
    if (previous) { const group = groups.get(id) ?? [previous]; group.push(b); groups.set(id, group); }
    else unique.set(id, b);
    if (!hasLayout) { const type = b.get('type'); hasLayout = type === 'column' || type === 'columns'; }
    const children = b.get('children'); if (types.isArray(children)) all.push(...nodes(children));
  }
  const lookup = (byId: Map<string, BlockNode>, id: string): BlockNode | undefined => {
    const direct = byId.get(id);
    if (direct) return direct;
    // A retired insertion alias can still resolve even if its stabilization
    // batch never arrived. Literal document IDs always take precedence.
    const match = /^~([a-z0-9]+)\.([a-z0-9]+)~*$/.exec(id);
    if (!match) return undefined;
    const client = parseInt(match[1], 36), clock = parseInt(match[2], 36);
    return all.find(b => b._item?.id.client === client && b._item.id.clock === clock);
  };
  if (!groups.size) {
    const byId = hasAliases ? new Map(unique) : unique;
    if (hasAliases) for (const b of all) { const alias = assignedAlias(b); if (alias && !byId.has(alias)) byId.set(alias, b); }
    return {hasLayout, node: (id: string) => lookup(byId, id), id: effectiveId, alias: assignedAlias,
      has: () => true, blocks: nodes, copies: (b: BlockNode) => [b], parent: (b: BlockNode) => b.parent as BlockArray,
      changed: false, writer: undefined as number | undefined, renames: 0, repair: () => 0};
  }
  let writer: number | undefined;
  const ids = new Map<BlockNode, string>(all.map(b => [b, effectiveId(b)]));
  const exceptions = new Map<BlockNode, BlockNode[]>();
  const excluded = new Set<BlockNode>();
  const used = new Set(unique.keys());
  const compare = (a: BlockNode, b: BlockNode) => a._item!.id.client - b._item!.id.client || a._item!.id.clock - b._item!.id.clock;
  for (const [id, group] of groups) {
    group.sort((a, b) => Number(!!assignedAlias(a)) - Number(!!assignedAlias(b)) || compare(a, b));
    const keeper = group[0];
    // Deleting the original holder does not steal another live copy's alias.
    // Only a sole survivor reclaims the original address (the unique fast path).
    let keeperId = group.every(b => !!assignedAlias(b)) ? assignedAlias(keeper)! : id;
    if (keeperId !== id) { while (used.has(keeperId)) keeperId += '~'; used.add(keeperId); }
    ids.set(keeper, keeperId);
    const creationCell = (node: BlockNode) => node.get('type') === 'cell' && node.get(BLOCK_CONSTITUENT) !== false && (node.get(BLOCK_CONSTITUENT) === true || /.+:(?:split|row|col):.+:.+/.test(String(node.get('id'))));
    const creation = creationCell(keeper);
    const column = (node: BlockNode) => { const props = node.get('props'); return types.isMap(props) ? props.get('col') : undefined; };
    const family = [keeper];
    for (const b of group.slice(1)) {
      if (creation && creationCell(b) && b.parent === keeper.parent && column(b) === column(keeper)) {
        ids.set(b, id); excluded.add(b); family.push(b); continue;
      }
      writer = Math.min(writer ?? Infinity, keeper._item!.id.client);
      let alias = assignedAlias(b) ?? `~${blockInsertionIdentity(b)}`;
      while (used.has(alias)) alias += '~';
      ids.set(b, alias); used.add(alias);
    }
    for (const b of family) exceptions.set(b, family);
  }
  const byId = new Map(all.filter(b => !excluded.has(b)).map(b => [ids.get(b)!, b]));
  for (const b of all) { const alias = assignedAlias(b); if (alias && !byId.has(alias)) byId.set(alias, b); }
  const renames = all.filter(b => ids.get(b) !== effectiveId(b) && ids.get(b) !== assignedAlias(b)).map(b => ({b, before: b.get('id')}));
  return {
    hasLayout,
    node: (id: string) => lookup(byId, id),
    id: (b: BlockNode) => ids.get(b) ?? String(b.get('id')),
    alias: (b: BlockNode) => assignedAlias(b) ?? (ids.get(b) !== String(b.get('id')) ? ids.get(b) : undefined),
    has: (b: BlockNode) => !excluded.has(b),
    blocks: (a: BlockArray) => nodes(a).filter(b => !excluded.has(b)),
    copies: (b: BlockNode) => exceptions.get(b) ?? [b],
    parent: (b: BlockNode) => b.parent as BlockArray,
    changed: all.some(b => ids.get(b) !== b.get('id')) || excluded.size > 0,
    writer, renames: renames.length,
    repair: () => {
      const existing = persistedAliases(doc);
      const pending = renames.filter(({b, before}) => !b._item?.deleted && !b.get('_a') && b.get('id') === before && existing.get(blockInsertionIdentity(b)) !== ids.get(b));
      if (!pending.length) return 0;
      const clients = new Map<string, string[]>();
      const special: [string, string][] = [];
      for (const {b} of pending) {
        const key = blockInsertionIdentity(b), id = ids.get(b)!;
        if (id !== `~${key}`) { special.push([key, id]); continue; }
        const [client, clock] = key.split('.');
        const clocks = clients.get(client) ?? []; clocks.push(clock); clients.set(client, clocks);
      }
      const batches = [...clients].map(([client, clocks]) => `${client}:${clocks.join(',')}`);
      if (special.length) batches.push(`!${JSON.stringify(special)}`);
      doc.transact(() => doc.getArray('_blockIds').push(batches), 'block-identity');
      return pending.length;
    },
  };
}
