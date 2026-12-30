/** A suggestion can only change the page it is filed under. The rule itself, kind by kind,
 *  is tested with the SDK; this is that the library asks it, about what is really stored. */
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, expect, it} from 'vitest';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';

const dir = join(tmpdir(), `openbook-suggestion-targets-${randomUUID()}`);
let db: PgliteDb;
let store: PageStore;
beforeAll(async () => {
  db = await PgliteDb.create(dir);
  store = new PageStore(db);
  await store.migrate();
}, 60_000);
afterAll(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

const table = async (name: string) => {
  const page = await store.upsertPage({name: `${name} ${randomUUID()}`, data: emptyPageSnapshot()});
  const database = await store.createDatabase({pageId: page.id, name, schema: {properties: [], views: []}});
  const row = await store.createRow(database.id, {name: `${name} row`});
  return {pageId: page.id, databaseId: database.id, rowId: row!.id};
};
/** The answer somebody gets: 201, or the reason it was refused. */
const file = (pageId: string, payload: unknown): Promise<number> =>
  store.createSuggestion({pageId, authorKind: 'human', authorName: 'Someone', kind: 'replace-text', target: {}, before: 'teh', after: 'the',
    payload: payload as Record<string, unknown>}).then(() => 201, (error: {status: number}) => error.status);

it('keeps what belongs to the page, and refuses the rest', async () => {
  const here = await table('Here');
  const there = await table('There');
  const {pageId, databaseId, rowId} = here;
  const fits = [
    {applyKind: 'delete_row', databaseId, rowId},
    {applyKind: 'update_row', databaseId: databaseId.toUpperCase(), rowId, patch: {name: 'New'}},
    {applyKind: 'update_database', databaseId, patch: {name: 'New'}},
    {applyKind: 'create_database', pageId, title: 'New', schema: {properties: [], views: []}},
    {applyKind: 'set_page_properties', pageId, properties: {sys_icon: '🌱'}},
    {},
  ];
  for (const payload of fits) expect(await file(pageId, payload), JSON.stringify(payload)).toBe(201);
  const stored = (await store.listSuggestions(pageId)).length;
  expect(stored).toBe(fits.length);
  for (const payload of [
    {applyKind: 'delete_row', databaseId: there.databaseId, rowId: there.rowId},
    {applyKind: 'delete_row', databaseId, rowId: there.rowId},
    {applyKind: 'delete_row', databaseId, rowId: there.pageId},
    {applyKind: 'delete_row', databaseId, rowId: randomUUID()},
    {applyKind: 'delete_row', databaseId, rowId: 'nothing'},
    {applyKind: 'update_database', databaseId: there.databaseId, patch: {name: 'New'}},
    {applyKind: 'create_database', pageId: there.pageId, title: 'New'},
    // One that isn't there yet waits as a proposal (proposals.ts).
    {applyKind: 'create_database', parentId: pageId, title: 'New', schema: {properties: [], views: []}},
    {applyKind: 'move_page', pageId: there.pageId, move: {parentId: null}},
    {pageId: there.pageId, blockId: 'b', text: 'the'},
    {applyKind: 'delete_row', databaseId, rowId: [rowId]},
    {applyKind: 'unheard_of'},
  ]) expect(await file(pageId, payload), JSON.stringify(payload)).toBe(400);
  expect(await store.listSuggestions(pageId)).toHaveLength(stored);
});

it('lists an open one only while it fits, and changes nothing', async () => {
  const here = await table('Here');
  const there = await table('There');
  const suggest = () => store.createSuggestion({pageId: here.pageId, authorKind: 'human', authorName: 'Someone', kind: 'database-op', target: {}, before: '', after: '',
    payload: {applyKind: 'update_row', databaseId: here.databaseId, rowId: here.rowId, patch: {name: 'New'}}});
  const [open, settled, stays] = [await suggest(), await suggest(), await suggest()];
  await store.updateSuggestion(settled.id, {status: 'rejected'});
  const payload = JSON.stringify({applyKind: 'delete_row', databaseId: there.databaseId, rowId: there.rowId});
  await db.query('UPDATE suggestions SET payload = $2::jsonb WHERE id = ANY($1::uuid[])', [[open.id, settled.id], payload]);
  const listed = async (status?: 'open') => (await store.listSuggestions(here.pageId, status)).map(({id}) => id).sort();
  expect(await listed()).toEqual([settled.id, stays.id].sort());
  expect(await listed('open')).toEqual([stays.id]);
  expect((await store.getSuggestion(open.id))?.status).toBe('open');
});
