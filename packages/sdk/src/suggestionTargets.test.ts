import {describe, expect, it} from 'vitest';
import type {AgentProposal} from './ai.js';
import {SUGGESTION_SCOPE, sameId, suggestionFit, suggestionKind} from './suggestionTargets.js';

const PAGE = '11111111-aaaa-4aaa-8aaa-111111111111';
const OTHER = '22222222-bbbb-4bbb-8bbb-222222222222';
const DB = '33333333-cccc-4ccc-8ccc-333333333333';
const OTHER_DB = '44444444-dddd-4ddd-8ddd-444444444444';
const ROW = '55555555-eeee-4eee-8eee-555555555555';
const OTHER_ROW = '66666666-ffff-4fff-8fff-666666666666';
const places = {
  databasePage: async (id: string) => (sameId(id, DB) ? PAGE : sameId(id, OTHER_DB) ? OTHER : null),
  rowDatabase: async (id: string) => (sameId(id, ROW) ? DB : sameId(id, OTHER_ROW) ? OTHER_DB : null),
};
const fit = (applyKind: unknown, payload: Record<string, unknown>) => suggestionFit(PAGE, {...payload, applyKind}, places);

const onPage = {fits: [{pageId: PAGE}, {pageId: PAGE.toUpperCase().replace(/-/g, '')}, {}], refused: [{pageId: OTHER}]};
const onRow = {
  fits: [{databaseId: DB, rowId: ROW}, {databaseId: `{${DB}}`, rowId: ROW.toUpperCase()}],
  refused: [{databaseId: OTHER_DB, rowId: OTHER_ROW}, {databaseId: DB, rowId: OTHER_ROW}, {databaseId: DB, rowId: PAGE},
    {databaseId: DB, rowId: ROW, pageId: OTHER}],
};
const onDatabase = {fits: [{databaseId: DB}], refused: [{databaseId: OTHER_DB}, {databaseId: OTHER}, {databaseId: DB, pageId: OTHER}]};
/** What fits and what doesn't, for every kind there is: a new one needs its own line. */
const CASES: Record<AgentProposal['kind'], {fits: Array<Record<string, unknown>>; refused: Array<Record<string, unknown>>}> = {
  set_kit_value: onPage,
  update_block: onPage,
  append_blocks: onPage,
  insert_blocks: {...onPage, fits: [...onPage.fits, {pageId: PAGE, parentId: 'a-block'}]},
  move_block: {...onPage, fits: [...onPage.fits, {pageId: PAGE, parentId: 'a-block', afterId: 'another'}]},
  delete_block: onPage,
  set_block_props: onPage,
  table_insert_row: onPage,
  table_delete_row: {...onPage, fits: [...onPage.fits, {pageId: PAGE, rowId: 'a-row-of-the-table'}]},
  table_duplicate_row: onPage,
  table_insert_column: onPage,
  table_delete_column: onPage,
  table_move_row: onPage,
  table_move_column: onPage,
  table_set_cell: onPage,
  table_set_row_color: onPage,
  table_set_column_color: onPage,
  table_set_column_width: onPage,
  set_page_theme: onPage,
  set_page_appearance: onPage,
  set_page_properties: onPage,
  move_page: {fits: [{pageId: PAGE, move: {parentId: OTHER}}, {move: {parentId: null}}], refused: [{pageId: OTHER, move: {parentId: null}}]},
  show_row: onPage,
  update_database: onDatabase,
  create_property: onDatabase,
  update_property: onDatabase,
  set_db_cell: onRow,
  update_row: onRow,
  delete_row: onRow,
  create_database: {
    fits: [{parentId: PAGE}, {pageId: PAGE}],
    refused: [{parentId: OTHER}, {pageId: OTHER}, {pageId: PAGE, parentId: OTHER}, {pageId: OTHER, parentId: PAGE}],
  },
};

describe('what a suggestion may change', () => {
  it('has a case for every kind', () => {
    expect(Object.keys(CASES).sort()).toEqual(Object.keys(SUGGESTION_SCOPE).sort());
  });

  it.each(Object.entries(CASES))('%s stays on its page', async (kind, {fits, refused}) => {
    for (const payload of fits) expect(await fit(kind, payload), JSON.stringify(payload)).toBe('fits');
    expect(refused.length).toBeGreaterThan(0);
    for (const payload of refused) expect(await fit(kind, payload), JSON.stringify(payload)).toBe('elsewhere');
  });

  it('reads a kind that is left out as a change of text, and refuses one it does not know', async () => {
    expect(suggestionKind({})).toBe('update_block');
    expect(await suggestionFit(PAGE, {pageId: OTHER}, places)).toBe('elsewhere');
    for (const kind of ['unheard_of', 'constructor', '', 7, {}]) expect(await fit(kind, {}), String(kind)).toBe('malformed');
  });

  it('refuses a place that is not an id, or is missing where there has to be one', async () => {
    for (const odd of [7, {}, [PAGE], true]) {
      for (const key of ['pageId', 'databaseId', 'rowId', 'parentId']) expect(await fit('update_row', {databaseId: DB, rowId: ROW, [key]: odd})).toBe('malformed');
      expect(await fit('update_block', {pageId: odd})).toBe('malformed');
      expect(await fit('move_page', {move: {parentId: odd}})).toBe('malformed');
    }
    expect(await fit('delete_row', {databaseId: DB})).toBe('malformed');
    expect(await fit('update_database', {})).toBe('malformed');
    expect(await fit('create_database', {})).toBe('malformed');
    expect(await fit('move_page', {})).toBe('malformed');
  });
});
