import {liveBlockIdentities} from './blockIdentityRepair.js';
import {snapshotTableGrid} from './tableSnapshot.js';

type Document = Parameters<typeof liveBlockIdentities>[0];
type IdentityTypes = Parameters<typeof liveBlockIdentities>[1];
type Node = Parameters<ReturnType<typeof liveBlockIdentities>['id']>[0];
interface MapNode extends Node {readonly size: number; toJSON(): Record<string, unknown>; entries(): IterableIterator<[string, unknown]>}
interface TextNode {toDelta(): Array<{insert: unknown; attributes?: Record<string, unknown>}>}
export interface BlockProjectionTypes extends IdentityTypes {
  isMap(value: unknown): value is MapNode;
  isText(value: unknown): value is TextNode;
}
export interface ProjectedDocumentBlock {
  id: string;
  type: string;
  text?: Array<{t: string; a?: Record<string, unknown>}>;
  props?: Record<string, unknown>;
  children?: ProjectedDocumentBlock[];
}

/** Headless, read-only projection of the replicated block tree. Yjs constructors
 * are supplied by the caller, keeping the SDK free of a second Yjs instance.
 * Never invokes identity repair or migrates a legacy table in the canonical doc.
 * Malformed facets degrade independently; original bytes remain recoverable. */
export function projectBlockDocument(doc: Document, types: BlockProjectionTypes, options: {
  /** Server upgrade recognition only: the pre-parity physical table format. */
  physicalTableChildren?: boolean;
  identities?: ReturnType<typeof liveBlockIdentities>;
  projectProps?: (type: string, props: MapNode) => Record<string, unknown> | undefined;
} = {}): ProjectedDocumentBlock[] {
  const live = options.identities ?? liveBlockIdentities(doc, types);
  const project = (node: Node): ProjectedDocumentBlock => {
    const type = node.get('type');
    const json: ProjectedDocumentBlock = {
      id: typeof node.get('id') === 'string' ? live.id(node) : '',
      type: typeof type === 'string' ? type : 'unknown',
    };
    const text = node.get('text');
    if (types.isText(text)) json.text = text.toDelta()
      .filter((op): op is {insert: string; attributes?: Record<string, unknown>} => typeof op.insert === 'string')
      .map(op => ({t: op.insert, ...(op.attributes && Object.keys(op.attributes).length ? {a: op.attributes} : {})}));
    const props = node.get('props');
    if (types.isMap(props) && props.size) {
      const custom = options.projectProps?.(json.type, props);
      json.props = custom ?? props.toJSON();
      // Binary canvas shapes deliberately omit this JSON reader discriminant.
      if (!custom && json.type === 'canvas') {
        const shapes = props.get('shapes');
        if (types.isMap(shapes)) {
          const projected = json.props.shapes as Record<string, Record<string, unknown>>;
          for (const [id, shape] of shapes.entries()) if (types.isMap(shape)) {
            projected[id].pointArity = shape.get('pointArity') ?? (shape.get('pressureMode') === 'variable' ? 3 : 2);
          }
        }
      }
    }
    const children = node.get('children');
    if (types.isArray(children)) {
      json.children = live.blocks(children).map(project);
      if (json.type === 'table' && !options.physicalTableChildren) json.children = projectTableChildren(json);
    }
    return json;
  };
  return live.blocks(doc.getArray('blocks')).map(project);
}

/** Canonical rendered rows, column slots and effective spans. Operates only on
 * newly projected JSON; no order-key migration and no writes to the Y.Doc. */
export function projectTableChildren(table: ProjectedDocumentBlock): ProjectedDocumentBlock[] {
  const grid = snapshotTableGrid(table);
  const occupied: string[][] = grid.cells.map(row => Array.from({length: grid.width}, (_, c) => row[c] ? 'cell' : 'gap'));
  const spans = new Map<string, {colspan: number; rowspan: number}>();
  const span = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 2 ? Math.min(Math.floor(value), 512) : 1;
  for (let r = 0; r < grid.rows.length; r++) for (let c = 0; c < grid.width; c++) {
    const cell = grid.cells[r][c];
    if (occupied[r][c] !== 'cell' || cell?.type !== 'cell') continue;
    const declaredC = Math.min(span(cell.props?.colspan), grid.width - c);
    const declaredR = Math.min(span(cell.props?.rowspan), grid.rows.length - r);
    let w = 1;
    while (w < declaredC && occupied[r][c + w] === 'gap') w++;
    let h = 1;
    while (h < declaredR && occupied[r + h].slice(c, c + w).every(slot => slot === 'gap')) h++;
    spans.set(`${r}/${c}`, {colspan: w, rowspan: h});
    for (let rr = r; rr < r + h; rr++) for (let cc = c; cc < c + w; cc++) if (rr !== r || cc !== c) occupied[rr][cc] = 'covered';
  }
  return grid.rows.map((row, r) => {
    if (row.type !== 'row') return row as ProjectedDocumentBlock;
    const children: ProjectedDocumentBlock[] = [];
    let end = grid.width;
    while (end > 0 && occupied[r][end - 1] === 'gap') end--;
    for (let c = 0; c < end; c++) {
      if (occupied[r][c] === 'covered') continue;
      const cell = grid.cells[r][c] as ProjectedDocumentBlock | null;
      if (cell) {
        const props = {...cell.props};
        delete props.colspan; delete props.rowspan;
        const effective = spans.get(`${r}/${c}`);
        if (effective?.colspan && effective.colspan > 1) props.colspan = effective.colspan;
        if (effective?.rowspan && effective.rowspan > 1) props.rowspan = effective.rowspan;
        children.push({...cell, props: Object.keys(props).length ? props : undefined});
      } else children.push({id: `${row.id}-void-${c}`, type: 'cell', text: [], props: grid.colIds[c] ? {col: grid.colIds[c]} : undefined});
    }
    return {...row, children} as ProjectedDocumentBlock;
  });
}
