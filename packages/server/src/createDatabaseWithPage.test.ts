/**
 * A database and the page that hosts it, made in one step, and what that gives the
 * person who accepts a proposed database: no second copy, and nothing left behind.
 */
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {emptyPageSnapshot, HttpDataClient, type AgentProposal, type DatabaseSchema, type StoredSuggestion} from '@book.dev/sdk';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {PageStore} from './store';

// What the interface runs on Accept. By path, because its types need the interface's own setup.
const {applyProposal, suggestionToProposal} = await import(new URL('../../ui/src/lib/aiBridge.ts', import.meta.url).pathname) as {
  applyProposal: (client: HttpDataClient, proposal: AgentProposal) => Promise<void>;
  suggestionToProposal: (suggestion: StoredSuggestion) => AgentProposal;
};

const dir = join(tmpdir(), `openbook-database-page-${randomUUID()}`);
const schema: DatabaseSchema = {properties: [{id: 'p1', name: 'Link', type: 'url'}], views: [{id: 'v1', name: 'Table', type: 'table', filters: [], sorts: []}]};
let store: PageStore;
let client: HttpDataClient;
let parentId: string;

beforeAll(async () => {
  const db = await PgliteDb.create(dir);
  store = new PageStore(db);
  await store.migrate();
  const app = createApp(store, undefined, new PageHub());
  client = new HttpDataClient('http://book.test', undefined, {fetchImpl: async (input, init) => app.request(String(input), init)});
  parentId = (await client.savePage({name: 'Shelf', data: emptyPageSnapshot()})).id;
}, 60_000);
afterAll(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

const named = async (name: string) => (await store.listPages()).filter((page) => page.name === name);
const trash = async () => (await store.listTrash()).length;
const proposed = (title: string, over: Record<string, unknown> = {}): StoredSuggestion => ({
  id: randomUUID(), pageId: parentId, authorKind: 'ai', authorName: 'MCP client', kind: 'db-change', target: {}, before: '', after: '', status: 'open',
  payload: {applyKind: 'create_database', summary: '', parentId, title, schema, ...over}, createdAt: '', updatedAt: '',
} as unknown as StoredSuggestion);

describe('accepting a proposed database', () => {
  it('makes one page with one database, however often it is accepted', async () => {
    const accept = suggestionToProposal(proposed('Tasks'));
    await applyProposal(client, accept);
    const [page] = await named('Tasks');
    expect(page).toMatchObject({parentId});
    const database = await client.getPageDatabase(page.id);
    // The columns as proposed, in a plain table of its own.
    expect(database).toMatchObject({name: 'Tasks', schema: {properties: schema.properties, views: [{name: 'Table', type: 'table', filters: [], sorts: []}]}});

    // Someone goes on with it, and then the same card is accepted on another device.
    await client.createRow(database!.id, {name: 'First'});
    await client.savePage({id: page.id, name: 'Our tasks', data: (await client.getPage(page.id))!.data, expectedRev: (await client.getPage(page.id))!.rev});
    await applyProposal(client, accept);
    expect(await named('Tasks')).toHaveLength(0);
    expect(await named('Our tasks')).toHaveLength(1);
    expect(await client.getPageDatabase(page.id)).toMatchObject({id: database!.id});
    expect(await client.listRows(database!.id)).toHaveLength(1);
  });

  it('makes one when two devices accept at the same moment', async () => {
    const accept = suggestionToProposal(proposed('At once'));
    await Promise.all([applyProposal(client, accept), applyProposal(client, accept)]);
    expect(await named('At once')).toHaveLength(1);
  });

  it('leaves nothing behind when it fails, and works when tried again', async () => {
    const before = await trash();
    const suggestion = proposed('Fails first');
    const broken = {...suggestion, payload: {...suggestion.payload, schema: {...schema, properties: [{...schema.properties[0], name: '\u0000'}]}}} as StoredSuggestion; // PostgreSQL refuses this character
    await expect(applyProposal(client, suggestionToProposal(broken))).rejects.toThrow();
    expect(await named('Fails first')).toHaveLength(0);
    expect(await trash()).toBe(before);
    await applyProposal(client, suggestionToProposal(suggestion));
    expect(await named('Fails first')).toHaveLength(1);
  });

  it('does not bring back a database that was accepted and then put in the trash', async () => {
    const suggestion = proposed('Thrown away');
    await applyProposal(client, suggestionToProposal(suggestion));
    await client.deletePage((await named('Thrown away'))[0].id);
    await expect(applyProposal(client, suggestionToProposal(suggestion))).rejects.toThrow();
    expect(await named('Thrown away')).toHaveLength(0);
  });
});

describe('createDatabase with a new page', () => {
  it('never touches a page that is there already', async () => {
    const page = await client.savePage({name: 'Mine', data: emptyPageSnapshot()});
    await expect(client.createDatabase({pageId: page.id, name: 'Other', schema, newPage: {name: 'Other'}})).rejects.toThrow();
    expect(await client.getPage(page.id)).toMatchObject({name: 'Mine', rev: page.rev});
    expect(await client.getPageDatabase(page.id)).toBeNull();
  });

  it('refuses an unknown parent and makes nothing', async () => {
    const pageId = randomUUID();
    await expect(client.createDatabase({pageId, name: 'Lost', schema, newPage: {name: 'Lost', parentId: randomUUID()}})).rejects.toThrow();
    expect(await client.getPage(pageId)).toBeNull();
  });
});
