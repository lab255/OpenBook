import dns from 'node:dns/promises';
import http, {createServer, type Server} from 'node:http';
import {syncBuiltinESMExports} from 'node:module';
import type {AddressInfo} from 'node:net';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  FORWARDED_HEADER, mintIdentityKeypair, signIdentity, WEB_PAGE_LIMITS,
  type AgentTokenMeta, type AgentTokenScope, type AgentWebLog, type IdentityKeypair,
} from '@book.dev/sdk';
import {AGENT_API_SETTING_KEY, generateAgentToken} from './agentTokens';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';
import {PageStore} from './store';

/*
 * An app that reaches the library over the internet may save web pages only when the owner
 * turned that on for its token. What counts is what a site gets to see, so these tests count
 * the requests that reach one.
 */
const ISS = 'https://account.book.pub', OWNER = `${ISS}#owner`;
const SITE = 'http://93.184.216.34'; // public, and in these tests the server below
const ARTICLE = `<html><head><title>Moss</title></head><body><article><h1>Moss</h1>${'<p>Enough words about moss to count as an article, one paragraph after another.</p>'.repeat(8)}
  <img src="/one.png"><img src="/two.png"></article></body></html>`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xqg9WQAAAABJRU5ErkJggg==', 'base64');

let db: PgliteDb, store: PageStore, app: ReturnType<typeof createApp>, keys: IdentityKeypair, site: Server;
/** What reached the site. */
let requests: string[] = [];
/** What the site answers with. */
let article = ARTICLE;
/** Where `/moved` leads, if not to `/moss`. */
let location: string | undefined;
/** What happens at the site before it answers. */
let onRequest: (path: string) => unknown = () => undefined;
/** What happens while the name `slow.test` is being looked up. */
let onLookup: () => unknown = () => undefined;

type Token = {bearer: string; meta: AgentTokenMeta};
const mint = async ({scope = 'write', remote = true, expiresAt = null}: {scope?: AgentTokenScope; remote?: boolean; expiresAt?: Date | null} = {}): Promise<Token> => {
  const {token, hash, preview} = generateAgentToken();
  return {bearer: token, meta: await store.createAgentToken({
    name: 'Claude', tokenHash: hash, preview, subject: OWNER, issuer: ISS, scope, createdBy: 'test', expiresAt, remoteOk: remote})};
};
const person = async (sub: string): Promise<Record<string, string>> => {
  const now = Math.floor(Date.now() / 1000);
  return {[IDENTITY_HEADER]: await signIdentity(keys.privateKey, {iss: ISS, sub, name: sub, iat: now - 30, exp: now + 3600, jti: `jti-${sub}`}, keys.publicJwk.kid)};
};
const ask = async (headers: Record<string, string>, method: string, path = '', body?: unknown) => app.request(`/api/agent-tokens${path}`, {
  method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
const turn = async (on: boolean, token: Token) => {
  const answer = await ask(await person('owner'), 'PATCH', `/${token.meta.id}`, {webPages: on});
  expect(answer.status).toBe(200);
  expect(await answer.json()).toMatchObject({id: token.meta.id, webPages: on});
};
const log = async (query = ''): Promise<AgentWebLog> => (await ask(await person('owner'), 'GET', `/web-pages${query}`)).json() as Promise<AgentWebLog>;

/** Ask for a page as the app does, over the internet unless said otherwise. */
const save = async ({bearer}: Token, url = `${SITE}/moss`, {forwarded = true, input = {}, headers = {}} = {}): Promise<string> => {
  const answer = await app.request('/api/mcp', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${bearer}`, ...(forwarded ? {[FORWARDED_HEADER]: '1'} : {}), ...headers},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'save_web_page', arguments: {url, ...input}}}),
  });
  const {result, error} = await answer.json() as {result?: {content: Array<{text: string}>}; error?: unknown};
  return result?.content[0].text ?? JSON.stringify(error);
};
const pages = async () => (await store.listPages()).map(({name}) => name);

beforeAll(async () => {
  site = createServer((request, response) => {
    void (async (): Promise<unknown> => {
      requests.push(request.url!);
      await onRequest(request.url!);
      if (request.url!.startsWith('/moved')) return response.writeHead(302, {Location: location ?? `/moss${request.url!.slice(6)}`}).end();
      if (request.url!.endsWith('.png')) return response.writeHead(200, {'Content-Type': 'image/png'}).end(PNG);
      return response.writeHead(200, {'Content-Type': 'text/html'}).end(article);
    })();
  });
  await new Promise<void>((resolve) => { site.listen(0, '127.0.0.1', resolve); });
  const {port} = site.address() as AddressInfo, request = http.request;
  vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions) => request({...options, host: '127.0.0.1', port})) as typeof http.request);
  vi.spyOn(dns, 'lookup').mockImplementation((async (name: string) => {
    if (name !== 'slow.test') throw new Error('ENOTFOUND');
    await onLookup();
    return [{address: '93.184.216.34', family: 4}];
  }) as never);
  syncBuiltinESMExports();
  keys = await mintIdentityKeypair('k1');
});
afterAll(() => { vi.restoreAllMocks(); syncBuiltinESMExports(); site.close(); });
beforeEach(async () => {
  requests = []; article = ARTICLE; location = undefined; onRequest = () => undefined; onLookup = () => undefined;
  db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate();
  await store.updateInstanceConfig({ownerSubject: OWNER, agentEdits: 'direct'});
  await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true, remote: true});
  await store.addMember({subject: `${ISS}#admin`, role: 'admin', status: 'active'});
  await store.addMember({subject: `${ISS}#member`, role: 'viewer', status: 'active'});
  app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store, accountKeys({keys: [keys.publicJwk]}))});
});
afterEach(async () => { vi.unstubAllEnvs(); await db.close(); });

describe('turning it on', () => {
  it('is off for a token until the owner turns it on, and only for that one', async () => {
    const token = await mint(), other = await mint();
    expect(await save(token)).toMatch(/Saving web pages is off for this app\. The owner of the library can turn it on/);
    expect(requests).toEqual([]);
    await turn(true, token);
    expect(await save(token)).toContain('Moss');
    expect(requests).toEqual(['/moss', '/one.png', '/two.png']);
    expect(await pages()).toEqual(['Moss']);
    expect(await save(other)).toMatch(/is off for this app/);
    expect(requests).toHaveLength(3);
  });

  it('is off for tokens from before', async () => {
    await db.query('ALTER TABLE agent_tokens DROP COLUMN web_pages');
    expect(await db.query('DELETE FROM _migrations WHERE name LIKE \'%_agent_token_web_pages\' RETURNING name')).toHaveLength(1);
    const {token, hash} = generateAgentToken();
    await db.query('INSERT INTO agent_tokens (id, name, token_hash, preview, subject, issuer, scope, created_by, remote_ok) VALUES (gen_random_uuid(), \'Old\', $1, \'\', $2, $3, \'write\', \'\', TRUE)', [hash, OWNER, ISS]);
    await store.migrate();
    const [meta] = await store.listAgentTokens();
    expect(meta.webPages).toBe(false);
    expect(await save({bearer: token, meta})).toMatch(/is off for this app/);
    expect(requests).toEqual([]);
  });

  it('is for the owner and admins, never for a token', async () => {
    const token = await mint();
    const agent = {Authorization: `Bearer ${token.bearer}`};
    for (const headers of [{}, await person('member'), await person('stranger'), agent, {...agent, [FORWARDED_HEADER]: '1'}]) {
      expect((await ask(headers, 'PATCH', `/${token.meta.id}`, {webPages: true})).status).toBe(403);
      expect((await ask(headers, 'GET', '/web-pages')).status).toBe(403);
    }
    expect((await store.listAgentTokens())[0].webPages).toBe(false);
    expect((await ask(await person('admin'), 'PATCH', `/${token.meta.id}`, {webPages: true})).status).toBe(200);
  });

  it('needs to be said exactly', async () => {
    const token = await mint(), owner = await person('owner');
    for (const body of [{}, null, [], 'true', {webPages: 'true'}, {webPages: 1}, {webPages: null}, {webPages: true, name: 'x'}]) {
      expect((await ask(owner, 'PATCH', `/${token.meta.id}`, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await store.listAgentTokens())[0].webPages).toBe(false);
  });

  it('is refused for a token that can’t have it, and for one that isn’t there', async () => {
    const owner = await person('owner'), on = {webPages: true};
    const revoked = await mint();
    await store.revokeAgentToken(revoked.meta.id);
    for (const [token, status] of [[await mint({scope: 'read'}), 409], [await mint({remote: false}), 409], [await mint({expiresAt: new Date(Date.now() - 1000)}), 409], [revoked, 404]] as const) {
      expect((await ask(owner, 'PATCH', `/${token.meta.id}`, on)).status).toBe(status);
    }
    for (const id of ['nothing', '00000000-0000-4000-8000-000000000000']) expect((await ask(owner, 'PATCH', `/${id}`, on)).status).toBe(404);
    expect((await store.listAgentTokens()).every(({webPages}) => webPages === false)).toBe(true);
    expect((await log()).entries).toEqual([]);
  });

  it('is not implied by a new token or by access over the internet, and the answers say so', async () => {
    const owner = await person('owner'), input = {name: 'Claude', scope: 'write', remote: true};
    const refused = await ask(owner, 'POST', '', {...input, webPages: true});
    expect([refused.status, await refused.json()]).toEqual([400, {error: 'webPages is off for a new token; turn it on afterwards'}]);
    const {meta} = await (await ask(owner, 'POST', '', input)).json() as {meta: AgentTokenMeta};
    expect(meta).toMatchObject({remote: true, webPages: false});
    await ask(owner, 'PATCH', `/${meta.id}`, {webPages: true});
    // The library's own setting neither changes it nor hides it.
    await ask(owner, 'PUT', '', {enabled: true, remote: false});
    expect(await (await ask(owner, 'GET')).json()).toMatchObject({webPages: true, tokens: [{id: meta.id, webPages: true}]});
  });
});

describe('what it takes for a request', () => {
  it('is the stored token, whatever the call says', async () => {
    const token = await mint();
    expect(await save(token, undefined, {input: {webPages: true, remote: false}, headers: {'X-OpenBook-Web-Pages': '1', 'X-OpenBook-Agent-Token': 'local'}})).toMatch(/off for this app|unrecognized/i);
    expect(await save(token, undefined, {forwarded: false})).toMatch(/is off for this app/);
    vi.stubEnv('OPENBOOK_REQUIRE_REMOTE_FLAG', '1');
    expect(await save(token, undefined, {forwarded: false})).toMatch(/is off for this app/);
    expect(requests).toEqual([]);
  });

  it('comes on top of the other rules', async () => {
    const token = await mint();
    await turn(true, token);
    // Remote access off, asked from this network with the same token.
    await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true, remote: false});
    expect(await save(token, undefined, {forwarded: false})).toMatch(/not open to agents over the internet/);
    await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true, remote: true});
    await db.query('UPDATE agent_tokens SET scope = \'read\'');
    expect(await save(token)).toMatch(/needs write access/);
    await db.query('UPDATE agent_tokens SET scope = \'write\', subject = $1', [`${ISS}#stranger`]);
    await store.updateInstanceConfig({defaultVisibility: 'restricted'});
    expect(await save(token)).toMatch(/may not add anything there/);
    expect(requests).toEqual([]);
  });

  it('loses to the switch of whoever runs the server', async () => {
    const token = await mint(), owner = await person('owner');
    await turn(true, token);
    vi.stubEnv('OPENBOOK_SAVE_WEB_PAGE', '0');
    expect(await save(token)).toContain('OPENBOOK_SAVE_WEB_PAGE');
    expect(requests).toEqual([]);
    expect(await (await ask(owner, 'GET')).json()).toMatchObject({webPages: false, tokens: [{webPages: true}]});
    expect((await ask(owner, 'PATCH', `/${token.meta.id}`, {webPages: true})).status).toBe(409);
    await turn(false, token);
  });
});

describe('turning it off', () => {
  /** Takes the library off the web, or puts it back, on the device that holds it. */
  const webAddress = async (off: boolean) => expect((await app.request('/api/instance', {
    method: 'PUT', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...await person('owner')}, body: JSON.stringify({webAddressOff: off})})).status).toBe(200);
  const ways: Array<[string, (token: Token) => Promise<unknown>]> = [
    ['the switch', (token) => turn(false, token)],
    ['revoking the token', (token) => store.revokeAgentToken(token.meta.id)],
    ['remote access', () => store.setSetting(AGENT_API_SETTING_KEY, {enabled: true, remote: false})],
    ['the web address', () => webAddress(true)],
    ['agents altogether', () => store.setSetting(AGENT_API_SETTING_KEY, {enabled: false, remote: true})],
  ];
  it.each(ways)('stops a running save: no more requests, and nothing is stored (%s)', async (_, off) => {
    const token = await mint();
    await turn(true, token);
    onRequest = () => off(token);
    await save(token);
    await save(token);
    expect(requests).toEqual(['/moss']);
    expect(await pages()).toEqual([]);
  });

  it.each(ways)('stops it while the name of the site is being looked up (%s)', async (_, off) => {
    const token = await mint();
    await turn(true, token);
    expect(await save(token, 'http://slow.test/moss')).toContain('Moss');
    expect(requests).toContain('/moss');
    requests = [];
    onLookup = () => off(token);
    await save(token, 'http://slow.test/other?d=words');
    expect(requests).toEqual([]);
    expect(await pages()).toEqual(['Moss']);
  });

  it('goes on for an app that isn’t connected over the web, when the library is taken off it', async () => {
    const token = await mint();
    await turn(true, token);
    onLookup = () => webAddress(true);
    expect(await save(token, 'http://slow.test/moss', {forwarded: false})).toContain('Moss');
    expect(await pages()).toEqual(['Moss']);
    expect(await db.query('SELECT 1 FROM assets')).toHaveLength(1);
  });

  it('keeps no picture once the library is off the web', async () => {
    const token = await mint();
    await turn(true, token);
    onRequest = (path) => path.endsWith('.png') && webAddress(true);
    await save(token);
    expect(await pages()).toEqual(['Moss']);
    expect(await db.query('SELECT 1 FROM assets')).toEqual([]);
    await webAddress(false);
    onRequest = () => undefined;
    expect(await save(token, `${SITE}/other`)).toContain('Moss');
  });

  it('keeps no picture whose site was still being looked up', async () => {
    const token = await mint();
    await turn(true, token);
    article = ARTICLE.replaceAll('src="/', 'src="http://slow.test/');
    onLookup = () => turn(false, token);
    expect(await save(token)).toMatch(/copying them was stopped/);
    expect(requests).toEqual(['/moss']);
  });

  it('stops it at a redirect, and between pictures', async () => {
    const token = await mint();
    await turn(true, token);
    onRequest = () => turn(false, token);
    await save(token, `${SITE}/moved`);
    expect(requests).toEqual(['/moved']);
    await turn(true, token);
    onRequest = (path) => path.endsWith('.png') && turn(false, token);
    const answer = await save(token);
    // Two pictures may be on their way at once. None of them is kept.
    expect(requests.slice(0, 2)).toEqual(['/moved', '/moss']);
    expect(answer).toMatch(/copying them was stopped/);
    expect(await db.query('SELECT 1 FROM assets')).toEqual([]);
  });
});

describe('the list of addresses', () => {
  it('has each one, with its token, before it is requested', async () => {
    const token = await mint();
    await turn(true, token);
    const known: string[][] = [];
    onRequest = async (path) => { if (!path.endsWith('.png')) known.push((await log()).entries.map(({kind, address}) => `${kind} ${address}`)); };
    await save(token, `${SITE}/moved?d=words`);
    const asked = `address ${SITE}/moved?d=words`, redirect = `redirect ${SITE}/moss?d=words`;
    expect(known).toEqual([[asked, 'on '], [redirect, asked, 'on ']]);
    const {entries, more} = await log();
    expect(more).toBe(false);
    expect(entries.map(({tokenId, tokenName, by}) => [tokenId, tokenName, by])).toEqual([[token.meta.id, 'Claude', ''], [token.meta.id, 'Claude', ''], [token.meta.id, 'Claude', 'owner']]);
  });

  it('keeps what was asked for and failed, and also what tokens without internet access ask for', async () => {
    const local = await mint({remote: false});
    expect(await save(local, 'http://127.0.0.1/?d=private+words', {forwarded: false})).toMatch(/not a public web site/);
    expect((await log()).entries).toMatchObject([{kind: 'address', address: 'http://127.0.0.1/?d=private+words', tokenId: local.meta.id}]);
  });

  it('says when an address was cut', async () => {
    const token = await mint();
    await turn(true, token);
    const long = `/moss?d=${'word+'.repeat(500)}`;
    article = '';
    location = long;
    await save(token, `${SITE}/moved`);
    const [redirect, asked] = (await log()).entries;
    expect(redirect).toMatchObject({kind: 'redirect', cut: true, address: `${SITE}${long}`.slice(0, 2000) + '…'});
    expect(asked).not.toHaveProperty('cut');
  });

  it('is needed: when it can’t be written, nothing is requested', async () => {
    const token = await mint();
    await turn(true, token);
    await db.query('ALTER TABLE edit_log RENAME TO away');
    expect(await save(token)).toMatch(/could not be written to the log, so it was not requested/);
    await db.query('ALTER TABLE away RENAME TO edit_log');
    expect(requests).toEqual([]);
  });

  it('has the changes to the switch, and comes in parts', async () => {
    const token = await mint();
    await turn(true, token); await turn(true, token); await turn(false, token);
    for (let at = 0; at < 3; at += 1) await db.query('INSERT INTO edit_log (id, author_subject, verified_via, kind, summary, assertion_kid) VALUES (gen_random_uuid(), \'\', \'pat\', \'agent.web\', $1, $2)', [`${SITE}/${at}`, token.meta.id]);
    await store.logEdit({pageId: null, author: {kind: 'guest', subject: '', issuer: '', name: '', verifiedVia: 'guest'} as never, kind: 'agent.mint', summary: 'something else'});
    const all = (await log()).entries;
    expect(all.map(({kind}) => kind)).toEqual(['address', 'address', 'address', 'off', 'on']);
    const first = await log('?limit=2'), second = await log(`?limit=2&before=${first.entries[1].id}`), third = await log(`?limit=2&before=${second.entries[1].id}`);
    expect([first.more, second.more, third.more]).toEqual([true, true, false]);
    expect([...first.entries, ...second.entries, ...third.entries]).toEqual(all);
    expect(await log('?before=nothing')).toEqual({entries: [], more: false});
  });
});

describe('the limits', () => {
  const fill = (token: Token, count: number, ago: string) => db.query(
    `INSERT INTO edit_log (id, author_subject, verified_via, kind, assertion_kid, created_at) SELECT gen_random_uuid(), '', 'pat', 'agent.web', $1, now() - interval '${ago}' FROM generate_series(1, ${count})`, [token.meta.id]);

  it('hold for each token, and for several requests at once', async () => {
    const token = await mint(), other = await mint();
    await turn(true, token); await turn(true, other);
    await fill(token, WEB_PAGE_LIMITS.hour - 1, '10 minutes');
    const answers = await Promise.all([save(token, `${SITE}/moved`), save(token, `${SITE}/moved`), save(token, `${SITE}/moved`)]);
    expect(answers.filter((answer) => answer.includes(`asked for ${WEB_PAGE_LIMITS.hour} web pages in the last hour`))).toHaveLength(2);
    // The one that was let through also got to where it was redirected.
    expect(requests.filter((path) => !path.endsWith('.png'))).toEqual(['/moved', '/moss']);
    await save(other);
    expect(requests.filter((path) => path === '/moss')).toHaveLength(2);
  });

  it('hold for a day', async () => {
    const token = await mint();
    await turn(true, token);
    await fill(token, WEB_PAGE_LIMITS.day, '2 hours');
    expect(await save(token)).toContain(`asked for ${WEB_PAGE_LIMITS.day} web pages in the last 24 hours`);
    expect(requests).toEqual([]);
    await db.query('UPDATE edit_log SET created_at = created_at - interval \'1 day\'');
    expect(await save(token)).toContain('Moss');
  });
});
