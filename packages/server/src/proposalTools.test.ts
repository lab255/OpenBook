/** Through the MCP tools: an app that may only suggest proposes everything new, and a key goes on as before. */
import {afterAll, beforeAll, expect, it} from 'vitest';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createOpenBookMcpServer} from '@book.dev/mcp';
import {HttpDataClient, type StoredProposal} from '@book.dev/sdk';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';

let f: AccessFixture;
beforeAll(async () => { f = await accessFixture(); }, 60_000);
afterAll(() => f.close());

const ARTIFACT = [{type: 'slider', props: {name: 'coats', value: 2}}, {type: 'paragraph', text: '**Two** coats'}];
/** The tools that make something new, with what they are asked for. */
const MAKERS: Record<string, {ask: (pageId: string) => Record<string, unknown>; shown: Record<string, unknown>}> = {
  create_page: {ask: (parentId) => ({title: 'Plan', content: 'One\n\n**Two**', parentId}), shown: {name: 'Plan', lines: ['One', '**Two**']}},
  create_artifact_page: {ask: (parentId) => ({title: 'Paint', blocks: ARTIFACT, parentId}), shown: {name: 'Paint', lines: ['Two coats']}},
  create_database_row: {ask: (pageId) => ({pageId, name: 'Hall', properties: {p1: 4}, blocks: ARTIFACT}), shown: {name: 'Hall', database: 'Rooms', values: [{name: 'Size', type: 'number', value: '4'}]}},
  create_database: {ask: (parentId) => ({title: 'Books', properties: [{name: 'Year', type: 'number'}], parentId}), shown: {name: 'Books', columns: [{name: 'Year', type: 'number'}]}},
};
/** Those that read, or change what is there. A new tool has to be put into one of the two lists. */
const OTHERS = `list_pages read_page search_notes set_page_appearance get_page_properties set_page_properties move_page upload_asset append_to_page list_database_rows
  inspect_page_structure list_block_types get_kit_values list_db_views get_db_row list_forms get_form_schema update_form_field set_form_settings list_form_submissions
  append_blocks update_block update_block_props delete_block move_block insert_blocks set_kit_value set_db_cell describe_database update_database create_property
  update_property update_row delete_row inspect_table table_insert_row table_delete_row table_duplicate_row table_insert_column table_delete_column table_move_row
  table_move_column table_set_cell table_set_row_color table_set_column_color table_set_column_width`.split(/\s+/);

async function connect(proposeNew: boolean) {
  const app = f.app();
  const {headers} = await f.mint('write');
  const http = new HttpDataClient('http://localhost', undefined, {
    fetchImpl: async (url, init) => app.request(String(url), {...init, keepalive: false, headers: {...Object.fromEntries(new Headers(init?.headers)), ...headers}}),
  });
  const server = createOpenBookMcpServer(http, proposeNew ? {proposeNew} : {});
  const client = new Client({name: 'test', version: '0'});
  const [here, there] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(there), client.connect(here)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({name, arguments: args}) as {isError?: boolean; content: Array<{text: string}>};
    return {failed: !!result.isError, text: result.content.map(({text}) => text).join('\n')};
  };
  return {client, call, close: async () => { await client.close(); await server.close(); }};
}
const host = async () => {
  const page = await f.store.upsertPage({name: 'House', data: snapshot});
  await f.store.setPageAgentEdits(page.id, 'direct');
  await f.store.createDatabase({pageId: page.id, name: 'Rooms', schema: {views: [], properties: [{id: 'p1', name: 'Size', type: 'number'}]}});
  return page.id;
};
const counts = async () => (await f.db.query('SELECT (SELECT count(*) FROM pages) AS pages, (SELECT count(*) FROM databases) AS databases'))[0];
const waiting = async (pageId: string): Promise<StoredProposal[]> =>
  (await (await f.app().request(`/api/pages/${pageId}/proposals`, {headers: f.headers.owner})).json() as {proposals: StoredProposal[]}).proposals;

it('knows every tool as one that makes something new or one that doesn\'t', async () => {
  const mcp = await connect(true);
  const names = (await mcp.client.listTools()).tools.map(({name}) => name);
  expect(names.sort()).toEqual([...Object.keys(MAKERS), ...OTHERS].sort());
  await mcp.close();
});

it('makes nothing for an app that may only suggest, also where agents may edit directly', async () => {
  const mcp = await connect(true);
  for (const [tool, {ask, shown}] of Object.entries(MAKERS)) {
    const pageId = await host();
    const before = await counts();
    const {failed, text} = await mcp.call(tool, ask(pageId));
    expect(failed, text).toBe(false);
    expect(text, tool).toMatch(/Nothing has been created yet|not applied/);
    expect(await counts(), tool).toEqual(before);
    const proposals = await waiting(pageId);
    expect(proposals, tool).toHaveLength(1);
    expect(proposals[0].shown, tool).toMatchObject(shown);
    expect(text).toContain(proposals[0].id);
  }
  await mcp.close();
});

it('asks for the page a new one goes under, and says what is wrong with a proposal', async () => {
  const mcp = await connect(true);
  for (const tool of ['create_page', 'create_artifact_page', 'create_database']) {
    const rest = MAKERS[tool].ask('');
    delete (rest as {parentId?: string}).parentId;
    const before = await counts();
    const {failed, text} = await mcp.call(tool, rest);
    expect([failed, text], tool).toEqual([true, expect.stringContaining('parentId')]);
    expect(await counts()).toEqual(before);
  }
  const {failed, text} = await mcp.call('create_database_row', {pageId: await host(), properties: {Colour: 'red'}});
  expect([failed, text]).toEqual([true, expect.stringContaining('Unknown property "Colour"')]);
  await mcp.close();
});

it('keeps a file waiting that such an app adds, also where agents may edit directly', async () => {
  const pageId = await host();
  for (const [proposeNew, held] of [[true, true], [false, false]] as const) {
    const mcp = await connect(proposeNew);
    const {failed, text} = await mcp.call('upload_asset', {pageId, mime: 'application/octet-stream', base64: Buffer.from(`file ${proposeNew}`).toString('base64')});
    expect(failed, text).toBe(false);
    const {assetId} = JSON.parse(text) as {assetId: string};
    expect(await f.db.query('SELECT held FROM asset_refs WHERE asset_id = $1', [assetId])).toEqual([{held}]);
    await mcp.close();
  }
});

it('goes on making pages and rows right away for a key', async () => {
  const mcp = await connect(false);
  const pageId = await host();
  for (const tool of ['create_page', 'create_artifact_page', 'create_database_row']) {
    const {failed, text} = await mcp.call(tool, MAKERS[tool].ask(pageId));
    expect([failed, text], tool).toEqual([false, expect.stringContaining('Created')]);
  }
  expect((await f.store.listPages()).filter(({parentId}) => parentId === pageId).map(({name}) => name).sort()).toEqual(['Paint', 'Plan']);
  expect(await waiting(pageId)).toEqual([]);
  expect((await mcp.call('create_page', {title: 'x', parentId: '00000000-0000-4000-8000-000000000001'})).text).toContain('Page not found');
  await mcp.close();
});
