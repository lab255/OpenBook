/** MCP `move_page` passes the server's refusal text to the caller and lists again
 * once after a stale-order refusal. Socket-free: linked in-memory transport and a
 * fake DataClient that answers the way `HttpDataClient` reports server refusals. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {PageMeta, StoredPage} from '@book.dev/sdk';
import {createOpenBookMcpServer} from '../src/index';

const [x, parent, sibling, gone] = ['1', '2', '3', '4'].map((n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`);
const now = new Date(0).toISOString();
const meta = (id: string, parentId: string | null): PageMeta => ({
  id, name: id, listed: true, icon: null, hostedDatabaseId: null, parentId, deletedAt: null, createdAt: now, updatedAt: now,
});
const UNREADABLE = 'Cannot reorder pages this token cannot read; omit orderedIds to move the page without reordering its siblings';
const STALE = 'Page order must contain unique live siblings; list pages again and retry';

let refusals: Error[] = [];
let lists: PageMeta[][] = [];
let sent: string[][] = [];
const underlying = {
  async listPages(): Promise<PageMeta[]> { return lists.length > 1 ? lists.shift()! : lists[0]; },
  async getPage(id: string): Promise<StoredPage | null> { return {id} as StoredPage; },
  async getEffectiveAgentEdits(): Promise<'direct'> { return 'direct'; },
  async movePage(id: string, move: {parentId: string | null; orderedIds: string[]}): Promise<StoredPage> {
    sent.push(move.orderedIds);
    const refusal = refusals.shift();
    if (refusal) throw refusal;
    return {id, parentId: move.parentId} as StoredPage;
  },
} as unknown as Parameters<typeof createOpenBookMcpServer>[0];

const resultText = (res: {content?: unknown}): string =>
  ((res.content as Array<{type: string; text?: string}> | undefined) ?? [])
    .filter((entry) => entry.type === 'text').map((entry) => entry.text ?? '').join('\n');

const server = createOpenBookMcpServer(underlying);
const client = new Client({name: 'openbook-mcp-move-refusals-test', version: '0.0.0'});
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const move = () => client.callTool({name: 'move_page', arguments: {pageId: x, parentId: parent}});
const reset = (nextLists: PageMeta[][], nextRefusals: Error[]) => { lists = nextLists; refusals = nextRefusals; sent = []; };
const fresh = [meta(x, null), meta(parent, null), meta(sibling, parent)];

try {
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  reset([fresh], [new Error(`OpenBook request failed (403 Forbidden): ${UNREADABLE}`)]);
  const denied = await move();
  assert.equal(denied.isError, true);
  assert.equal(resultText(denied), `[permission_denied] ${UNREADABLE}`);

  reset([fresh], [new Error(`OpenBook request failed (400 Bad Request): ${STALE}`), new Error(`OpenBook request failed (400 Bad Request): ${STALE}`)]);
  const stale = await move();
  assert.equal(stale.isError, true);
  assert.equal(resultText(stale), `[invalid_input] ${STALE}`);
  assert.equal(sent.length, 2, 'one retry, then the refusal is reported');

  reset([[...fresh, meta(gone, parent)], fresh], [new Error(`OpenBook request failed (400 Bad Request): ${STALE}`)]);
  const retried = await move();
  assert.notEqual(retried.isError, true);
  assert.deepEqual(sent, [[sibling, gone, x], [sibling, x]], 'the retry uses a fresh sibling list');

  // Failures that are not a 400/403 with a server message keep the generic texts.
  reset([fresh], [new Error('OpenBook request failed (500 Internal Server Error): internal server error')]);
  assert.equal(resultText(await move()), '[invalid_input] The page operation could not be completed.');
  reset([fresh], [new Error('OpenBook request failed (403 Forbidden)')]);
  assert.equal(resultText(await move()), '[permission_denied] This instance does not allow page writes.');
  console.log('✅ ALL 5 MCP MOVE REFUSAL CHECKS PASSED');
} finally {
  await client.close();
  await server.close();
}
