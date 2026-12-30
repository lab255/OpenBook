import {patchBlockJsonExtras} from './blockJsonExtras';
import * as Y from 'yjs';
import {seedBlockTree, cloneProjectedBlock, isConversionMark} from '@book.dev/sdk';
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
/** Whether projected content is removed, rather than merely appended/inserted.
 * Binary history/audit stamps are not user content. Used only on boundary paths. */
export function destroysPageContent(before:PageSnapshot, after:PageSnapshot):boolean {
  const contains=(old:unknown,next:unknown,key=''):boolean=>{
    if (key==='text') {
      const tokens=(value:unknown):string[]=>{
        const runs=typeof value==='string'?[{t:value}]:Array.isArray(value)?value:[];
        return runs.flatMap(run=>typeof run?.t==='string'?[...run.t].map(c=>canonical([c,run.a??{}])!):[]);
      };
      const a=tokens(old),b=tokens(next);let i=0;for(const t of b)if(t===a[i])i++;return i===a.length;
    }
    if (old===undefined)return true;
    if (Array.isArray(old)) {
      if(!Array.isArray(next))return false;
      let i=0;for(const value of next)if(i<old.length&&contains(old[i],value))i++;return i===old.length;
    }
    if(old&&typeof old==='object')return !!next&&typeof next==='object'&&Object.entries(old).every(([k,v])=>contains(v,(next as Record<string,unknown>)[k],k));
    return equal(old,next);
  };
  const blocks=(snapshot:PageSnapshot)=>{
    const value=(snapshot.blockdoc as {blocks?:ServerBlockJSON[]}|undefined)?.blocks;
    return Array.isArray(value)?value:undefined;
  };
  const old=blocks(before),next=blocks(after);
  // A legacy replacement drops the structured block identities entirely;
  // its EditorJS text cannot establish containment of those blocks.
  if(old?.length && !next)return true;
  if(old&&next){
    const flat=(blocks:ServerBlockJSON[]):ServerBlockJSON[]=>blocks.flatMap(b=>[b,...flat(b.children??[])]);
    const oldBlocks=flat(old),newBlocks=flat(next);
    const counts=(blocks:ServerBlockJSON[])=>{const map=new Map<string,number>();for(const b of blocks)map.set(b.id,(map.get(b.id)??0)+1);return map;};
    const was=counts(oldBlocks),now=counts(newBlocks);
    // A result is destructive when it no longer contains content the preimage
    // held, or newly duplicates a logical id (including retired-lineage merges).
    if([...now].some(([id,n])=>n>1&&n>(was.get(id)??0)))return true;
    if(!contains(old.map(b=>b.id),next.map(b=>b.id)))return true;
    return !oldBlocks.every(b=>newBlocks.some(found=>{
      if(found.id!==b.id)return false;
      const own:Record<string,unknown>={...b},other:Record<string,unknown>={...found};delete own.children;delete other.children;
      delete own._a;delete own._c;delete other._a;delete other._c;
      return contains(own,other)&&contains((b.children??[]).map(c=>c.id),(found.children??[]).map(c=>c.id));
    }));
  }
  return !contains(before.editorjs,after.editorjs)||!contains(before.values,after.values)||!contains(before.names,after.names);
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
  return {clocks, history, structs: decoded.structs, ds: decoded.ds, seed, pending};
}
/**
 * Whether an update brings another conversion of an old page than the stored one. An update
 * may hold only what is new, so a missing mark says nothing. But a block that names no
 * neighbour was the first in an empty document: an edit to the stored page always has one,
 * be it deleted. An app before the mark (4.6.3) sends such a document of its own.
 */
export function bringsOtherConversion(storedUpdate: Uint8Array, update: Uint8Array): boolean {
  const stored = updateEvidence(storedUpdate);
  return isConversionMark(stored.seed) && Y.decodeUpdate(update).structs.some(item =>
    item instanceof Y.Item && (item.parent as unknown) === 'blocks' && item.id.clock >= (stored.clocks.get(item.id.client) ?? 0));
}
type OldBlock = {id?: string; type?: string; data?: {text?: unknown}};
const oldBlocks = (data: PageSnapshot): OldBlock[] => {
  const blocks = (data.editorjs as {blocks?: unknown} | null | undefined)?.blocks;
  return Array.isArray(blocks) ? blocks.filter((block): block is OldBlock => !!block && typeof block === 'object') : [];
};
/**
 * Whether a save takes away text in the old format that the page's document never took over.
 * Up to 4.6.3, accepting a suggestion on a closed old page started from an empty document.
 * The text stayed beside it, out of sight, until the next save wrote the document's own
 * blocks there. A conversion, or a document written as a whole, shows by its author or mark.
 * A save in the old format brings no document, so the one it replaces is looked at.
 * `null` when it can't be told: what is stored may be damaged, or of a shape nobody expects.
 * That must stop neither the save nor the clean-up, so nothing here may throw.
 */
export function losesOlderText(before: PageSnapshot, after: PageSnapshot): boolean | null {
  try {
    const old = oldBlocks(before), update = binary(after) ?? binary(before);
    if (!update || !old.some(block => block.type !== 'paragraph' || String(block.data?.text ?? '').trim())) return false;
    // An ordinary page keeps a copy of its own blocks in that place, under their ids.
    const own = (blocks: ServerBlockJSON[]): boolean => blocks.some(block => ids.has(block.id) || own(block.children ?? []));
    const ids = new Set(old.map(block => block.id));
    if (own((before.blockdoc as {blocks?: ServerBlockJSON[]} | undefined)?.blocks ?? []) || equal(before.editorjs, after.editorjs)) return false;
    const {clocks, seed} = updateEvidence(bytes(update));
    return seed === undefined && !clocks.has(1);
  } catch { return null; }
}
/** Whether a stored state holds text in the old format that its document doesn't show. It counts
 * as such when that can't be told. A document that is only JSON says nothing about its author. */
export function hidesOlderText(data: PageSnapshot): boolean {
  if (!data.blockdoc) return false;
  const state = binary(data) ? data : {...data, blockdoc: {...data.blockdoc, update: 'AAA='}}; // an empty update
  return losesOlderText(state, {...state, editorjs: {blocks: []}}) !== false;
}
/**
 * A stored state as its document shows it, for those who can't edit the page. Beside a document
 * the old format is only a copy of it, and the copy may hold what the document doesn't show:
 * text from before the document, or from before its latest edits. Nothing reads the copy when
 * there is a document. A state without one is shown in the old format, and stays as it is.
 */
export function documentOnly(data: PageSnapshot): PageSnapshot {
  if (!data.blockdoc) return data;
  const ids = new Set<unknown>();
  const collect = (blocks: unknown): void => {
    for (const block of Array.isArray(blocks) ? blocks as Array<Partial<ServerBlockJSON> | null> : []) {
      if (block?.id) ids.add(block.id);
      collect(block?.children);
    }
  };
  collect((data.blockdoc as {blocks?: unknown}).blocks);
  // The document's own results stay: an export shows them without calculating again.
  const own = <Pair>(pairs: Pair[] | undefined, at: 0 | 1): Pair[] =>
    Array.isArray(pairs) ? pairs.filter(pair => Array.isArray(pair) && ids.has(pair[at])) : [];
  return {...data, editor: 'blocks', editorjs: {blocks: []}, values: own(data.values, 0), names: own(data.names, 1)};
}
/**
 * When somebody had the older text put back or said that it isn't needed, in milliseconds, or
 * `null` when nobody did. The app marks that in the document (`olderText.ts`). It is 0 when
 * the mark doesn't say when.
 */
export function olderTextDecided(data: PageSnapshot | string): number | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bytes(binary(typeof data === 'string' ? JSON.parse(data) as PageSnapshot : data) ?? ''));
    const decision = doc.getMap('_olderText');
    const marks = [decision.get('notNeeded'), decision.get('shown')].filter(Boolean);
    return marks.length === 0 ? null
      : Math.max(...marks.map(at => typeof at === 'number' && at > 0 && at <= Date.now() ? at : 0));
  } catch { return null; } finally { doc.destroy(); }
}
/** Compare overlapping immutable struct payloads, not just client clocks.
 * Splits are normalized to the same clock interval. GC/deleted content may
 * erase payloads legitimately; that side must prove the interval deleted. */
function sameHistory(a:ReturnType<typeof updateEvidence>,b:ReturnType<typeof updateEvidence>):number {
  let retained=false;
  const byClient=new Map<number,typeof a.structs>();
  for(const item of a.structs) {const list=byClient.get(item.id.client)??[];list.push(item);byClient.set(item.id.client,list);}
  const cursors=new Map<number,number>();
  const deleted=(state:typeof a,id:number,start:number,end:number)=>
    (state.ds.clients.get(id)??[]).some(range=>range.clock<=start && range.clock+range.len>=end);
  const payload=(item:Y.Item,start:number,end:number)=>{
    let content=item.content.copy();const offset=start-item.id.clock;
    if(offset)content=content.splice(offset);
    if(content.getLength()>end-start)content.splice(end-start);
    const clipped=new Y.Item(Y.createID(item.id.client,start),null,offset?Y.createID(item.id.client,start-1):item.origin,null,item.rightOrigin,item.parent,item.parentSub,content);
    const encoder=new Y.UpdateEncoderV1();clipped.write(encoder,0);return encoder.toUint8Array();
  };
  for(const right of b.structs) {
    if(right instanceof Y.Skip)continue;
    const left=byClient.get(right.id.client)??[];let i=cursors.get(right.id.client)??0;
    while(i<left.length && left[i].id.clock+left[i].length<=right.id.clock)i++;
    cursors.set(right.id.client,i);
    for(;i<left.length && left[i].id.clock<right.id.clock+right.length;i++) {
      const item=left[i];if(item instanceof Y.Skip)continue;
      const start=Math.max(item.id.clock,right.id.clock),end=Math.min(item.id.clock+item.length,right.id.clock+right.length);
      const erasedLeft=item instanceof Y.GC || item instanceof Y.Item && item.content instanceof Y.ContentDeleted;
      const erasedRight=right instanceof Y.GC || right instanceof Y.Item && right.content instanceof Y.ContentDeleted;
      if(erasedLeft || erasedRight) {
        if(erasedLeft&&!deleted(a,item.id.client,start,end) || erasedRight&&!deleted(b,right.id.client,start,end))return 0;
        continue;
      }
      if(!(item instanceof Y.Item) || !(right instanceof Y.Item))return 0;
      const leftOffset=start-item.id.clock,rightOffset=start-right.id.clock,length=end-start;
      const origin=(node:Y.Item,offset:number)=>offset?Y.createID(node.id.client,start-1):node.origin;
      const leftOrigin=origin(item,leftOffset),rightOrigin=origin(right,rightOffset);
      if(!Y.compareIDs(leftOrigin,rightOrigin)||!Y.compareIDs(item.rightOrigin,right.rightOrigin))return 0;
      if(leftOrigin===null && item.rightOrigin===null) {
        const parentEqual=typeof item.parent==='string'?item.parent===right.parent:
          item.parent instanceof Y.ID && right.parent instanceof Y.ID && Y.compareIDs(item.parent,right.parent);
        if(!parentEqual||item.parentSub!==right.parentSub)return 0;
      }
      const xContent=item.content,yContent=right.content;
      if(xContent.getRef()!==yContent.getRef())return 0;
      if(xContent instanceof Y.ContentString && yContent instanceof Y.ContentString) {
        // Yjs splitItem repairs a surrogate split at either struct boundary.
        // Normalize only clipped boundary halves, not arbitrary interior text.
        const clip=(value:string,offset:number)=>value.slice(offset,offset+length)
          .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'\uFFFD');
        if(clip(xContent.str,leftOffset)!==clip(yContent.str,rightOffset))return 0;
      } else if((xContent instanceof Y.ContentAny && yContent instanceof Y.ContentAny)||(xContent instanceof Y.ContentJSON && yContent instanceof Y.ContentJSON)) {
        const x=xContent.getContent(),y=yContent.getContent();
        for(let n=0;n<length;n++)if(!Object.is(x[leftOffset+n],y[rightOffset+n])&&!equal(x[leftOffset+n],y[rightOffset+n]))return 0;
      } else if(xContent instanceof Y.ContentType && yContent instanceof Y.ContentType &&
        xContent.type.constructor===yContent.type.constructor &&
        (xContent.type instanceof Y.Map || xContent.type instanceof Y.Array || xContent.type instanceof Y.Text)) {
        // These type tags carry no additional payload; their items are compared
        // independently. Other extension/XML types use their exact encoding.
      } else {
        const x=payload(item,start,end),y=payload(right,start,end);
        if(x.length!==y.length || x.some((byte,index)=>byte!==y[index]))return 0;
      }
      retained=true;
    }
  }
  return retained?2:1;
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
  doc.transact(() => { patch(doc.getArray('blocks'), desired); patchBlockJsonExtras(doc, desired); });
}

/** Restore/import JSON as an edit when the existing binary can represent it
 * exactly. The caller retains replacement semantics for unsupported/legacy bases. */
export function patchPageContent(prior: StoredPage, target: PageSnapshot): PageSnapshot | null {
  if (!binary(prior.data)) return null;
  const blockdoc = target.blockdoc as {blocks?: ServerBlockJSON[]; update?: string} | undefined;
  if (!Array.isArray(blockdoc?.blocks)) return null;
  try {
    const patched = mergePageContent(prior, {...target, blockdoc: {...blockdoc, update: undefined}});
    return samePageContent(patched, target) ? patched : null;
  } catch (error) {
    if (error instanceof PageRevisionConflictError) return null;
    throw error;
  }
}

export interface MergeEvidence {
  /** Caller requests preimage evidence only for writes without a base revision. */
  unfenced?: boolean;
  introducedClients?: number[];
  /** Unfenced additions with no retained overlap need a recoverable preimage. */
  erasedOnlyAdditions?: boolean;
  /** Protect unfenced deletions only when no retained overlap proves the lineage. */
  erasedOnlyDeletes?: boolean;
}
/** Only used for candidate lineage reintroductions, never ordinary same-client saves. */
export function containsHistoryClient(snapshot: PageSnapshot, clients: readonly number[]): boolean {
  const update=binary(snapshot);if(!update)return false;
  try {const meta=Y.parseUpdateMeta(bytes(update));return clients.some(id=>meta.to.has(id));}
  catch {return false;} // A corrupt legacy version supplies no trustworthy proof.
}
export function mergePageContent(prior: StoredPage, incoming: PageSnapshot, replace = false, evidence?:MergeEvidence): PageSnapshot {
  const previous = binary(prior.data), submitted = binary(incoming);
  const normalizeText = (blocks: ServerBlockJSON[]): ServerBlockJSON[] => blocks.map(block => ({...block,
    ...(typeof block.text === 'string' ? {text:[{t:block.text}]} : {}),
    ...(block.children ? {children:normalizeText(block.children)} : {}),
  }));
  const submittedBlocks = (incoming.blockdoc as {blocks?: ServerBlockJSON[]} | undefined)?.blocks;
  const json = Array.isArray(submittedBlocks) ? (!submitted || replace ? normalizeText(submittedBlocks) : submittedBlocks) : undefined;
  if (!previous && !submitted && !(replace && json)) return incoming;
  let doc: Y.Doc | undefined, next: Y.Doc | undefined;
  try {
    if (!replace && previous && submitted) {
      if (previous === submitted) return {...incoming, editor: 'blocks', blockdoc: prior.data.blockdoc};
      const storedBytes = bytes(previous), sentBytes = bytes(submitted);
      const stored = updateEvidence(storedBytes), sent = updateEvidence(sentBytes);
      if(evidence)evidence.introducedClients=[...sent.history.keys()].filter(id=>!stored.history.has(id));
      const history=sameHistory(stored,sent);
      if (evidence) evidence.erasedOnlyAdditions = history === 1 && sent.structs.some(item =>
        !(item instanceof Y.Skip) && item.id.clock + item.length > (stored.clocks.get(item.id.client) ?? 0));
      if (evidence?.unfenced && history === 1) evidence.erasedOnlyDeletes = [...sent.ds.clients].some(([id, ranges]) =>
        ranges.some(range => !(stored.ds.clients.get(id) ?? []).some(old => old.clock <= range.clock && old.clock + old.len >= range.clock + range.len) && stored.structs.some(item => item.id.client === id
          && item instanceof Y.Item && !(item.content instanceof Y.ContentDeleted)
          && item.id.clock < range.clock + range.len && range.clock < item.id.clock + item.length)));
      // Sharing an edit is not enough: Yjs keeps one aside when it builds on a conversion that
      // the sender never had, and merging would then show the page twice.
      const otherConversion = stored.seed !== sent.seed && (isConversionMark(stored.seed) || isConversionMark(sent.seed));
      if (!history || otherConversion || (stored.seed && sent.seed && stored.seed !== sent.seed)
        || (stored.history.size && ![...sent.history].some(([id, ranges]) =>
          ranges.some(range => (stored.history.get(id) ?? []).some(other => range.start < other.end && other.start < range.end))))) {
        throw new PageRevisionConflictError(prior, 'foreign-history');
      }
      if (covers(stored, sent)) return {...incoming, editor: 'blocks', blockdoc: prior.data.blockdoc};
      doc = new Y.Doc();
      Y.applyUpdate(doc, covers(sent, stored) ? sentBytes : Y.mergeUpdates([storedBytes, sentBytes]));
      // Main could store forward-compatible JSON fields outside its binary.
      // Identical imports remain no-ops; hydrate that legacy metadata on the
      // next actual content save before regenerating JSON from the union.
      if (!doc.share.has('_blockJsonExtras')) {
        const blocks = (prior.data.blockdoc as {blocks?: ServerBlockJSON[]})?.blocks;
        if (Array.isArray(blocks)) patchBlockJsonExtras(doc, blocks);
      }
      return {...incoming, editor: 'blocks', blockdoc: encodeServerBlockDoc(doc)};
    }
    if (replace) {
      // JSON remains authoritative. Reuse a valid, exactly matching submitted
      // binary instead of inventing another history (notably corrupt-base repair).
      // The store's new contentEpoch still fences pre-replacement captures.
      if (!json) return incoming;
      if (submitted) {
        try { next = decode(submitted); } catch { /* valid JSON can still reseed */ }
        if (next && equal(docToBlocksJSON(next), json)) { doc = next; next = undefined; }
      }
      if (!doc) { doc = new Y.Doc(); doc.getArray<Y.Map<unknown>>('blocks').push(json.map(seedBlock)); }
      patchBlockJsonExtras(doc, json);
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
