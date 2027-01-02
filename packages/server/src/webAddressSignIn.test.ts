/**
 * Everyone signs in at the web address (`webAddressSignIn`): the library's own rule. It holds
 * from the moment the library has stored it, whatever a service in front of the address still
 * lets through, and until the library says otherwise.
 */
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {API, FORWARDED_HEADER, LOCAL_OWNER_HEADER, mintIdentityKeypair, signIdentity, type IdentityKeypair} from '@book.dev/sdk';
import {AGENT_API_SETTING_KEY, generateAgentToken} from './agentTokens';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';
import {PageStore} from './store';
import {WEB_ADDRESS_OFF, WEB_ADDRESS_SIGN_IN} from './webAddress';

const ISS = 'https://account.book.pub';
const HOST = 'demo-xyz.book.cloud';
const SECRET = 'machine-owner-secret';
const FORM = 'form';
const here = {[LOCAL_OWNER_HEADER]: SECRET};
const client = {'Content-Type': 'application/json', 'X-OpenBook-Client': '1'};
const TINY_PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

let store: PageStore;
let dir: string;
let seq = 0;
let kp: IdentityKeypair;
let a: ReturnType<typeof createApp>;
let at: {public: string; members: string; asset: string; database: string; capability: string; agent: string};

const person = (sub: string, aud = HOST): Promise<string> => signIdentity(kp.privateKey, {
  iss: ISS, sub, name: sub, aud, jti: `${sub}-${Math.random()}`,
  iat: Math.floor(Date.now() / 1000) - 30, exp: Math.floor(Date.now() / 1000) + 3600,
}, kp.publicJwk.kid);
const start = () => createApp(store, undefined, new PageHub(), {identity: new IdentityService(store, accountKeys({keys: [kp.publicJwk]})), localOwnerSecret: SECRET});
/** Through the web address, as the connection behind it passes a request on. */
const web = async (path: string, init: RequestInit & {as?: string; token?: string} = {}, to = a) => {
  const {as, token, ...rest} = init;
  return await to.request(path, {...rest, headers: {
    ...client, ...(rest.headers as Record<string, string> | undefined), [FORWARDED_HEADER]: '1',
    ...(as ? {[IDENTITY_HEADER]: await person(as)} : {}), ...(token ? {Authorization: `Bearer ${token}`} : {}),
  }});
};
const change = async (body: unknown, headers: Record<string, string> = here, to = a) =>
  (await to.request(API.instance, {method: 'PUT', headers: {...client, ...headers}, body: JSON.stringify(body)})).status;
const turn = async () => (await store.getInstanceConfig()).webAddressSignInTurn;
const everyoneSignsIn = async (on: boolean, to = a) => change({webAddressSignIn: on, ...(!on && {webAddressSignInTurn: await turn()})}, here, to);
const send = (body: unknown): RequestInit => ({method: 'POST', body: JSON.stringify(body)});

beforeEach(async () => {
  seq += 1;
  dir = join(tmpdir(), `ob-websignin-${process.pid}-${seq}`);
  rmSync(dir, {recursive: true, force: true});
  store = new PageStore(await PgliteDb.create(dir));
  await store.migrate();
  kp = await mintIdentityKeypair('k1');
  await store.updateInstanceConfig({
    ownerSubject: `${ISS}#owner`, audience: HOST, requireAudience: true, guestAccess: 'write',
  });
  await store.addMember({subject: `${ISS}#member`, role: 'viewer', status: 'active'});
  a = start();
  const page = async (name: string) => (await store.upsertPage({name, data: {editorjs: {blocks: []}, values: [], names: []}})).id;
  const shared = await page('shared');
  const members = await page('members');
  await store.setPageVisibility(shared, 'public');
  await store.setPageVisibility(members, 'members');
  const uploaded = await a.request(`${API.assets}?pageId=${shared}`, {method: 'POST', headers: {...client, ...here, 'Content-Type': 'image/png'}, body: TINY_PNG});
  const asset = (await uploaded.json() as {id: string}).id;
  const made = await a.request(API.databases, {method: 'POST', headers: {...client, ...here}, body: JSON.stringify({pageId: shared, name: 'answers', schema: {
    properties: [{id: 'colour', name: 'Colour', type: 'text'}],
    views: [{id: FORM, name: 'Form', type: 'form', filters: [], sorts: [], visiblePropertyIds: ['colour'], formFields: {colour: {}}, formConfig: {acceptingResponses: true}}],
  }})});
  const database = (await made.json() as {id: string}).id;
  const minted = await a.request(API.databaseFormCapability(database, FORM), {method: 'POST', headers: {...client, ...here}});
  const capability = (await minted.json() as {url: string}).url.split('capability=')[1]!;
  await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true, remote: true});
  const {token, hash, preview} = generateAgentToken();
  await store.createAgentToken({name: 'app', tokenHash: hash, preview, subject: `${ISS}#owner`, issuer: ISS, scope: 'read', createdBy: 'test', expiresAt: null, remoteOk: true});
  at = {public: shared, members, asset, database, capability, agent: token};
});

afterEach(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

/** Everything somebody can use there without signing in while the address lets visitors through. */
const visits = (): Array<[string, string, RequestInit & {token?: string}, number]> => [
  ['the pages', API.pages, {}, 200],
  ['a page', API.page(at.public), {}, 200],
  ['a file', `${API.assets}/${at.asset}`, {}, 200],
  ['rows', `${API.databases}/${at.database}/rows`, {}, 200],
  ['a form', API.databaseForm(at.database, FORM), send({capability: at.capability}), 200],
  ['a form entry', API.databaseFormSubmissions(at.database, FORM), send({capability: at.capability, fields: {colour: 'red'}, idempotencyKey: crypto.randomUUID()}), 201],
  ['comments', `${API.pages}/${at.public}/comments`, {}, 403], // for whoever may change the page
  ['a new comment', `${API.pages}/${at.public}/comments`, send({authorName: 'Somebody', body: [{text: 'hello'}]}), 201],
  ['live updates', API.live, {}, 200],
  ['a connected app', API.mcp, {...send({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 't', version: '0'}}}), headers: {Accept: 'application/json, text/event-stream'}, token: at.agent}, 200],
];

describe('while everyone signs in at the web address', () => {
  it('nothing is answered without a sign-in, on any way in', async () => {
    for (const [what, path, init, status] of visits()) {
      const res = await web(path, init);
      expect([what, res.status]).toEqual([what, status]);
      await res.body?.cancel();
    }
    const rows = (await store.listRows(at.database)).length;
    expect(await everyoneSignsIn(true)).toBe(200);
    for (const [what, path, init] of [...visits(), ['the app', '/', {}, 0], ['health', '/health', {}, 0], ['the policy', API.instance, {}, 0]] as const) {
      const res = await web(path, init);
      expect([what, res.status, await res.json()]).toEqual([what, 401, WEB_ADDRESS_SIGN_IN]);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect(await store.listRows(at.database)).toHaveLength(rows);
  });

  it('people who are signed in keep what they have, and no more', async () => {
    const opens = async (as: string) => [(await web(API.page(at.public), {as})).status, (await web(API.page(at.members), {as})).status];
    const before = [await opens('owner'), await opens('member'), await opens('somebody')];
    await everyoneSignsIn(true);
    expect([await opens('owner'), await opens('member'), await opens('somebody')]).toEqual(before);
    expect(before).toEqual([[200, 200], [200, 200], [200, 404]]);
    // A token beside a sign-in is still a connected app's.
    expect((await web(API.mcp, {...send({}), as: 'owner', token: at.agent})).status).toBe(401);
  });

  it('a sign-in that isn’t for this library doesn’t count, and says why', async () => {
    await everyoneSignsIn(true);
    const other = await a.request(API.pages, {headers: {...client, [FORWARDED_HEADER]: '1', [IDENTITY_HEADER]: await person('owner', 'other.book.cloud')}});
    expect([other.status, (await other.json() as {error: string}).error]).toEqual([401, 'identity rejected: wrong-audience']);
    expect((await a.request(API.pages, {headers: {...client, [FORWARDED_HEADER]: '1', [IDENTITY_HEADER]: 'made up'}})).status).toBe(401);
    // Nor does one in the address itself.
    expect((await web(`${API.live}?identity=${await person('owner')}`)).status).toBe(401);
  });

  it('changes nothing for requests that didn’t come through the address', async () => {
    const direct = async () => [(await a.request(API.page(at.public), {headers: client})).status, (await a.request(API.page(at.members), {headers: client})).status, (await a.request(API.pages, {headers: here})).status];
    const before = await direct();
    await everyoneSignsIn(true);
    expect(await direct()).toEqual(before);
    expect(before).toEqual([200, 404, 200]);
  });

  it('a server that starts again goes on with it, until it ends', async () => {
    await everyoneSignsIn(true);
    const again = start();
    expect((await web(API.pages, {}, again)).status).toBe(401);
    expect(await (await again.request(API.instance, {headers: here})).json()).toMatchObject({webAddressSignIn: true, webAddressOff: false});
    expect(await everyoneSignsIn(false, again)).toBe(200);
    expect((await web(API.pages, {}, again)).status).toBe(200);
  });

  it('turning the address off and on again doesn’t end it', async () => {
    await everyoneSignsIn(true);
    await change({webAddressOff: true});
    expect(await (await web(API.pages, {as: 'owner'})).json()).toEqual(WEB_ADDRESS_OFF);
    await change({webAddressOff: false});
    expect((await web(API.pages)).status).toBe(401);
    expect((await web(API.pages, {as: 'owner'})).status).toBe(200);
  });

  it('ends only for the newest choice', async () => {
    const off = (webAddressSignInTurn?: string) => change({webAddressSignIn: false, webAddressSignInTurn});
    const seen = async () => (await (await a.request(API.instance, {headers: here})).json() as {webAddressSignInTurn?: string}).webAddressSignInTurn;
    // Seen while it was off, then somebody turned it on.
    expect(await seen()).toBeUndefined();
    await everyoneSignsIn(true);
    expect(await off()).toBe(409);
    // Turned on once more, although it was on already.
    const first = await seen();
    await everyoneSignsIn(true);
    expect(await seen()).not.toBe(first);
    expect(await off(first)).toBe(409);
    expect((await web(API.pages)).status).toBe(401);
    // Other changes are no newer choice.
    const last = await seen();
    await change({guestAccess: 'read', webAddressSignInTurn: 'mine'});
    expect(await seen()).toBe(last);
    expect(await off(last)).toBe(200);
    expect([await seen(), (await web(API.pages)).status]).toEqual([undefined, 200]);
    expect(await off(first)).toBe(200); // it is off
    // Nobody makes one up.
    expect(await change({webAddressSignIn: true, webAddressSignInTurn: 'mine'})).toBe(400);
    expect(await change({webAddressSignIn: false, webAddressSignInTurn: 1})).toBe(400);
  });

  it('is only changed on this device, by its owner, and by itself', async () => {
    const jws = {[IDENTITY_HEADER]: await person('owner')};
    expect(await change({webAddressSignIn: true}, {...jws, [FORWARDED_HEADER]: '1'})).toBe(403);
    expect(await change({webAddressSignIn: true}, {})).toBe(403);
    expect(await change({webAddressSignIn: 'yes'})).toBe(400);
    expect(await change({webAddressSignIn: true, guestAccess: 'write'})).toBe(400);
    expect(await change({webAddressSignIn: true, webAddressOff: false})).toBe(400);
    expect((await store.getInstanceConfig()).webAddressSignIn).toBeUndefined();
    expect(await change({webAddressSignIn: true}, jws)).toBe(200);
    // No other change of the policy ends it.
    expect(await change({guestAccess: 'read'})).toBe(200);
    expect((await web(API.pages)).status).toBe(401);
  });
});

describe('what is already open when everyone has to sign in', () => {
  const toEnd = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> => {
    try {
      for (;;) if ((await reader.read()).done) return 'ended';
    } catch {
      return 'broken off';
    }
  };

  it('live updates end for visitors, and go on for people who are signed in and on this device', async () => {
    const live = async (res: Response) => {
      const reader = res.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      return reader;
    };
    const visitor = await live(await web(API.live));
    const page = await live(await web(`${API.pages}/${at.public}/stream`));
    const kept = [await live(await web(API.live, {as: 'member'})), await live(await a.request(API.live, {headers: here}))];
    const ended = [toEnd(visitor), toEnd(page)];
    let other = 0;
    for (const reader of kept) void toEnd(reader).then(() => {other += 1;});
    await everyoneSignsIn(true);
    expect(await Promise.all(ended)).toEqual(['broken off', 'broken off']);
    expect(other).toBe(0);
    for (const reader of kept) await reader.cancel();
  });

  it('a request on its way is answered only for somebody who is signed in', async () => {
    let go!: () => void;
    const held = new Promise<void>((resolve) => {go = resolve;});
    const list = store.listPagesFor.bind(store);
    let working = 0;
    let both!: () => void;
    const reached = new Promise<void>((resolve) => {both = resolve;});
    store.listPagesFor = async (...args) => {
      if ((working += 1) === 2) both();
      await held;
      return list(...args);
    };
    const answers = [web(API.pages), web(API.pages, {as: 'member'})];
    await reached;
    await everyoneSignsIn(true);
    go();
    const [visitor, member] = await Promise.all(answers);
    expect([visitor!.status, await visitor!.json()]).toEqual([401, WEB_ADDRESS_SIGN_IN]);
    expect(member!.status).toBe(200);
  });
});

it('holds at once behind a service that answers from a copy up to two minutes old', async () => {
  // The service in front keeps what it last read about the address and passes requests on by it.
  let now = 0;
  let scope: 'published' | 'restricted' = 'published';
  let copy: {scope: string; until: number} = {scope, until: 120_000};
  const front = async (path: string, as?: string) => {
    if (now >= copy.until) copy = {scope, until: now + 120_000};
    if (copy.scope === 'restricted' && !as) return 'sent to sign in';
    return (await web(path, {as})).status;
  };
  expect(await front(API.page(at.public))).toBe(200);
  await everyoneSignsIn(true);
  scope = 'restricted';
  for (now of [0, 1_000, 60_000, 119_999]) {
    expect([now, copy.scope, await front(API.page(at.public)), await front(API.page(at.public), 'member')]).toEqual([now, 'published', 401, 200]);
  }
  now = 120_000;
  expect([await front(API.page(at.public)), await front(API.page(at.public), 'member')]).toEqual(['sent to sign in', 200]);
});
