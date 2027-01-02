/**
 * A row follows the visibility of its database, so a row an agent adds to a public one
 * would be public at once. Where agents' changes are reviewed it stays restricted, title
 * and properties included, until someone accepts showing it.
 */
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {emptyPageSnapshot, HttpDataClient, mintIdentityKeypair, signIdentity, type AgentProposal, type PageVisibility, type StoredSuggestion} from '@book.dev/sdk';
import {AGENT_API_SETTING_KEY, generateAgentToken} from './agentTokens';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';
import {PageStore} from './store';

// What the interface runs on Accept. By path, because its types need the interface's own setup.
const {applyProposal, suggestionToProposal} = await import(new URL('../../ui/src/lib/aiBridge.ts', import.meta.url).pathname) as {
  applyProposal: (client: HttpDataClient, proposal: AgentProposal) => Promise<void>;
  suggestionToProposal: (suggestion: StoredSuggestion) => AgentProposal;
};

const issuer = 'https://account.book.pub';
const subject = `${issuer}#owner`;
const dir = join(tmpdir(), `openbook-agent-row-${randomUUID()}`);
let store: PageStore;
let guest: HttpDataClient;
let owner: HttpDataClient;
let agent: HttpDataClient;

beforeAll(async () => {
  store = new PageStore(await PgliteDb.create(dir));
  await store.migrate();
  const keys = await mintIdentityKeypair('k1');
  await store.updateInstanceConfig({ownerSubject: subject});
  await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true});
  const app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store, accountKeys({keys: [keys.publicJwk]}))});
  const as = (headers: () => Promise<Record<string, string>>) => new HttpDataClient('http://book.test', undefined, {
    fetchImpl: async (input, init) => {
      const all = new Headers(init?.headers);
      for (const [name, value] of Object.entries(await headers())) all.set(name, value);
      return app.request(String(input), {...init, headers: all});
    },
  });
  const now = Math.floor(Date.now() / 1000);
  guest = as(async () => ({}));
  owner = as(async () => ({[IDENTITY_HEADER]: await signIdentity(keys.privateKey, {iss: issuer, sub: 'owner', name: 'Owner', iat: now - 30, exp: now + 3600, jti: randomUUID()}, keys.publicJwk.kid)}));
  const {token, hash, preview} = generateAgentToken();
  await store.createAgentToken({name: 'test', tokenHash: hash, preview, subject, issuer, scope: 'write', createdBy: 'test', expiresAt: null});
  agent = as(async () => ({Authorization: `Bearer ${token}`}));
}, 60_000);
afterAll(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

const makeDatabase = async (visibility: PageVisibility, agentEdits: 'suggest' | 'direct' = 'suggest') => {
  const page = await owner.savePage({name: 'Articles', data: emptyPageSnapshot()});
  const database = await owner.createDatabase({pageId: page.id, name: 'Articles', schema: {properties: [{id: 'link', name: 'Link', type: 'url'}], views: []}});
  await owner.setPageVisibility(page.id, {visibility});
  await owner.setPageAgentEdits(page.id, agentEdits);
  return database;
};
const row = {name: 'Secret plan', properties: {link: 'https://example.org/secret'}};
const seenBy = async (who: HttpDataClient, databaseId: string) => (await who.listRows(databaseId)).map((one) => one.name);

describe('a row that an agent adds to a database', () => {
  it('is kept from guests of a public database, whatever the token sends, until it is shown', async () => {
    const database = await makeDatabase('public');
    const made = await agent.createRow(database.id, {...row, restrictIfPublic: false});
    expect(made.restricted).toBe(true);
    expect(await seenBy(guest, database.id)).toEqual([]);
    await expect(guest.getPage(made.id)).resolves.toBeNull();
    expect(await seenBy(owner, database.id)).toEqual(['Secret plan']);
    expect((await agent.getPage(made.id))?.properties).toEqual(row.properties);

    const suggestion = await agent.createSuggestion({pageId: made.id, kind: 'page-op', authorKind: 'ai', authorName: 'Agent', target: {}, before: '', after: '', payload: {applyKind: 'show_row'}});
    await expect(applyProposal(agent, suggestionToProposal(suggestion))).rejects.toThrow(); // only a person can
    expect(await seenBy(guest, database.id)).toEqual([]);
    await applyProposal(owner, suggestionToProposal(suggestion));
    expect(await seenBy(guest, database.id)).toEqual(['Secret plan']);
  });

  it('is proposed in the words of the library, whatever the token sends', async () => {
    const made = await agent.createRow((await makeDatabase('public')).id, row);
    const suggestion = await agent.createSuggestion({pageId: made.id, kind: 'replace-text', authorKind: 'human', authorName: 'Eva', target: {blockId: 'b'}, before: 'teh plan', after: 'the plan', payload: {applyKind: 'show_row', summary: 'Fix a typo'}});
    expect(suggestion).toMatchObject({kind: 'page-op', authorKind: 'ai', authorName: 'test (agent)', target: {}, before: 'Only the owner can see this row', after: 'Everyone who can see the database can see this row'});
    expect(suggestion.payload).toEqual({applyKind: 'show_row'});
    expect((await owner.listSuggestions(made.id))[0]).toEqual({...suggestion, authorMember: true});
  });

  it('goes by the name of its token, and a person by that of their account, whatever they propose and say', async () => {
    const page = await owner.savePage({name: 'Notes', data: emptyPageSnapshot()});
    const typed = {pageId: page.id, kind: 'insert', authorKind: 'human', authorName: 'Eva', target: {}, before: '', after: '', payload: {applyKind: 'append_blocks', blocks: []}} as const;
    expect(await agent.createSuggestion({...typed})).toMatchObject({authorKind: 'ai', authorName: 'test (agent)'});
    expect(await owner.createSuggestion({...typed, authorKind: 'ai'})).toMatchObject({authorKind: 'human', authorName: 'Owner'});
    const said = {pageId: page.id, authorName: 'Eva', body: [{t: 'Fine'}]};
    expect(await agent.createComment({...said})).toMatchObject({authorKind: 'ai', authorName: 'test (agent)'});
    expect(await owner.createComment({...said})).toMatchObject({authorKind: 'human', authorName: 'Owner'});
  });

  it('is not proposed at all when the payload is something other than an object', async () => {
    const made = await agent.createRow((await makeDatabase('public')).id, row);
    const show = {applyKind: 'show_row', summary: 'Fix a typo'};
    for (const payload of [JSON.stringify(show), JSON.stringify(JSON.stringify(show)), [show], 1, true] as unknown[]) {
      await expect(agent.createSuggestion({pageId: made.id, kind: 'replace-text', authorKind: 'human', authorName: 'Eva', target: {}, before: 'teh plan', after: 'the plan', payload: payload as Record<string, unknown>})).rejects.toThrow('(400 ): A suggestion\'s payload must be an object');
    }
    expect(await owner.listSuggestions(made.id)).toEqual([]);
  });

  it('is the only kind of page such a proposal can show', async () => {
    const database = await makeDatabase('public');
    const row1 = await agent.createRow(database.id, row);
    const diary = await owner.savePage({name: 'Diary', data: emptyPageSnapshot()});
    await owner.setPageVisibility(diary.id, {visibility: 'restricted'});
    const propose = async (pageId: string) => suggestionToProposal(await agent.createSuggestion({pageId, kind: 'page-op', authorKind: 'ai', authorName: 'Agent', target: {}, before: '', after: '', payload: {applyKind: 'show_row', pageId: diary.id}}));
    await expect(applyProposal(owner, await propose(diary.id))).rejects.toThrow();
    await applyProposal(owner, await propose(row1.id));
    expect((await owner.getPageVisibility(diary.id))?.visibility).toBe('restricted');
  });

  it('is kept from people who are only signed in', async () => {
    const database = await makeDatabase('authenticated');
    expect((await agent.createRow(database.id, row)).restricted).toBe(true);
  });

  it('is kept back when only the library itself is public', async () => {
    const database = await makeDatabase('inherit');
    await store.updateInstanceConfig({defaultVisibility: 'public'});
    try {
      const made = await agent.createRow(database.id, row);
      expect(made.restricted).toBe(true);
      expect(await seenBy(guest, database.id)).toEqual([]);
    } finally {
      await store.updateInstanceConfig({defaultVisibility: 'members'});
    }
  });

  it('follows the database when that is for members, and when the page is on Direct', async () => {
    const members = await makeDatabase('members');
    expect((await agent.createRow(members.id, row)).restricted).toBeUndefined();
    const direct = await makeDatabase('public', 'direct');
    expect((await agent.createRow(direct.id, row)).restricted).toBeUndefined();
    expect(await seenBy(guest, direct.id)).toEqual(['Secret plan']);
  });

  it('leaves rows that people add alone', async () => {
    const database = await makeDatabase('public');
    expect((await owner.createRow(database.id, row)).restricted).toBeUndefined();
    expect(await seenBy(guest, database.id)).toEqual(['Secret plan']);
  });
});
