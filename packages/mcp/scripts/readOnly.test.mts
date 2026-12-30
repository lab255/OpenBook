/**
 * The tools marked as only reading. An app may use a marked tool without asking,
 * so each one runs here against a real library, and may send no request that writes.
 * Every other tool must stay unmarked.
 */
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {API, defaultDatabaseSchema, HttpDataClient, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {createApp, createPgliteDb, PageStore} from '@book.dev/server';
import {createOpenBookMcpServer} from '../src/index';

const dir = mkdtempSync(join(tmpdir(), 'openbook-mcp-read-only-'));
const store = new PageStore(await createPgliteDb(dir));
await store.migrate();
const app = createApp(store);

let writes: string[] = [];
let host: StoredPage;
const library = new HttpDataClient('', undefined, {
  fetchImpl: async (input, init) => {
    const method = init?.method ?? 'GET';
    // A search sends its words in a body, so it is the one reading request that isn't a GET.
    // This server runs without the search index, so the answer comes from here.
    if (method === 'POST' && String(input) === API.aiSearch) {
      return Response.json({mode: 'lexical', results: [{pageId: host.id, title: 'Orders', snippet: 'First order', score: 1}]});
    }
    if (method !== 'GET') writes.push(`${method} ${String(input)}`);
    return app.request(input, init);
  },
});

const resultText = (res: {content?: unknown}): string =>
  ((res.content as Array<{type: string; text?: string}> | undefined) ?? []).map((part) => part.text ?? '').join('\n');

const server = createOpenBookMcpServer(library);
const client = new Client({name: 'openbook-mcp-read-only-test', version: '0.0.0'});
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

try {
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  host = await library.savePage({name: 'Orders', data: {editorjs: {blocks: []}, values: [], names: []}});
  const database = await library.createDatabase({pageId: host.id, name: 'Orders', schema: defaultDatabaseSchema()});
  // A form keeps its answers in a database of its own page.
  await library.savePage({
    id: host.id,
    name: 'Orders',
    data: {
      editor: 'blocks',
      blockdoc: {
        blocks: [{
          id: 'ask',
          type: 'form',
          props: {
            formId: 'orders',
            submissionKey: 'abcdefghijklmnopqrstuv',
            enabled: true,
            databaseId: database.id,
            schema: {
              formId: 'orders',
              submissionKey: 'abcdefghijklmnopqrstuv',
              enabled: true,
              databaseId: database.id,
              fields: [{id: 'name', kind: 'text', label: 'Name', required: true}],
              confirmation: {message: 'Received'},
            },
          },
        }],
      },
      editorjs: {blocks: []},
      values: [],
      names: [],
    } as unknown as PageSnapshot,
  });
  const row = await library.createRow(database.id, {name: 'First order', properties: {sys_form_submission: {formId: 'orders', submittedAt: '2026-01-01T00:00:00.000Z'}}});
  const cell = (id: string, text: string) => ({id, type: 'cell', text});
  const page = await library.savePage({
    name: 'Harvest plan',
    data: {
      editor: 'blocks',
      blockdoc: {
        blocks: [
          {id: 'intro', type: 'paragraph', text: 'Pick the apples first.'},
          {id: 'crates', type: 'slider', props: {name: 'crates', value: 4, min: 0, max: 9}},
          {id: 'grid', type: 'table', children: [{id: 'r1', type: 'row', children: [cell('c1', 'Tree'), cell('c2', 'Crates')]}]},
        ],
      },
      editorjs: {blocks: []},
      values: [],
      names: [],
    } as unknown as PageSnapshot,
  });

  /** Each marked tool: what to ask, and something only a full answer contains. */
  const reading: Record<string, {ask: Record<string, unknown>; answer: RegExp}> = {
    list_pages: {ask: {}, answer: /Harvest plan/},
    read_page: {ask: {pageId: page.id}, answer: /Pick the apples first/},
    search_notes: {ask: {query: 'order'}, answer: /First order/},
    get_page_properties: {ask: {pageId: page.id}, answer: /properties/},
    inspect_page_structure: {ask: {pageId: page.id}, answer: /intro/},
    list_block_types: {ask: {}, answer: /paragraph/},
    get_kit_values: {ask: {pageId: page.id}, answer: /crates/},
    inspect_table: {ask: {pageId: page.id, tableId: 'grid'}, answer: /Tree/},
    list_database_rows: {ask: {pageId: host.id}, answer: /First order/},
    describe_database: {ask: {pageId: host.id}, answer: /First order/},
    list_db_views: {ask: {pageId: host.id}, answer: /table/i},
    get_db_row: {ask: {pageId: host.id, rowId: row.id}, answer: /First order/},
    list_forms: {ask: {}, answer: /orders/},
    get_form_schema: {ask: {pageId: host.id, formId: 'orders'}, answer: /Name/},
    list_form_submissions: {ask: {pageId: host.id, formId: 'orders'}, answer: /First order/},
  };

  const {tools} = await client.listTools();
  const marked = tools.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name);
  assert.deepEqual(marked.sort(), Object.keys(reading).sort(), 'exactly the reading tools are marked');

  assert.match(tools.find(({name}) => name === 'search_notes')?.description ?? '', /goes to the AI provider of the connected app/);

  const before = await library.listPages();
  for (const [name, {ask, answer}] of Object.entries(reading)) {
    writes = [];
    const result = await client.callTool({name, arguments: ask});
    assert.notEqual(result.isError, true, `${name}: ${resultText(result)}`);
    assert.match(resultText(result), answer, name);
    assert.deepEqual(writes, [], `${name} sends no request that writes`);
  }
  assert.deepEqual(await library.listPages(), before, 'the library is as it was');

  // The check above can fail: a tool that writes is seen writing.
  writes = [];
  const added = await client.callTool({name: 'append_to_page', arguments: {pageId: page.id, content: 'And the pears.'}});
  assert.notDeepEqual(writes, [], resultText(added));

  console.log(`✅ ${marked.length} READING TOOLS ARE MARKED, AND NONE OF THEM WRITES`);
} finally {
  await client.close();
  await server.close();
  await store.close();
  rmSync(dir, {recursive: true, force: true});
}
