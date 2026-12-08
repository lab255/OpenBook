import * as Y from 'yjs';
import {seedBlockTree, cloneProjectedBlock} from '@book.dev/sdk';
import {blockSeedFactory} from './pageSeed';
import {canonicalJson, liveBlockIdentities, PageRevisionConflictError, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {docToBlocksJSON, encodeServerBlockDoc, type ServerBlockJSON} from './collabPersist';

const canonical = (value: unknown) => value === undefined ? undefined : canonicalJson(JSON.parse(JSON.stringify(value)));
const equal = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
const binary = (data: PageSnapshot): string | undefined => (data.blockdoc as {update?: string} | undefined)?.update;
/** Audit stamps and binary encoding history do not change projected content. */
export function samePageContent(a:PageSnapshot,b:PageSnapshot):boolean {
  const key=(snapshot:PageSnapshot)=>{
    const content={...snapshot};delete content.mtimes;delete content.authors;
    if(content.blockdoc){const projection={...content.blockdoc as {update?:string}};delete projection.update;content.blockdoc=projection;}
    return canonical(content);
  };
  return key(a)===key(b);
}
function decode(value: string): Y.Doc {
  const doc = new Y.Doc();
  try {
    const bytes = Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
    Y.applyUpdate(doc, bytes);
    return doc;
  } catch (error) { doc.destroy(); throw error; }
}

const seedBlock = (json: ServerBlockJSON): Y.Map<unknown> => seedBlockTree(json, blockSeedFactory);

/** Full-update coverage must include contiguous clocks AND deletion ranges. */
function updateEvidence(update: Uint8Array) {
  const decoded = Y.decodeUpdate(update), clocks = new Map<number, number>();
  const history = new Map<number, Array<{start: number; end: number}>>();
  let seed: unknown; let pending = false;
  for (const item of decoded.structs) {
    const end = clocks.get(item.id.client) ?? 0;
    if (!(item instanceof Y.Skip)) {
      const ranges = history.get(item.id.client) ?? [];
      const last = ranges.at(-1);
      if (last && last.end === item.id.clock) last.end += item.length;
      else ranges.push({start: item.id.clock, end: item.id.clock + item.length});
      history.set(item.id.client, ranges);
    }
    if (item instanceof Y.Skip || item.id.clock > end) pending = true;
    if (!(item instanceof Y.Skip) && item.id.clock <= end) clocks.set(item.id.client, Math.max(end, item.id.clock + item.length));
    if (item instanceof Y.Item && (item.parent as unknown) === '_jsonSeed' && item.parentSub === 'hash') seed = item.content.getContent()[0];
  }
  return {clocks, history, ds: decoded.ds, seed, pending};
}
function covers(a: ReturnType<typeof updateEvidence>, b: ReturnType<typeof updateEvidence>): boolean {
  if (b.pending) return false; // Missing frames are still state we must retain.
  for (const [id, clock] of b.clocks) if ((a.clocks.get(id) ?? 0) < clock) return false;
  for (const [id, wanted] of b.ds.clients) {
    const available = a.ds.clients.get(id) ?? []; let i = 0;
    for (const range of wanted) {
      while (i < available.length && available[i].clock + available[i].len <= range.clock) i++;
      if (!available[i] || available[i].clock > range.clock || available[i].clock + available[i].len < range.clock + range.len) return false;
    }
  }
  return true;
}
const bytes = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));

/** Patch existing blocks in place; a JSON replacement has no concurrent intent
 * within a changed table/canvas, so reseed only that subtree. */
/** Longest common subsequence: only genuinely moved nodes are cloned/deleted. */
function retainedIds(current: string[], desired: string[]): Set<string> {
  // IDs are unique; LCS is the LIS of current positions in desired order.
  const positions = new Map(current.map((id, i) => [id, i]));
  const sequence = desired.filter(id => positions.has(id));
  const tails: number[] = [], previous = new Int32Array(sequence.length).fill(-1);
  for (let i = 0; i < sequence.length; i++) {
    const value = positions.get(sequence[i])!; let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (positions.get(sequence[tails[mid]])! < value) lo = mid + 1; else hi = mid; }
    if (lo) previous[i] = tails[lo - 1]; tails[lo] = i;
  }
  const kept = new Set<string>(); let index = tails.at(-1) ?? -1;
  while (index >= 0) { kept.add(sequence[index]); index = previous[index]; }
  return kept;
}
function patchBlocks(doc: Y.Doc, desired: ServerBlockJSON[], projected: ServerBlockJSON[]): void {
  const live = liveBlockIdentities(doc, {isMap: (value): value is Y.Map<unknown> => value instanceof Y.Map, isArray: (value): value is Y.Array<unknown> => value instanceof Y.Array});
  const before = new Map<string, ServerBlockJSON>();
  const copies = new Map<string, ReturnType<typeof cloneProjectedBlock>>();
  const collect = (blocks: ServerBlockJSON[]) => { for (const block of blocks) {
    before.set(block.id, block);
    copies.set(block.id, cloneProjectedBlock(block, {node: id => live.node(id), alias: node => live.alias(node as Y.Map<unknown>)}));
    if (block.children) collect(block.children);
  } };
  collect(projected);
  const id = (node: Y.Map<unknown>) => live.id(node) ?? String(node.get('id'));
  const patch = (array: Y.Array<Y.Map<unknown>>, wanted: ServerBlockJSON[]) => {
    const kept = retainedIds(array.toArray().map(id), wanted.map(block => block.id));
    for (let i = array.length - 1; i >= 0; i--) if (!kept.has(id(array.get(i)))) array.delete(i, 1);
    for (let i = 0; i < wanted.length; i++) {
      const json = wanted[i], old = before.get(json.id);
      if (!kept.has(json.id)) array.insert(i, [copies.has(json.id) ? seedBlockTree(copies.get(json.id)!, blockSeedFactory) : seedBlock(json)]);
      const node = array.get(i);
      if (equal(old, json)) continue;
      if (!old) continue; // new subtree already seeded from submitted JSON
      if (json.type === 'table' || json.type === 'canvas' || node.get('type') !== json.type) {
        array.delete(i, 1); array.insert(i, [seedBlock(json)]); continue;
      }
      if (!equal(old.text, json.text)) {
        const text = node.get('text');
        if (json.text && text instanceof Y.Text) {
          // Preserve the common prefix/suffix, including formatting. Only the
          // changed run interval is replaced; untouched text retains its IDs.
          const chars = (runs: NonNullable<ServerBlockJSON['text']>) => runs.flatMap(run => run.t.split('').map(t => ({t, a: run.a ?? {}})));
          const a = chars(old.text ?? []), b = chars(json.text); let start = 0, end = 0;
          while (start < a.length && start < b.length && equal(a[start], b[start])) start++;
          while (end < a.length - start && end < b.length - start && equal(a[a.length - 1 - end], b[b.length - 1 - end])) end++;
          const splitPair = (chars: typeof a, at: number) => at > 0 && at < chars.length
            && /[\uD800-\uDBFF]/.test(chars[at - 1].t) && /[\uDC00-\uDFFF]/.test(chars[at].t);
          if (splitPair(a, start) || splitPair(b, start)) start--;
          if (splitPair(a, a.length - end) || splitPair(b, b.length - end)) end--;
          if (a.length - start - end) text.delete(start, a.length - start - end);
          for (let at = start; at < b.length - end;) {
            let next = at + 1;
            while (next < b.length - end && equal(b[at].a, b[next].a)) next++;
            text.insert(at, b.slice(at, next).map(char => char.t).join(''), b[at].a); at = next;
          }
        } else if (json.text) node.set('text', blockSeedFactory.text(json.text));
        else node.delete('text');
      }
      if (!equal(old.props, json.props)) {
        let props = node.get('props');
        if (!(props instanceof Y.Map)) { props = new Y.Map(); node.set('props', props); }
        const map = props as Y.Map<unknown>;
        for (const key of map.keys()) if (!(key in (json.props ?? {}))) map.delete(key);
        for (const [key, value] of Object.entries(json.props ?? {})) if (!equal(map.get(key), value)) map.set(key, value);
      }
      if (json.children) {
        let children = node.get('children');
        if (!(children instanceof Y.Array)) { children = new Y.Array(); node.set('children', children); }
        patch(children as Y.Array<Y.Map<unknown>>, json.children);
      } else node.delete('children');
    }
  };
  doc.transact(() => patch(doc.getArray('blocks'), desired));
}

export function mergePageContent(prior: StoredPage, incoming: PageSnapshot, replace = false): PageSnapshot {
  const previous = binary(prior.data), submitted = binary(incoming);
  const normalizeText = (blocks: ServerBlockJSON[]): ServerBlockJSON[] => blocks.map(block => ({...block,
    ...(typeof block.text === 'string' ? {text:[{t:block.text}]} : {}),
    ...(block.children ? {children:normalizeText(block.children)} : {}),
  }));
  const submittedBlocks = (incoming.blockdoc as {blocks?: ServerBlockJSON[]} | undefined)?.blocks;
  const json = submittedBlocks && (!submitted || replace ? normalizeText(submittedBlocks) : submittedBlocks);
  if (!previous && !submitted && !(replace && json)) return incoming;
  let doc: Y.Doc | undefined, next: Y.Doc | undefined;
  try {
    if (!replace && previous && submitted) {
      if (previous === submitted) return {...incoming, editor: 'blocks', blockdoc: prior.data.blockdoc};
      const storedBytes = bytes(previous), sentBytes = bytes(submitted);
      const stored = updateEvidence(storedBytes), sent = updateEvidence(sentBytes);
      if ((stored.seed && sent.seed && stored.seed !== sent.seed)
        || (stored.history.size && ![...sent.history].some(([id, ranges]) =>
          ranges.some(range => (stored.history.get(id) ?? []).some(other => range.start < other.end && other.start < range.end))))) {
        throw new PageRevisionConflictError(prior, 'foreign-history');
      }
      if (covers(stored, sent)) return {...incoming, editor: 'blocks', blockdoc: prior.data.blockdoc};
      doc = new Y.Doc();
      Y.applyUpdate(doc, covers(sent, stored) ? sentBytes : Y.mergeUpdates([storedBytes, sentBytes]));
      return {...incoming, editor: 'blocks', blockdoc: encodeServerBlockDoc(doc)};
    }
    if (replace) {
      // New history makes delayed pre-restore updates incompatible, even when
      // the selected version originally shared the old document's history.
      doc = new Y.Doc();
      if (json) doc.getArray<Y.Map<unknown>>('blocks').push(json.map(seedBlock));
      else return incoming;
    } else {
      if (previous) doc = decode(previous);
      if (submitted) {
        next = decode(submitted);
        if (doc) {
          const oldSeed = doc.getMap('_jsonSeed').get('hash'), newSeed = next.getMap('_jsonSeed').get('hash');
          if (oldSeed && newSeed && oldSeed !== newSeed) throw new PageRevisionConflictError(prior, 'foreign-history');
          const stored = Y.decodeStateVector(Y.encodeStateVector(doc));
          const sent = Y.decodeStateVector(Y.encodeStateVector(next));
          if (stored.size && ![...sent].some(([id, clock]) => clock > 0 && (stored.get(id) ?? 0) > 0)) {
            throw new PageRevisionConflictError(prior, 'foreign-history');
          }
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(next));
        } else { doc = next; next = undefined; }
      } else if (doc && json) {
        const projected = docToBlocksJSON(doc);
        if (!equal(projected, json)) {
          patchBlocks(doc, json, projected);
        }
      } else return incoming;
    }
    return {...incoming, editor: 'blocks', blockdoc: encodeServerBlockDoc(doc!)};
  } catch (error) {
    if (error instanceof PageRevisionConflictError) throw error;
    throw new PageRevisionConflictError(prior, 'invalid-binary');
  } finally { doc?.destroy(); next?.destroy(); }
}
