/**
 * Database rows made over MCP are block pages, with or without content, and an
 * empty page or row in the app's old format becomes one when an agent writes to
 * it. A page with content in that format is never converted.
 */
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {emptyPageSnapshot, HttpDataClient, snapshotText, type StoredPage} from '@book.dev/sdk';
import {startServer} from '@book.dev/server';
import {createOpenBookMcpServer} from '../src/server';
import {localOwnerTestClient, TEST_LOCAL_OWNER_SECRET} from './localOwnerTestClient.mts';

let passed = 0;
const check = (label: string, condition: boolean): void => {
  assert.ok(condition, `FAILED: ${label}`);
  passed += 1;
  console.log(`  ✓ ${label}`);
};
type Result = {isError?: boolean; content?: unknown};
const textOf = (result: Result): string => ((result.content as Array<{text?: string}>) ?? []).map((c) => c.text ?? '').join('\n');
const idIn = (result: Result): string => /id ([0-9a-f-]{36})/.exec(textOf(result))?.[1] ?? '';
const typesOf = (page: StoredPage | null): string => ((page?.data.blockdoc as {blocks?: Array<{type: string}>})?.blocks ?? []).map((b) => b.type).join(',');

const dataDir = mkdtempSync(join(tmpdir(), 'openbook-mcp-rows-'));
const server = await startServer({dataDir, host: '127.0.0.1', port: 0, localOwnerSecret: TEST_LOCAL_OWNER_SECRET});
try {
  const seed = new HttpDataClient(server.url);
  const owner = localOwnerTestClient(server.url);
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createOpenBookMcpServer(new HttpDataClient(server.url)).connect(far);
  const client = new Client({name: 'rows-test', version: '0.0.0'});
  await client.connect(near);
  const call = (name: string, args: Record<string, unknown>): Promise<Result> => client.callTool({name, arguments: args}) as Promise<Result>;

  const host = await seed.savePage({name: 'Articles', data: emptyPageSnapshot()});
  const database = await seed.createDatabase({pageId: host.id, name: 'Articles', schema: {properties: [{id: 'site', name: 'Site', type: 'text'}], views: []}});
  const article = [
    {type: 'heading', text: 'A heading', props: {level: 2}},
    {type: 'paragraph', text: 'Some **bold** words.'},
    {type: 'table', children: [{type: 'row', children: [{type: 'cell', text: 'One'}, {type: 'cell', text: 'Two'}]}]},
  ];

  console.log('\nSuggest: a new row and its content apply at once, edits wait');
  const full = await call('create_database_row', {pageId: host.id, name: 'Full', properties: {site: 'example.org'}, blocks: article});
  const fullPage = await seed.getPage(idIn(full));
  check('a row can be created with formatted content', fullPage?.data.editor === 'blocks' && typesOf(fullPage) === 'heading,paragraph,table');
  check('its text and properties are stored', snapshotText(fullPage!.data).includes('Some bold words.') && fullPage?.properties.site === 'example.org');
  check('it is a row of the database', (await seed.listRows(database.id)).some((row) => row.id === fullPage!.id));
  const bare = await call('create_database_row', {pageId: host.id, name: 'Bare'});
  const bareId = idIn(bare);
  check('a row without content is a block page too', (await seed.getPage(bareId))?.data.editor === 'blocks');
  const waits = await call('append_blocks', {pageId: bareId, blocks: article});
  check('adding to an existing row waits for review', textOf(waits).includes('Suggested for review') && typesOf(await seed.getPage(bareId)) === '');
  const rowsBefore = (await seed.listRows(database.id)).length;
  const wrong = [
    await call('create_database_row', {pageId: host.id, blocks: [{type: 'iframe'}]}),
    await call('create_database_row', {pageId: host.id, blocks: [{type: 'row', children: []}]}),
  ];
  check('a row with unusable blocks is refused and not created', wrong.every((r) => r.isError === true) && (await seed.listRows(database.id)).length === rowsBefore);

  console.log('\nSuggest: a row in a public database is not public before someone accepts it');
  await owner.setPageVisibility(host.id, {visibility: 'public'});
  const hidden = await call('create_database_row', {pageId: host.id, name: 'Hidden', blocks: article});
  const [show] = await owner.listSuggestions(idIn(hidden));
  check('the row is restricted, and the answer says so', (await owner.getPageVisibility(idIn(hidden)))?.visibility === 'restricted' && textOf(hidden).includes('only the owner sees it'));
  check('showing it is a suggestion on the row itself', show?.payload?.applyKind === 'show_row' && (await owner.listSuggestions(host.id)).length === 0);

  console.log('\nDirect: the block tools work on rows and on empty old-format pages');
  await owner.setInstancePolicy({agentEdits: 'direct'});
  check('append_blocks fills a row made over MCP', (await call('append_blocks', {pageId: bareId, blocks: article})).isError !== true
    && typesOf(await seed.getPage(bareId)) === 'heading,paragraph,table');
  // What the app stores for "New row" and "New page" before anybody types.
  for (const [tool, args, expected] of [
    ['append_blocks', {blocks: article}, 'heading,paragraph,table'],
    ['insert_blocks', {index: 0, blocks: article}, 'heading,paragraph,table'],
    ['append_to_page', {content: 'One line'}, 'paragraph'],
  ] as const) {
    const row = await seed.createRow(database.id, {name: `From the app, ${tool}`});
    check('(the app still stores an empty row in the old format)', row.data.editor === undefined);
    const result = await call(tool, {pageId: row.id, ...args});
    check(`${tool} converts an empty row`, result.isError !== true && typesOf(await seed.getPage(row.id)) === expected);
  }
  const open = await call('create_database_row', {pageId: host.id, name: 'Open'});
  check('on Direct a row in a public database is public at once', (await owner.getPageVisibility(idIn(open)))?.visibility === 'inherit' && !textOf(open).includes('restricted'));
  const old = {...emptyPageSnapshot(), editorjs: {blocks: [{id: 'l-0', type: 'paragraph', data: {text: 'Written long ago'}}]}};
  const kept = await seed.createRow(database.id, {name: 'Old', data: old});
  const before = (await seed.getPage(kept.id))!.data;
  const refusals = [
    await call('append_blocks', {pageId: kept.id, blocks: article}),
    await call('insert_blocks', {pageId: kept.id, index: 0, blocks: article}),
  ];
  const after = await seed.getPage(kept.id);
  check('a row with old-format content is refused, with the way out', refusals.every((r) => r.isError === true && textOf(r).includes('open it in OpenBook')));
  check('and is left exactly as it was', after?.data.editor === undefined && JSON.stringify(after?.data) === JSON.stringify(before));

  console.log('\ncreate_database puts the page where it was asked to');
  const made = JSON.parse(textOf(await call('create_database', {title: 'Inside', parentId: host.id}))) as {pageId: string};
  check('a direct database lands inside its parent', (await seed.getPage(made.pageId))?.parentId === host.id);
  check('an unknown parent is refused', (await call('create_database', {title: 'Lost', parentId: '00000000-0000-4000-8000-000000000000'})).isError === true);

  await client.close();
  console.log(`\n✅ ALL ${passed} CHECKS PASSED — rows over MCP hold real content.`);
} finally {
  await server.close();
  rmSync(dataDir, {recursive: true, force: true});
}
