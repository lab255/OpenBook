/**
 * What a suggestion may change: only the page it is filed under, or the database that page
 * hosts. The library and the app both go by {@link suggestionFit}.
 */
import type {AgentProposal} from './ai.js';

/** What accepting a kind of suggestion changes. */
export type SuggestionScope =
  /** The page itself: its text, its look, its details, or its place in the library. */
  | 'page'
  /** The database this page hosts. */
  | 'database'
  /** A row of the database this page hosts. */
  | 'row'
  /** A new database, in a page inside this one. */
  | 'new-database';

/** Every kind has to be here: one without an entry doesn't compile, and is refused. */
export const SUGGESTION_SCOPE: Readonly<Record<AgentProposal['kind'], SuggestionScope>> = {
  set_kit_value: 'page',
  update_block: 'page',
  append_blocks: 'page',
  insert_blocks: 'page',
  move_block: 'page',
  delete_block: 'page',
  set_block_props: 'page',
  table_insert_row: 'page',
  table_delete_row: 'page',
  table_duplicate_row: 'page',
  table_insert_column: 'page',
  table_delete_column: 'page',
  table_move_row: 'page',
  table_move_column: 'page',
  table_set_cell: 'page',
  table_set_row_color: 'page',
  table_set_column_color: 'page',
  table_set_column_width: 'page',
  set_page_theme: 'page',
  set_page_appearance: 'page',
  set_page_properties: 'page',
  // Where it goes is another page by nature. The card names it.
  move_page: 'page',
  show_row: 'page',
  update_database: 'database',
  create_property: 'database',
  update_property: 'database',
  set_db_cell: 'row',
  update_row: 'row',
  delete_row: 'row',
  create_database: 'new-database',
};

/** One that doesn't say what kind it is changes a block's text. */
export function suggestionKind(payload: Record<string, unknown> | null | undefined): AgentProposal['kind'] | null {
  const kind = payload?.applyKind ?? 'update_block';
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(SUGGESTION_SCOPE, kind) ? kind as AgentProposal['kind'] : null;
}

/** One id has several spellings: capitals, no dashes, braces. This is the usual one, or
 *  null for what can't be an id. */
export function canonicalId(id: string): string | null {
  const hex = id.trim().replace(/^\{(.*)\}$/, '$1').replace(/-/g, '').toLowerCase();
  return /^[0-9a-f]{32}$/.test(hex) ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null;
}

export const sameId = (a: string, b: string): boolean => (canonicalId(a) ?? a) === (canonicalId(b) ?? b);

/** The row of a database that a suggestion is about: whoever can't read it doesn't see the
 *  suggestion either. `unknown` if it can't be told. */
export function suggestedRow(payload: Record<string, unknown> | null | undefined): {id: string} | 'unknown' | null {
  const kind = suggestionKind(payload);
  if (kind && SUGGESTION_SCOPE[kind] !== 'row') return null;
  const id = kind && typeof payload?.rowId === 'string' ? canonicalId(payload.rowId) : null;
  return id ? {id} : 'unknown';
}

/** Where things are now. Null for what isn't there. */
export interface SuggestionPlaces {
  /** The page that hosts a database. */
  databasePage: (databaseId: string) => Promise<string | null | undefined>;
  /** The database a row is in. */
  rowDatabase: (rowId: string) => Promise<string | null | undefined>;
}

/** `malformed`: it can't be read. `elsewhere`: it names something that isn't on this page,
 *  or isn't there at all: which of the two is not for whoever filed it to learn. */
export type SuggestionFit = 'fits' | 'malformed' | 'elsewhere';

const IDS = ['pageId', 'databaseId', 'rowId', 'parentId', 'propertyId', 'blockId', 'afterId', 'tableId', 'cellId', 'colId'];

/** Whether what a suggestion would change belongs to the page it is filed under. */
export async function suggestionFit(pageId: string, payload: Record<string, unknown>, places: SuggestionPlaces): Promise<SuggestionFit> {
  const kind = suggestionKind(payload);
  if (!kind) return 'malformed';
  const scope = SUGGESTION_SCOPE[kind];
  const isId = (value: unknown): boolean => value == null || typeof value === 'string';
  if (!IDS.every((key) => isId(payload[key]))) return 'malformed';
  if (kind === 'move_page') {
    const move = payload.move as {parentId?: unknown; afterId?: unknown} | null | undefined;
    if (!move || typeof move !== 'object' || move.parentId === undefined || !isId(move.parentId) || !isId(move.afterId)) return 'malformed';
  }
  const {databaseId, rowId, parentId} = payload as Record<string, string | null | undefined>;
  const page = payload.pageId as string | null | undefined;
  if ((scope === 'database' || scope === 'row') && !databaseId) return 'malformed';
  if (scope === 'row' && !rowId) return 'malformed';
  if (scope === 'new-database' && !page && !parentId) return 'malformed';

  if (page != null && !sameId(page, pageId)) return 'elsewhere';
  // For a block, the parent is another block. For a database, it is the page.
  if (scope === 'new-database' && parentId != null && !sameId(parentId, pageId)) return 'elsewhere';
  if (databaseId != null) {
    const host = await places.databasePage(databaseId);
    if (!host || !sameId(host, pageId)) return 'elsewhere';
  }
  // A row of a table on the page is a block, and only looked for on that page.
  if (scope === 'row') {
    const database = await places.rowDatabase(rowId!);
    if (!database || !sameId(database, databaseId!)) return 'elsewhere';
  }
  return 'fits';
}
