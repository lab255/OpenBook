/** The ledger's pages and the AI usage log's are changed only by the server. The database
 *  finds a page by any spelling of its id, so each rule has to give one answer to all of them. */
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {API, emptyPageSnapshot, mintIdentityKeypair, signIdentity} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';
import {AGENT_API_SETTING_KEY, generateAgentToken} from './agentTokens';
import {AiUsageLog} from './ai/usage';
import {StoredIds, storedId} from './managedPages';

const bare = (id: string) => id.replace(/-/g, '');
const spellings: [string, (id: string) => string][] = [
  ['as stored', (id) => id],
  ['in capitals', (id) => id.toUpperCase()],
  ['without hyphens', bare],
  ['in braces', (id) => `{${id}}`],
  ['in capitals and braces, without hyphens', (id) => `{${bare(id).toUpperCase()}}`],
  ['with a hyphen after every four', (id) => bare(id).replace(/.{4}(?!$)/g, '$&-')],
];

const ISS = 'https://account.book.pub';
const dir = join(tmpdir(), `openbook-managed-pages-${randomUUID()}`);
const people: Record<string, Record<string, string>> = {guest: {}};
let db: PgliteDb;
let store: PageStore;
let app: ReturnType<typeof createApp>;
let ledger: NonNullable<Awaited<ReturnType<PageStore['ledgerIds']>>>;
let usage: AiUsageLog;
let usageRow: string;
let account: string;
let posting: string;
let ordinary: {pageId: string; databaseId: string};

const send = (who: string, method: string, path: string, body?: unknown) => app.request(path, {
  method,
  headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-OpenBook-Client': '1', ...people[who]},
  ...(body === undefined ? {} : {body: JSON.stringify(body)}),
});
const status = async (...request: Parameters<typeof send>) => (await send(...request)).status;
const json = async (...request: Parameters<typeof send>) => (await send(...request)).json();
const row = (databaseId: string, rowId?: string) =>
  `/api/databases/${encodeURIComponent(databaseId)}/rows${rowId ? `/${encodeURIComponent(rowId)}` : ''}`;
const page = (id: string, rest = '') => `/api/pages/${encodeURIComponent(id)}${rest}`;
const database = (id: string, rest = '') => `/api/databases/${encodeURIComponent(id)}${rest}`;

/** Everything in the managed databases and on their pages, and who may see it. */
const managed = () => db.query(
  `SELECT p.id, p.name, p.data, p.properties, p.position, p.parent_id, p.database_id, p.visibility, p.agent_edits, p.deleted_at,
          d.id AS holds, d.name AS title, d.schema
     FROM pages p LEFT JOIN databases d ON d.page_id = p.id
    WHERE p.id = ANY($1::uuid[]) OR p.parent_id = ANY($1::uuid[]) OR p.database_id = ANY($2::uuid[]) ORDER BY p.id`,
  [[ledger.hostPageId, ...Object.values(ledger.hostPages), usage.hostPage],
    [ledger.accounts, ledger.transactions, ledger.postings, ledger.reconciliations, usage.databaseId]],
);
/** The managed pages are as they were, and so says the ledger's own check. */
const unchanged = async (attempt: () => Promise<void>) => {
  const before = await managed();
  await attempt();
  expect(await managed()).toEqual(before);
  expect((await store.verifyLedger()).findings).toEqual([]);
};

beforeAll(async () => {
  db = await PgliteDb.create(dir);
  store = new PageStore(db);
  await store.migrate();
  const keys = await mintIdentityKeypair('k1');
  await store.updateInstanceConfig({ownerSubject: `${ISS}#owner`, guestAccess: 'read'});
  const now = Math.floor(Date.now() / 1000);
  for (const sub of ['owner', 'friend']) {
    people[sub] = {[IDENTITY_HEADER]: await signIdentity(keys.privateKey, {iss: ISS, sub, name: sub, iat: now - 30, exp: now + 3600, jti: sub}, keys.publicJwk.kid)};
  }
  await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true});

  usage = new AiUsageLog(store);
  await usage.ensureSeeded();
  usageRow = (await store.createRow(usage.databaseId!, {name: 'A call'}))!.id;
  app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store, accountKeys({keys: [keys.publicJwk]})), aiUsage: usage});

  expect(await status('owner', 'POST', API.ledger)).toBe(200);
  ledger = (await store.ledgerIds())!;
  account = (await json('owner', 'POST', API.ledgerAccounts, {name: 'Assets:Cash', type: 'asset'})).id;
  const income = (await json('owner', 'POST', API.ledgerAccounts, {name: 'Revenue', type: 'revenue'})).id;
  const draft = await json('owner', 'POST', API.ledgerTransactions, {date: '2026-08-01', description: 'A private sale',
    postings: [{accountId: account, amountMinor: 100}, {accountId: income, amountMinor: -100}]});
  posting = (await json('owner', 'POST', API.ledgerTransactionPost(draft.id))).postings[0].id;
  // Shared with somebody who may write, as the ledger is meant to be shared.
  for (const id of [ledger.hostPageId, ...Object.values(ledger.hostPages)]) await store.setPageAcl(id, {subject: `${ISS}#friend`, issuer: ISS, level: 'write'});

  const host = await store.upsertPage({name: 'Ordinary', data: emptyPageSnapshot()});
  ordinary = {pageId: host.id, databaseId: (await store.createDatabase({pageId: host.id, name: 'Ordinary', schema: {properties: [], views: []}})).id};
  // A form on each kind of database. No route puts one on a managed database; its own schema could.
  for (const id of [ledger.accounts, usage.databaseId, ordinary.databaseId]) {
    await db.query('UPDATE databases SET schema = jsonb_set(schema, $3, $2::jsonb) WHERE id = $1',
      [id, JSON.stringify([{id: 'form', name: 'Form', type: 'form', filters: [], sorts: [], visiblePropertyIds: [], formConfig: {acceptingResponses: true}}]), ['views']]);
  }
}, 60_000);
afterAll(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

describe.each(spellings)('an id %s', (_, spell) => {
  it.each(['suggest', 'direct'] as const)('keeps an agent on "%s" from changing the ledger and the usage log', async (agentEdits) => {
    await store.updateInstanceConfig({agentEdits});
    // A token of its own: one token may only send so much in a minute.
    const {token, hash, preview} = generateAgentToken();
    await store.createAgentToken({name: 'Agent', tokenHash: hash, preview, subject: `${ISS}#owner`, issuer: ISS, scope: 'write', createdBy: `${ISS}#owner`, expiresAt: null, remoteOk: false});
    people.agent = {Authorization: `Bearer ${token}`};
    await unchanged(async () => {
      for (const id of [ledger.accounts, ledger.postings, usage.databaseId!]) {
        expect(await status('agent', 'POST', row(spell(id)), {name: 'Added'})).toBe(403);
      }
      for (const [databaseId, rowId] of [[ledger.postings, posting], [usage.databaseId!, usageRow]]) {
        expect(await status('agent', 'PATCH', row(spell(databaseId), spell(rowId)), {name: 'Changed'})).toBe(403);
        expect(await status('agent', 'PATCH', row(databaseId, spell(rowId)), {name: 'Changed'})).toBe(403);
      }
      for (const id of [ledger.hostPages.accounts, posting, usage.hostPage!, usageRow]) {
        expect(await status('agent', 'PATCH', page(spell(id)), {name: 'Renamed'})).toBe(403);
      }
      for (const id of [ledger.hostPages.postings, usage.hostPage!]) {
        for (const [name, args] of [['set_page_appearance', {icon: '🌱'}], ['append_to_page', {content: 'Added'}], ['create_database_row', {name: 'Added'}]] as const) {
          const answer = await json('agent', 'POST', '/api/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: {pageId: spell(id), ...args}}});
          // On "suggest" it may file a suggestion, which the same rules refuse once accepted.
          if (agentEdits === 'direct') expect(answer.result?.isError, `${name}: ${JSON.stringify(answer)}`).toBe(true);
        }
      }
    });
  });

  it('keeps the owner from opening, moving and deleting them', async () => {
    await unchanged(async () => {
      for (const id of [...Object.values(ledger.hostPages), usage.hostPage!]) {
        expect(await status('owner', 'PUT', page(spell(id), '/visibility'), {visibility: 'public'})).toBe(403);
        expect(await status('owner', 'DELETE', page(spell(id)))).toBe(403);
        expect(await status('owner', 'POST', '/api/pages', {id: spell(id), name: 'Saved over', data: emptyPageSnapshot()})).toBe(403);
      }
      expect(await status('owner', 'PUT', page(ordinary.pageId, '/move'), {parentId: spell(ledger.hostPages.accounts), orderedIds: [ordinary.pageId]})).toBe(403);
      for (const id of [ledger.postings, usage.databaseId!]) {
        expect(await status('owner', 'DELETE', database(spell(id)))).toBe(403);
        expect(await status('owner', 'PATCH', database(spell(id)), {name: 'Renamed'})).toBe(403);
      }
      const guest = await send('guest', 'GET', row(spell(ledger.transactions)));
      expect(guest.status).toBe(404);
      expect(await guest.text()).not.toContain('A private sale');
    });
  });

  it('keeps somebody the ledger is shared with to its own rules', async () => {
    await unchanged(async () => {
      expect(await status('friend', 'POST', row(spell(ledger.accounts)), {name: 'Added'})).toBe(403);
      expect(await status('friend', 'PUT', `${row(spell(ledger.accounts))}/order`, {orderedIds: [spell(account)]})).toBe(403);
    });
  });

  it('keeps an import off them, and brings in the rest', async () => {
    const now = new Date().toISOString();
    const entry = (id: unknown, more = {}) => ({id, name: `Imported ${randomUUID()}`, data: emptyPageSnapshot(), properties: {}, parentId: null, databaseId: null, visibility: 'public', createdAt: now, updatedAt: now, ...more});
    const [kept, added] = [randomUUID(), randomUUID()];
    const pages = [
      ...[ledger.hostPages.accounts, posting, usage.hostPage!, usageRow].map((id) => entry(spell(id))),
      ...[ledger.accounts, usage.databaseId!].flatMap((id) => [entry(randomUUID(), {databaseId: spell(id)}), entry(randomUUID(), {databaseId: [spell(id)]})]),
      entry(randomUUID(), {parentId: spell(ledger.hostPages.accounts)}),
      entry(randomUUID(), {parentId: spell(posting)}),
    ];
    const databases = [
      ...[ledger.postings, usage.databaseId!].map((id) => ({id: spell(id), pageId: ordinary.pageId, name: 'Moved', schema: {properties: [], views: []}})),
      {id: randomUUID(), pageId: spell(posting), name: 'On a posting', schema: {properties: [], views: []}},
    ];
    await unchanged(async () => {
      for (const mode of ['overwrite', 'copy']) {
        const only = mode === 'overwrite' ? kept : added;
        const answer = await json('owner', 'POST', API.importLibrary, {mode, version: 2, pages: [...pages, entry(only)], databases});
        expect(Object.keys(answer.idMap ?? answer), JSON.stringify(answer)).toEqual([only]);
        expect(await store.getPage(answer.idMap[only])).not.toBeNull();
      }
      // A list of one id is that id to the database.
      for (const id of [ledger.hostPages.accounts, posting, usage.hostPage!, usageRow]) {
        const answer = await json('owner', 'POST', API.importLibrary, {mode: 'overwrite', version: 2, pages: [entry([spell(id)])], databases: []});
        expect(answer.idMap).toEqual({});
      }
    });
  });

  it('writes sharing the ledger in its log', async () => {
    const shares = async () => (await db.query<{entity_ids: unknown; payload: {kind: string; pageId: string; email: string}}>(
      'SELECT entity_ids, payload FROM ledger_audit WHERE action = $1 ORDER BY seq DESC LIMIT 2', ['ledger.acl'])).map(({entity_ids, payload}) => [entity_ids, payload.kind, payload.pageId, payload.email]);
    const [id, email] = [ledger.hostPages.accounts, `${randomUUID()}@example.com`];
    expect(await status('owner', 'POST', page(spell(id), '/acl'), {invitee: email, level: 'read'})).toBe(201);
    expect(await status('owner', 'DELETE', page(spell(id), `/acl?email=${encodeURIComponent(email)}`))).toBe(204);
    expect(await shares()).toEqual([[[id], 'revoke', id, email], [[id], 'grant', id, email]]);
    expect(await status('owner', 'POST', page(spell(usage.hostPage!), '/acl'), {invitee: email, level: 'read'})).toBe(403);
    expect((await store.verifyLedger()).findings).toEqual([]);
  });

  it('publishes no form on them', async () => {
    const form = (id: string) => database(spell(id), '/views/form/capability');
    for (const id of [ledger.accounts, usage.databaseId!]) {
      expect(await status('owner', 'POST', form(id))).toBe(403);
      expect(await store.getDatabaseFormCapabilityHash(id, 'form')).toBeNull();
    }
    expect(await status('owner', 'POST', form(ordinary.databaseId))).toBe(201);
    expect(await status('owner', 'DELETE', form(ordinary.databaseId))).toBe(204);
  });

  it('leaves an ordinary page alone', async () => {
    const {id} = await store.upsertPage({name: `Mine ${randomUUID()}`, data: emptyPageSnapshot()});
    expect(await status('owner', 'PATCH', page(spell(id)), {name: `Renamed ${id}`})).toBe(200);
    expect(await status('owner', 'PUT', page(spell(id), '/visibility'), {visibility: 'public'})).toBeLessThan(300);
    expect(await status('owner', 'POST', row(spell(ordinary.databaseId)), {name: 'A row'})).toBe(201);
    expect(await status('owner', 'DELETE', page(spell(id)))).toBeLessThan(300);
  });

  it('is the id that is stored', () => {
    const id = randomUUID();
    expect(storedId(spell(id))).toBe(id);
    expect(new StoredIds(spell(id), null).has(id)).toBe(true);
    expect(new StoredIds(id).has(spell(id))).toBe(true);
    expect(new StoredIds(id).has(spell(randomUUID()))).toBe(false);
  });
});

it('takes nothing else for an id', () => {
  const ids = new StoredIds(null, undefined, randomUUID());
  for (const other of [null, undefined, '', 'null', 'undefined', 'not an id', 7, {}]) expect(ids.has(other)).toBe(false);
});
