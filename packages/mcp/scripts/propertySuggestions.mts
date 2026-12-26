// Exercise the real review-mode payloads from the UI policy test, without a
// server process or a fixture that can drift from MCP.
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {DataClient, StoredDatabase, StoredSuggestion} from '@book.dev/sdk';
import {createOpenBookMcpServer} from '../src/server';

export async function propertySuggestions(database: StoredDatabase) {
  const recorded: StoredSuggestion[] = [];
  const store: Partial<DataClient> = {
    getEffectiveAgentEdits: async () => 'suggest',
    getPageDatabase: async () => database,
    createSuggestion: async (input) => {
      const suggestion = {...input, id: String(recorded.length), status: 'open' as const, createdAt: '', updatedAt: ''};
      recorded.push(JSON.parse(JSON.stringify(suggestion)));
      return suggestion;
    },
  };
  const server = createOpenBookMcpServer(store as DataClient);
  const client = new Client({name: 'review-test', version: '1'});
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const {pageId} = database;
  try {
    await server.connect(remote);
    await client.connect(local);
    await client.callTool({name: 'create_property', arguments: {pageId, name: 'Points', type: 'number'}});
    await client.callTool({name: 'update_property', arguments: {pageId, propertyId: 'p1', name: 'New'}});
    return recorded;
  } finally {
    await client.close();
    await server.close();
  }
}
