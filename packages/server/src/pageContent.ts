import * as Y from 'yjs';
import {canonicalJson, liveBlockIdentities, PageRevisionConflictError, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {docToBlocksJSON, encodeServerBlockDoc, type ServerBlockJSON} from './collabPersist';

const canonical = (value: unknown) => value === undefined ? undefined : canonicalJson(JSON.parse(JSON.stringify(value)));
const equal = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
const binary = (data: PageSnapshot): string | undefined => (data.blockdoc as {update?: string} | undefined)?.update;
function decode(value: string): Y.Doc {
  const doc = new Y.Doc();
  try {
    const bytes = Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
    Y.applyUpdate(doc, bytes);
    return doc;
  } catch (error) { doc.destroy(); throw error; }
}

/** Canvas's JSON seed has one nested-map/array representation. Same construction
 * as the editor's constructCanvasProps, including unknown-field preservation. */
function canvasProps(input: Record<string, unknown>): Y.Map<unknown> {
  const props = new Y.Map<unknown>(Object.entries(input).filter(([key]) => key !== 'shapes'));
  if (!input.shapes || typeof input.shapes !== 'object' || Array.isArray(input.shapes)) {
    props.set('shapes', input.shapes); return props;
  }
  const shapes = new Y.Map<unknown>();
  for (const [id, value] of Object.entries(input.shapes)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) { shapes.set(id, value); continue; }
    const source = value as Record<string, unknown>, shape = new Y.Map<unknown>();
    for (const [key, field] of Object.entries(source)) {
      if (key === 'pointArity' && field === (source.pressureMode === 'variable' ? 3 : 2)) continue;
      if (key === 'points' && Array.isArray(field)) {
        const points = new Y.Array(); points.push(field); shape.set(key, points);
      } else shape.set(key, field);
    }
    shapes.set(id, shape);
  }
  props.set('shapes', shapes); return props;
}

function seedBlock(json: ServerBlockJSON): Y.Map<unknown> {
  const node = new Y.Map<unknown>();
  node.set('id', json.id); node.set('type', json.type);
  if (json.text) {
    const text = new Y.Text();
    let offset = 0;
    for (const run of json.text) { text.insert(offset, run.t, run.a ?? {}); offset += run.t.length; }
    node.set('text', text);
  }
  if (json.props) node.set('props', json.type === 'canvas' ? canvasProps(json.props) : new Y.Map(Object.entries(json.props)));
  if (json.children) { const children = new Y.Array(); children.push(json.children.map(seedBlock)); node.set('children', children); }
  return node;
}

/** Patch existing blocks in place; a JSON replacement has no concurrent intent
 * within a changed table/canvas, so reseed only that subtree. */
function patchBlocks(array: Y.Array<Y.Map<unknown>>, desired: ServerBlockJSON[], projected: ServerBlockJSON[], live: ReturnType<typeof liveBlockIdentities>): void {
  const visible = new Set(live.blocks(array));
  for (let i = array.length - 1; i >= 0; i--) if (!visible.has(array.get(i))) array.delete(i, 1);
  const id = (node: Y.Map<unknown>) => live.id(node) ?? node.get('id');
  const before = new Map(projected.map(block => [block.id, block]));
  for (let i = 0; i < desired.length; i++) {
    const json = desired[i];
    let node = array.get(i);
    if (!node || id(node) !== json.id) {
      const found = array.toArray().findIndex((value, index) => index >= i && id(value) === json.id);
      if (found >= 0) array.delete(found, 1);
      node = seedBlock(json); array.insert(i, [node]); continue;
    }
    const old = before.get(json.id);
    if (equal(old, json)) continue;
    if (json.type === 'table' || json.type === 'canvas' || node.get('type') !== json.type) {
      array.delete(i, 1); array.insert(i, [seedBlock(json)]); continue;
    }
    if (!equal(old?.text, json.text)) {
      const text = node.get('text');
      if (json.text && text instanceof Y.Text) {
        text.delete(0, text.length);
        for (const run of json.text) text.insert(text.length, run.t, run.a ?? {});
      } else if (json.text) {
        const added = new Y.Text(); let offset = 0;
        for (const run of json.text) { added.insert(offset, run.t, run.a ?? {}); offset += run.t.length; }
        node.set('text', added);
      }
      else node.delete('text');
    }
    if (!equal(old?.props, json.props)) {
      let props = node.get('props');
      if (!(props instanceof Y.Map)) { props = new Y.Map(); node.set('props', props); }
      const map = props as Y.Map<unknown>;
      for (const key of map.keys()) if (!(key in (json.props ?? {}))) map.delete(key);
      for (const [key, value] of Object.entries(json.props ?? {})) if (!equal(map.get(key), value)) map.set(key, value);
    }
    if (json.children) {
      let children = node.get('children');
      if (!(children instanceof Y.Array)) { children = new Y.Array(); node.set('children', children); }
      patchBlocks(children as Y.Array<Y.Map<unknown>>, json.children, old?.children ?? [], live);
    } else node.delete('children');
  }
  if (array.length > desired.length) array.delete(desired.length, array.length - desired.length);
}

export function mergePageContent(prior: StoredPage, incoming: PageSnapshot, replace = false): PageSnapshot {
  const previous = binary(prior.data), submitted = binary(incoming);
  const json = (incoming.blockdoc as {blocks?: ServerBlockJSON[]} | undefined)?.blocks;
  if (!previous && !submitted && !(replace && json)) return incoming;
  let doc: Y.Doc | undefined, next: Y.Doc | undefined;
  try {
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
          const live = liveBlockIdentities(doc, {isMap: (value): value is Y.Map<unknown> => value instanceof Y.Map, isArray: (value): value is Y.Array<unknown> => value instanceof Y.Array});
          doc.transact(() => patchBlocks(doc!.getArray('blocks'), json, projected, live));
        }
      } else return incoming;
    }
    return {...incoming, editor: 'blocks', blockdoc: encodeServerBlockDoc(doc!)};
  } catch (error) {
    if (error instanceof PageRevisionConflictError) throw error;
    throw new PageRevisionConflictError(prior, 'invalid-binary');
  } finally { doc?.destroy(); next?.destroy(); }
}
