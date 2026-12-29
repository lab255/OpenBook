import {CONTAINER_BLOCK_TYPES, TEXT_BLOCK_TYPES} from './blockCatalogue.js';
import {canonicalJson} from './plugins.js';
import type {ProjectedDocumentBlock} from './blockDocumentProjection.js';

/** Constructor injection keeps the SDK independent of the host's Yjs instance. */
export interface BlockSeedFactory<Node> {
  map(entries: Array<[string, unknown]>): Node;
  array(items: unknown[]): unknown;
  text(runs: Array<{t: string; a?: Record<string, unknown>}>): unknown;
}
export type SeedBlock = Omit<ProjectedDocumentBlock, 'id' | 'children' | 'text'> & {id?: string; text?: string | ProjectedDocumentBlock['text']; children?: SeedBlock[]; _a?: string; _c?: boolean};

/** Shared JSON construction, including canvas's nested CRDT state. */
export function seedBlockTree<Node>(block: SeedBlock, factory: BlockSeedFactory<Node>): Node {
  const fields: Array<[string, unknown]> = [['id', block.id], ['type', block.type]];
  if (block._a !== undefined) fields.splice(1, 0, ['_a', block._a]);
  if (block._c !== undefined) fields.splice(1, 0, ['_c', block._c]);
  if (TEXT_BLOCK_TYPES.has(block.type as never)) fields.push(['text', factory.text(typeof block.text === 'string' ? [{t:block.text}] : block.text ?? [])]);
  if (block.props && Object.keys(block.props).length) {
    let props = Object.entries(block.props);
    if (block.type === 'canvas') {
      props = props.filter(([key]) => key !== 'shapes');
      const source = block.props.shapes;
      props.push(['shapes', source && typeof source === 'object' && !Array.isArray(source)
        ? factory.map(Object.entries(source).map(([id, value]) => [id, value && typeof value === 'object' && !Array.isArray(value)
          ? factory.map(Object.entries(value).filter(([key, field]) => key !== 'pointArity' || field !== ((value as Record<string, unknown>).pressureMode === 'variable' ? 3 : 2)).map(([key, field]) => [key, key === 'points' && Array.isArray(field) ? factory.array(field) : field]))
          : value])) : source]);
    }
    fields.push(['props', factory.map(props)]);
  }
  if (CONTAINER_BLOCK_TYPES.has(block.type)) fields.push(['children', factory.array((block.children ?? []).map(child => seedBlockTree(child, factory)))]);
  return factory.map(fields);
}

/** Content epochs distinguish replacements, while metadata revisions do not. */
export async function jsonPageSeed(pageId: string, contentEpoch: number | undefined, blocks: SeedBlock[]) {
  blocks = JSON.parse(JSON.stringify(blocks)) as SeedBlock[];
  const supplied = new Set<string>();let repairsIdentity = false;
  const inspect = (list:SeedBlock[]) => {for (const block of list) {
    if (typeof block.id === 'string' && block.id) {if (supplied.has(block.id)) repairsIdentity = true;supplied.add(block.id);}
    else if (block.id != null) repairsIdentity = true;
    if (block.children) inspect(block.children);
  }};
  inspect(blocks);
  // Old deterministic seeders kept duplicate/empty ids. Such corrected seeds
  // must not reuse their struct identities with different payloads.
  const canonical = canonicalJson({pageId, contentEpoch: contentEpoch ?? 1, blocks, ...(repairsIdentity ? {identityFormat:2} : {})});
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
  const hash = [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
  // Preserve the first supplied identity; generated identities must not collide
  // with any supplied id (including one appearing later in the tree).
  const reserved = new Set<string>(), used = new Set<string>();
  const reserve = (list: SeedBlock[]) => { for (const block of list) {if (typeof block.id === 'string' && block.id) reserved.add(block.id);if (block.children) reserve(block.children);} };
  reserve(blocks);
  const normalize = (list: SeedBlock[], path: string): SeedBlock[] => list.map((block, i) => {
    let id = block.id;
    if (typeof id !== 'string' || !id || used.has(id)) {
      id = `${path}-${i}`;let suffix = 0;
      while (used.has(id) || reserved.has(id)) id = `${path}-${i}-${++suffix}`;
    }
    used.add(id);
    return {...block, id, ...(block.children ? {children: normalize(block.children, `${path}-${i}`)} : {})};
  });
  return {hash, clientID: 2 ** 32 + Number.parseInt(hash.slice(0, 13), 16),
    blocks: normalize(JSON.parse(canonicalJson(blocks.length ? blocks : [{type: 'paragraph'}])) as SeedBlock[], `seed-${hash}`)};
}

/** The clone input shared with editor moveBlock: keep #464 lineage aliases. */
export function cloneProjectedBlock(
  json: ProjectedDocumentBlock,
  identity: {node(id: string): {get(key: string): unknown} | undefined; alias(node: {get(key: string): unknown}): string | undefined},
  freshIds = false,
  source?: {get(key: string): unknown},
): SeedBlock {
  const node = source ?? identity.node(json.id);
  return {...json, id: freshIds ? undefined : node ? String(node.get('id')) : json.id,
    _a: freshIds || !node ? undefined : identity.alias(node),
    _c: json.type === 'cell' && /.+:(?:split|row|col):.+:.+/.test(String(node?.get('id') ?? json.id)) ? false : undefined,
    children: json.children?.map(child => cloneProjectedBlock(child, identity, freshIds)),
  };
}

/**
 * How `_jsonSeed.hash` begins in a document that was made from a page in the old format, when
 * others may have made theirs differently. It is the first thing in such a document, so every
 * copy of it carries it: a document without it, or with another one, is not a copy.
 */
export const CONVERSION_MARK = 'converted-';
export const isConversionMark = (mark: unknown): mark is string => typeof mark === 'string' && mark.startsWith(CONVERSION_MARK);
