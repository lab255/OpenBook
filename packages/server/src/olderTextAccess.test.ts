import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import * as Y from 'yjs';
import {
  emptyPageSnapshot, mintIdentityKeypair, signIdentity,
  type AgentTokenScope, type DatabaseRow, type IdentityKeypair, type PageSnapshot, type Principal, type StoredEdit, type StoredPage,
} from '@book.dev/sdk';
import {convertLegacyPage, createSeededDoc, encodeSnapshot} from '@book.dev/ui/verification';
import {canEditPage, streamGates} from './access';
import {AGENT_API_SETTING_KEY, generateAgentToken} from './agentTokens';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {documentOnly} from './pageContent';
import {IDENTITY_HEADER} from './principal';
import {PageStore} from './store';

/*
 * A page may hold text in the old format beside a document that doesn't show it. Only those who
 * can edit the page get to see that text, whichever way they ask.
 */
const ISS = 'https://account.book.pub', OWNER = `${ISS}#owner`;
const TEXT = 'Older words';
const doc = (...texts: string[]): Y.Doc => {
  const made = new Y.Doc();
  made.getArray('blocks').push(texts.map((text) => new Y.Map<unknown>([['id', `b-${text}`], ['type', 'paragraph'], ['text', new Y.Text(text)]])));
  return made;
};
const OLD = {...emptyPageSnapshot(), values: [['cell', TEXT]], names: [[TEXT, 'cell']],
  editorjs: {blocks: [{id: 'o1', type: 'paragraph', data: {text: TEXT}}]}} as unknown as PageSnapshot;
/** The older text beside a document without it. */
const hidden = (text = 'Accepted'): PageSnapshot => ({...OLD, editor: 'blocks', blockdoc: encodeSnapshot(doc(text))});
/** What an editor saves: the older text is gone. */
const edited = (text: string): PageSnapshot => ({...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeSnapshot(doc(text)),
  editorjs: {blocks: [{id: `b-${text}`, type: 'paragraph', data: {text}}]}});

let db: PgliteDb, store: PageStore, hub: PageHub, app: ReturnType<typeof createApp>, keys: IdentityKeypair, page: StoredPage;
type Caller = {headers: Record<string, string>; principal: Principal; scope?: AgentTokenScope};
const callers: Record<string, Caller> = {};

const person = async (sub: string): Promise<Caller> => {
  const now = Math.floor(Date.now() / 1000);
  const jws = await signIdentity(keys.privateKey, {iss: ISS, sub, name: sub, iat: now - 30, exp: now + 3600, jti: `jti-${sub}`}, keys.publicJwk.kid);
  return {headers: {[IDENTITY_HEADER]: jws}, principal: {kind: 'user', subject: `${ISS}#${sub}`, issuer: ISS, name: sub, verifiedVia: 'jws'}};
};
const agent = async (scope: AgentTokenScope): Promise<Caller> => {
  const {token, hash, preview} = generateAgentToken();
  await store.createAgentToken({name: scope, tokenHash: hash, preview, subject: OWNER, issuer: ISS, scope, createdBy: 'test', expiresAt: null});
  return {headers: {Authorization: `Bearer ${token}`}, principal: {kind: 'user', subject: OWNER, issuer: ISS, name: scope, verifiedVia: 'pat'}, scope};
};
const save = async (data: PageSnapshot, id = page.id) => { page = await store.upsertPage({id, name: 'Old', data}); };
const later = () => db.query('UPDATE page_versions SET created_at = created_at - interval \'2 minutes\' WHERE page_id = $1', [page.id]);
const versionIds = async () => (await db.query<{id: string}>('SELECT id FROM page_versions WHERE page_id = $1 ORDER BY created_at DESC', [page.id])).map(({id}) => id);
const ask = (caller: Caller, path = '', init: RequestInit = {}) => app.request(`/api/pages/${page.id}${path}`, {
  ...init, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...caller.headers}});

/** The names of the answers that have the older text in them. */
async function whereSeen(caller: Caller): Promise<string[]> {
  const seen: string[] = [];
  const note = (what: string, answer: unknown) => { if (JSON.stringify(answer).includes(TEXT)) seen.push(what); };
  note('page', await (await ask(caller)).json());
  for (const [index, id] of (await versionIds()).entries()) note(`version ${index}`, await (await ask(caller, `/versions/${id}`)).json());
  const gates = streamGates(store, caller.principal, undefined, caller.scope);
  const stored = (await store.getPage(page.id))!;
  note('live', await gates.live({type: 'page', page: stored}));
  note('page events', await gates.page({type: 'page', page: stored}));
  const reader = (await ask(caller, '/stream')).body!.getReader();
  note('stream', new TextDecoder().decode((await reader.read()).value));
  await reader.cancel();
  return seen;
}

beforeAll(async () => {
  db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate();
  keys = await mintIdentityKeypair('k1');
  await store.updateInstanceConfig({ownerSubject: OWNER, agentEdits: 'direct'});
  await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true});
  await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
  hub = new PageHub();
  app = createApp(store, undefined, hub, {identity: new IdentityService(store, accountKeys({keys: [keys.publicJwk]}))});
  callers.guest = {headers: {}, principal: {kind: 'guest', subject: 'guest', issuer: '', name: 'Guest', verifiedVia: 'guest'} as unknown as Principal};
  for (const name of ['stranger', 'viewer', 'reader', 'editor', 'owner']) callers[name] = await person(name);
  callers.readingAgent = await agent('read');
  callers.writingAgent = await agent('write');
});
afterAll(async () => { await db.close(); });
beforeEach(async () => {
  page = await store.upsertPage({name: 'Old', data: hidden()});
  await store.setPageVisibility(page.id, 'public');
  await store.setPageAcl(page.id, {subject: `${ISS}#reader`, issuer: ISS, level: 'read'});
  await store.setPageAcl(page.id, {subject: `${ISS}#editor`, issuer: ISS, level: 'write'});
});

const READERS = ['guest', 'stranger', 'viewer', 'reader', 'readingAgent'], EDITORS = ['editor', 'owner', 'writingAgent'];

describe('older text that the document doesn’t show', () => {
  it.each(READERS)('doesn’t reach somebody who can’t edit the page (%s)', async (name) => {
    await save(hidden('Second')); // the first state is a version now
    await later();
    await save(edited('Third')); // and this one, which is kept
    await later();
    await save(hidden('Fourth')); // it is on the page again
    expect((await versionIds()).length).toBe(3);
    expect(await whereSeen(callers[name])).toEqual([]);
    const answer = await (await ask(callers[name])).json() as StoredPage;
    expect(JSON.stringify(answer.data.blockdoc)).toContain('Fourth');
    expect(answer).toMatchObject({rev: page.rev, name: 'Old', data: {editor: 'blocks', editorjs: {blocks: []}, values: [], names: []}});
  });

  it.each(EDITORS)('stays there for whoever can edit it (%s)', async (name) => {
    await save(hidden('Second'));
    expect(await whereSeen(callers[name])).toEqual(['page', 'version 0', 'live', 'page events', 'stream']);
  });

  it('doesn’t reach an agent that may only suggest changes, nor does the version that is kept for it', async () => {
    await save(edited('Second'));
    const [kept] = await versionIds();
    const listed = async () => (await (await ask(callers.writingAgent, '/versions')).json() as Array<{id: string}>).map(({id}) => id);
    expect(await listed()).toEqual([kept]);
    await store.setPageAgentEdits(page.id, 'suggest');
    expect(await listed()).toEqual([]);
    expect((await ask(callers.writingAgent, `/versions/${kept}`)).status).toBe(404);
    await save(hidden('Third'));
    expect(await whereSeen(callers.writingAgent)).toEqual([]);
    expect(await whereSeen(callers.owner)).toContain('page');
  });

  it('follows a change of access on an open connection', async () => {
    const gates = streamGates(store, callers.editor.principal);
    const event = async () => JSON.stringify(await gates.page({type: 'page', page}));
    expect(await event()).toContain(TEXT);
    await store.setPageAcl(page.id, {subject: `${ISS}#editor`, issuer: ISS, level: 'read'});
    expect(await event()).not.toContain(TEXT);

    const agentGates = streamGates(store, callers.writingAgent.principal, undefined, 'write');
    const agentEvent = async () => JSON.stringify(await agentGates.live({type: 'page', page}));
    expect(await agentEvent()).toContain(TEXT);
    await store.setPageAgentEdits(page.id, 'suggest');
    expect(await agentEvent()).not.toContain(TEXT);
  });

  it('stays out of reach after a kept version is restored and the page is saved again', async () => {
    await save(edited('Second'));
    const [kept] = await versionIds();
    await later();
    // Only the first step of the app, and all that an older app does.
    expect((await ask(callers.owner, `/versions/${kept}/restore`, {method: 'POST'})).status).toBe(200);
    page = (await store.getPage(page.id))!;
    expect(JSON.stringify(page.data)).toContain(TEXT);
    for (const next of ['Third', 'Fourth']) {
      expect(await whereSeen(callers.guest)).toEqual([]);
      expect(await whereSeen(callers.viewer)).toEqual([]);
      await later();
      await save(edited(next));
    }
    expect((await db.query('SELECT 1 FROM page_versions WHERE page_id = $1 AND data::text LIKE $2', [page.id, `%${TEXT}%`])).length).toBe(2);
    expect(await whereSeen(callers.guest)).toEqual([]);
  });

  it('makes no links: a page that only it mentions has no link from here', async () => {
    const target = await store.upsertPage({name: 'Target', data: emptyPageSnapshot()});
    const link = {editorjs: {blocks: [{id: 'o1', type: 'paragraph', data: {text: `<a data-page-id="${target.id}">Target</a>`}}]}};
    const links = async () => [(await store.listBacklinks(target.id)).length, (await store.pageGraph()).edges.filter(({to}) => to === target.id).length];
    await save({...hidden(), ...link});
    expect(await links()).toEqual([0, 0]);
    // A converted page shows the text, under other ids than the copy has until the next save.
    page = await store.upsertPage({name: 'Converted', data: {...hidden(), ...link, blockdoc: encodeSnapshot(createSeededDoc([{type: 'paragraph', text: 'Target'}]))}});
    expect(await links()).toEqual([1, 1]);
    page = await store.upsertPage({name: 'Shown', data: {...emptyPageSnapshot(), ...link}});
    expect(await links()).toEqual([2, 2]);
  });
});

describe('older inputs of a database row that its document doesn’t show', () => {
  const OLD_INPUT = {editorjs: {blocks: [{id: 'price', type: 'slider', data: {name: TEXT}}]}, values: [['price', 'Older value']], names: [[TEXT, 'price']]} as unknown as PageSnapshot;
  let database: {id: string}, row: StoredPage;
  /** The exports of the row, in the list, on opening its live updates, and in each kind of update. */
  const exportsFor = async (caller: Caller): Promise<Array<Record<string, unknown>>> => {
    const headers = {'X-OpenBook-Client': '1', ...caller.headers};
    const list = await (await app.request(`/api/databases/${database.id}/rows`, {headers})).json() as DatabaseRow[];
    const reader = (await app.request(`/api/databases/${database.id}/stream`, {headers})).body!.getReader();
    const next = async () => JSON.parse(/data: (.*)/.exec(new TextDecoder().decode((await reader.read()).value))![1]) as DatabaseRow[];
    const opening = await next();
    // What the server sends out after a change to a row.
    const rows = await store.listRows(database.id);
    const update = next();
    await new Promise((resolve) => setTimeout(resolve, 20));
    hub.publishRows(database.id, rows);
    const sent = await update;
    await reader.cancel();
    const live = await streamGates(store, caller.principal, undefined, caller.scope).live({type: 'rows', databaseId: database.id, rows});
    return [list, opening, sent, (live as {rows: DatabaseRow[]}).rows].map((answer) => {
      expect(answer).toHaveLength(1);
      return answer[0].exports;
    });
  };
  const everywhere = (exports: Record<string, unknown>) => Array<Record<string, unknown>>(4).fill(exports);
  const saveRow = (data: PageSnapshot) => store.upsertPage({id: row.id, name: 'Row', data});

  beforeEach(async () => {
    database = await store.createDatabase({pageId: page.id, name: 'Rows'});
    row = await store.createRow(database.id, {name: 'Row'}, undefined);
  });

  it.each(['guest', 'readingAgent', 'viewer', 'owner'])('are not in its columns, nor in live updates (%s)', async (name) => {
    await saveRow({...hidden(), ...OLD_INPUT});
    expect(await exportsFor(callers[name])).toEqual(everywhere({}));
    // The document's own inputs are, also beside the older ones.
    const own = {...hidden(), ...OLD_INPUT, values: [...OLD_INPUT.values, ['b-Accepted', 5]], names: [...OLD_INPUT.names, ['Mine', 'b-Accepted']]} as PageSnapshot;
    await saveRow(own);
    expect(await exportsFor(callers[name])).toEqual(everywhere({Mine: 5}));
  });

  it('are not either when the document is damaged, or is only JSON', async () => {
    const {blocks} = hidden().blockdoc as {blocks: unknown[]};
    for (const blockdoc of [{blocks, update: '%%%'}, {blocks}]) {
      await db.query('UPDATE pages SET data = $2::jsonb WHERE id = $1', [row.id, JSON.stringify({...hidden(), ...OLD_INPUT, blockdoc})]);
      expect((await store.listRows(database.id))[0].exports).toEqual({});
    }
  });

  it('are for as long as the row shows them: before there is a document, and once it is converted', async () => {
    await saveRow(OLD_INPUT);
    expect(await exportsFor(callers.guest)).toEqual(everywhere({[TEXT]: 'Older value'}));
    // The results keep their old ids until the next save.
    await saveRow({...OLD_INPUT, editor: 'blocks', blockdoc: encodeSnapshot(convertLegacyPage(row.id, OLD_INPUT))});
    expect(await exportsFor(callers.guest)).toEqual(everywhere({[TEXT]: 'Older value'}));
  });
});

describe('all that somebody who can’t edit gets otherwise', () => {
  it('is history as it was: a state from when the page showed the text', async () => {
    page = await store.upsertPage({name: 'Shown', data: OLD});
    await store.setPageVisibility(page.id, 'public');
    expect(await whereSeen(callers.guest)).toEqual(['page', 'live', 'page events', 'stream']);
    await save(hidden());
    expect(await whereSeen(callers.guest)).toEqual(['version 0']);
  });

  it('is the document, with its own results', () => {
    const blocks = [{id: 'a', type: 'group', children: [{id: 'inner', type: 'slider'}]}, null];
    const data = {...OLD, blockdoc: {blocks, update: 'x'}, values: [['cell', TEXT], ['inner', 4], null], names: [[TEXT, 'cell'], ['x', 'inner']], mtimes: [['a', 'now']]} as unknown as PageSnapshot;
    expect(documentOnly(data)).toEqual({editor: 'blocks', blockdoc: {blocks, update: 'x'}, editorjs: {blocks: []}, values: [['inner', 4]], names: [['x', 'inner']], mtimes: [['a', 'now']]});
    expect(documentOnly(OLD)).toBe(OLD);
    for (const odd of [{}, 'text', {blocks: 'text'}, {blocks: [{children: 7}]}]) {
      expect(JSON.stringify(documentOnly({...OLD, blockdoc: odd, values: 'odd', names: undefined} as unknown as PageSnapshot))).not.toContain(TEXT);
    }
  });

  it('counts an agent whose rights aren’t known as one that can’t edit', async () => {
    expect(await canEditPage(store, callers.writingAgent.principal, undefined, page.id)).toBe(false);
    expect(await canEditPage(store, callers.writingAgent.principal, 'write', page.id)).toBe(true);
  });
});

describe('the edit log of a page', () => {
  /** The details of what happened, by kind. */
  const details = async (name: string): Promise<Record<string, string[]>> => {
    const answer = await ask(callers[name], '/edits');
    expect(answer.status).toBe(200);
    const found: Record<string, string[]> = {};
    for (const {kind, summary} of (await answer.json() as StoredEdit[]).reverse()) (found[kind] ??= []).push(summary);
    return found;
  };

  it('keeps its details for people who can edit the page', async () => {
    await save(edited('Second')); // the first state is a version now
    const send = async (path: string, method: string, body?: unknown) => expect((await ask(callers.owner, path, {method, body: JSON.stringify(body)})).status).toBeLessThan(300);
    await send('', 'PATCH', {name: 'An earlier name'});
    await send('', 'PATCH', {name: 'Name'});
    await send('/acl', 'POST', {invitee: 'friend@example.com', level: 'read'});
    await send('/acl?email=friend@example.com', 'DELETE');
    const [version] = await versionIds();
    await send(`/versions/${version}/restore`, 'POST');
    const upload = await app.request(`/api/assets?pageId=${page.id}`, {method: 'POST', body: Buffer.from('iVBORw0KGgo=', 'base64'),
      headers: {...callers.owner.headers, 'X-OpenBook-Client': '1', 'Content-Type': 'image/png'}});
    const {id: image} = await upload.json() as {id: string};
    await store.logEdit({pageId: page.id, author: callers.owner.principal, kind: 'something.new', summary: 'Said by a later version'});

    const all = {
      'page.rename': ['An earlier name', 'Name'], 'acl.share': ['friend@example.com'], 'acl.unshare': ['friend@example.com'],
      'page.version.restore': [version], 'asset.upload': [image], 'something.new': ['Said by a later version'],
    };
    await expect.poll(() => details('owner')).toEqual(all);
    for (const name of EDITORS) expect(await details(name), name).toEqual(all);
    const without = Object.fromEntries(Object.entries(all).map(([kind, summaries]) => [kind, summaries.map(() => '')]));
    for (const name of READERS) expect(await details(name), name).toEqual(without);
    // An agent that may only suggest reads the page like the others who can't edit it.
    await store.setPageAgentEdits(page.id, 'suggest');
    expect(await details('writingAgent')).toEqual(without);
    expect(await details('editor')).toEqual(all);
  });

  it('still tells everybody who changed the page, and when', async () => {
    await ask(callers.owner, '', {method: 'PATCH', body: JSON.stringify({name: 'Name'})});
    const last = async (name: string) => (await (await ask(callers[name], '/edits?limit=1')).json() as StoredEdit[])[0];
    await expect.poll(async () => (await last('owner'))?.kind).toBe('page.rename');
    for (const name of READERS) expect(await last(name), name).toEqual({...await last('owner'), summary: ''});
  });
});
