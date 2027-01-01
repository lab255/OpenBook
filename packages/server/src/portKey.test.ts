import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {request} from 'node:http';
import {createServer, type AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {API, CLIENT_HEADER, FORWARDED_HEADER, DOOR_CALL_HEADER, LOCAL_OWNER_HEADER, type StoredPage} from '@book.dev/sdk';
import {createPgliteDb, PgliteDb} from './db';
import {createApp} from './app';
import {PageHub} from './hub';
import {HOST_BRIDGE_HEADER, hostBridgeProof, PORT_KEY_ERROR, requireKey} from './portKey';
import {PortTakenError, startServer, type RunningServer} from './server';
import {doorCall} from './doorMark';
import {PageStore} from './store';
import {DOOR, DOOR_SECRET} from './testUtils/deviceFixture';

const SECRET = 'host-secret-for-this-run';
const CLIENT = {[CLIENT_HEADER]: '1'};
const JSON_CLIENT = {...CLIENT, 'Content-Type': 'application/json'};
const EMPTY = {editorjs: {blocks: []}, values: [], names: []};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xqg9WQAAAABJRU5ErkJggg==', 'base64');

/** One real library behind a key-only TCP port, as the desktop app opens it. */
async function library(claimed: boolean) {
  const dataDir = mkdtempSync(join(tmpdir(), 'ob-portkey-'));
  if (claimed) {
    const db = await createPgliteDb(dataDir);
    const store = new PageStore(db);
    await store.migrate();
    expect((await store.claimOwnership('https://account.example#owner')).claimed).toBe(true);
    await db.close();
  }
  const server: RunningServer = await startServer({dataDir, host: '127.0.0.1', port: 0, tcpKeyRequired: true, localOwnerSecret: SECRET});
  const call = (path: string, init: RequestInit = {}) => fetch(`${server.url}${path}`, init);
  const own = (path: string, method = 'GET', body?: unknown) =>
    call(path, {method, headers: {...JSON_CLIENT, [LOCAL_OWNER_HEADER]: SECRET}, body: body === undefined ? undefined : JSON.stringify(body)});
  const page = (await (await own(API.pages, 'POST', {name: 'Private', data: EMPTY})).json()) as StoredPage;
  const uploaded = await call(`${API.assets}?pageId=${page.id}`, {
    method: 'POST', headers: {...CLIENT, [LOCAL_OWNER_HEADER]: SECRET, 'Content-Type': 'image/png'}, body: PNG,
  });
  const asset = ((await uploaded.json()) as {id: string}).id;
  expect(uploaded.status).toBeLessThan(300);
  await own(API.agentTokens, 'PUT', {enabled: true});
  const mint = async (scope: string) => (await (await own(API.agentTokens, 'POST', {name: scope, scope})).json()) as {token: string; meta: {id: string}};
  const [read, write] = [await mint('read'), await mint('write')];
  if (claimed) {
    expect(((await (await own(API.instance)).json()) as {claimed: boolean}).claimed).toBe(true);
    expect((await own(API.pageVisibility(page.id), 'PUT', {visibility: 'public'})).status).toBeLessThan(300);
  }
  return {server, dataDir, call, own, page, asset, read, write};
}

type Library = Awaited<ReturnType<typeof library>>;
/** Requests without an agent token. */
const WAYS: Array<[string, (lib: Library) => Promise<Response>]> = [
  ['list pages', (l) => l.call(API.pages)],
  ['read a page', (l) => l.call(API.page(l.page.id), {headers: CLIENT})],
  ['create a page', (l) => l.call(API.pages, {method: 'POST', headers: JSON_CLIENT, body: JSON.stringify({name: 'Made without a key', data: EMPTY})})],
  ['delete a page', (l) => l.call(API.page(l.page.id), {method: 'DELETE', headers: CLIENT})],
  ['search', (l) => l.call('/api/ai/search', {method: 'POST', headers: JSON_CLIENT, body: JSON.stringify({query: 'Private'})})],
  ['read the library policy', (l) => l.call(API.instance)],
  ['the live stream', (l) => l.call(API.live, {headers: {Accept: 'text/event-stream'}})],
  ['the live stream with a token in the address', (l) => l.call(`${API.live}?token=${l.read.token}`, {headers: {Accept: 'text/event-stream'}})],
  ['one page\'s live stream', (l) => l.call(API.pageStream(l.page.id), {headers: {Accept: 'text/event-stream'}})],
  ['a live edit', (l) => l.call(API.pageUpdates(l.page.id), {method: 'POST', headers: JSON_CLIENT, body: '{"update":"AAA=","clientId":"1"}'})],
  ['presence', (l) => l.call(API.pageAwareness(l.page.id), {headers: CLIENT})],
  ['download a file', (l) => l.call(`${API.assets}/${l.asset}`)],
  ['upload a file', (l) => l.call(`${API.assets}?pageId=${l.page.id}`, {method: 'POST', headers: {...CLIENT, 'Content-Type': 'image/png'}, body: PNG})],
  ['MCP', (l) => l.call(API.mcp, {method: 'POST', headers: JSON_CLIENT, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'})],
  ['an address outside the API', (l) => l.call('/')],
  ['an address outside the API with a token', (l) => l.call('/anything', {headers: {Authorization: `Bearer ${l.read.token}`}})],
  ['posing as a relayed request', (l) => l.call(API.pages, {headers: {[FORWARDED_HEADER]: '1'}})],
  ['an account sign-in instead of a key', (l) => l.call(API.pages, {headers: {'X-OpenBook-Identity': 'a.b.c'}})],
  ['some other bearer value', (l) => l.call(API.pages, {headers: {Authorization: 'Bearer secret'}})],
  ['a wrong app secret', (l) => l.call(API.pages, {headers: {[LOCAL_OWNER_HEADER]: 'nope', [HOST_BRIDGE_HEADER]: 'nope'}})],
];

for (const claimed of [false, true]) {
  describe(`the desktop's local port, ${claimed ? 'library with a public page' : 'new library'}`, () => {
    let lib: Library;
    beforeAll(async () => { lib = await library(claimed); }, 30_000);
    afterAll(async () => {
      await lib?.server.close();
      if (lib) rmSync(lib.dataDir, {recursive: true, force: true});
    });

    it.each(WAYS)('needs an agent token, and says so: %s', async (_name, way) => {
      const res = await way(lib);
      const status = res.status;
      // Streams never end, so read a body only once it is known to be a refusal.
      if (status !== 401) await res.body?.cancel();
      expect(status).toBe(401);
      expect(await res.json()).toEqual(PORT_KEY_ERROR);
    });

    it('nothing got through', async () => {
      const names = ((await (await lib.own(API.pages)).json()) as Array<{name: string}>).map((page) => page.name);
      expect(names).toContain('Private');
      expect(names).not.toContain('Made without a key');
    });

    it('lets a token in, with its own limits', async () => {
      const auth = (token: string) => ({...JSON_CLIENT, Authorization: `Bearer ${token}`});
      expect((await lib.call(API.pages, {headers: auth(lib.read.token)})).status).toBe(200);
      expect((await lib.call(`${API.assets}/${lib.asset}`, {headers: auth(lib.read.token)})).status).toBe(200);
      const create = (token: string) => lib.call(API.pages, {method: 'POST', headers: auth(token), body: JSON.stringify({name: `By ${token.slice(-6)}`, data: EMPTY})});
      expect((await create(lib.read.token)).status).toBe(403);
      expect((await create(lib.write.token)).status).toBe(201);
      const tools = await lib.call(API.mcp, {
        method: 'POST',
        headers: {...auth(lib.read.token), Accept: 'application/json, text/event-stream'},
        body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'list_pages', arguments: {}}}),
      });
      expect(await tools.text()).toContain('Private');
    });

    it('refuses a made-up or revoked token rather than treating it as a guest', async () => {
      const get = (token: string) => lib.call(API.pages, {headers: {Authorization: `Bearer ${token}`}});
      expect((await get('obat_made-up')).status).toBe(401);
      const extra = (await (await lib.own(API.agentTokens, 'POST', {name: 'extra', scope: 'read'})).json()) as typeof lib.read;
      expect((await get(extra.token)).status).toBe(200);
      await lib.own(API.agentToken(extra.meta.id), 'DELETE');
      expect((await get(extra.token)).status).toBe(401);
    });

    it('lets the app itself in, as the owner', async () => {
      const info = (await (await lib.own(API.instance)).json()) as {localOwner: boolean};
      expect(info.localOwner).toBe(true);
    });

    it('answers the liveness check, and nothing about the library', async () => {
      const res = await lib.call(API.health);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('ok');
    });

    it('holds when the caller hangs up straight after sending', async () => {
      const {hostname, port} = new URL(lib.server.url);
      const body = JSON.stringify({name: 'Hung up', data: EMPTY});
      await Promise.all(Array.from({length: 10}, () => new Promise<void>((resolve) => {
        const req = request({hostname, port, method: 'POST', path: API.pages, headers: {...JSON_CLIENT, 'Content-Length': Buffer.byteLength(body)}});
        req.on('error', () => resolve());
        req.on('close', () => resolve());
        req.end(body, () => req.destroy());
      })));
      await new Promise((resolve) => setTimeout(resolve, 300));
      const names = ((await (await lib.own(API.pages)).json()) as Array<{name: string}>).map((page) => page.name);
      expect(names).not.toContain('Hung up');
    });
  });
}

describe('requests relayed by the app where it has no private socket', () => {
  const setup = async (owner: boolean) => {
    const store = new PageStore(await PgliteDb.create('memory://'));
    await store.migrate();
    const page = await store.upsertPage({name: 'Shared', data: EMPTY as never});
    const hidden = await store.upsertPage({name: 'Not shared', data: EMPTY as never});
    await store.setPageVisibility(page.id, 'public');
    if (owner) await store.claimOwnership('https://account.example#owner');
    const app = createApp(store, undefined, new PageHub(), {localOwnerSecret: SECRET});
    const fetchOnPort = requireKey(app.fetch);
    const relayed = (id: string, headers: Record<string, string>) =>
      fetchOnPort(new Request(`http://127.0.0.1${API.page(id)}`, {headers: {[FORWARDED_HEADER]: '1', ...headers}}));
    return {page, hidden, relayed};
  };

  const PROOF = hostBridgeProof(SECRET);

  it('carry the proof the app makes', () => {
    // The same pair is in the app's `ipc.rs`.
    expect(hostBridgeProof('s3cret')).toBe('6519c10ae4b74cdf8bc6215f6e767c4cff6a0159739df12bc227bbd48810c5fb');
  });

  it('reach the port with that proof, and get only what a visitor may see', async () => {
    const {page, hidden, relayed} = await setup(true);
    expect((await relayed(page.id, {})).status).toBe(401);
    expect((await relayed(page.id, {[HOST_BRIDGE_HEADER]: PROOF})).status).toBe(200);
    expect((await relayed(hidden.id, {[HOST_BRIDGE_HEADER]: PROOF})).status).toBe(404);
    // Even the owner secret grants nothing to a relayed request.
    expect((await relayed(hidden.id, {[HOST_BRIDGE_HEADER]: PROOF, [LOCAL_OWNER_HEADER]: SECRET})).status).toBe(404);
  });

  it('can\'t use the secret as the proof, or the proof as the secret', async () => {
    const {page, relayed} = await setup(true);
    expect((await relayed(page.id, {[HOST_BRIDGE_HEADER]: SECRET})).status).toBe(401);
    expect((await relayed(page.id, {[LOCAL_OWNER_HEADER]: PROOF})).status).toBe(401);
  });

  it('still pass the library\'s own checks', async () => {
    const {page, relayed} = await setup(false);
    expect((await relayed(page.id, {[HOST_BRIDGE_HEADER]: PROOF})).status).toBe(403);
  });
});

describe('servers that are not the desktop\'s local port', () => {
  it('includes the app\'s private socket on the same server', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ob-portkey-sock-'));
    const socketPath = join(dataDir, 'ob.sock');
    const server = await startServer({dataDir, socketPath, host: '127.0.0.1', port: 0, tcpKeyRequired: true});
    try {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        request({socketPath, path: API.pages}, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
      });
      expect(status).toBe(200);
      expect((await fetch(`${server.url}${API.pages}`)).status).toBe(401);
    } finally {
      await server.close();
      rmSync(dataDir, {recursive: true, force: true});
    }
  }, 30_000);

  it('the door for other computers is heard on the private socket, and then on no port', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ob-portkey-door-'));
    const socketPath = join(dataDir, 'ob.sock');
    const server = await startServer({dataDir, socketPath, host: '127.0.0.1', port: 0, doorSecret: DOOR_SECRET});
    try {
      const path = '/api/door/start';
      const body = JSON.stringify({door: DOOR, list: null});
      const headers = {...JSON_CLIENT, [DOOR_CALL_HEADER]: doorCall(DOOR_SECRET, Math.floor(Date.now() / 1000), 'POST', path, body)};
      expect((await fetch(`${server.url}${path}`, {method: 'POST', headers, body})).status).toBe(401);
      const status = await new Promise<number | undefined>((resolve, reject) => {
        request({socketPath, path, method: 'POST', headers}, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end(body);
      });
      expect(status).toBe(200);
    } finally {
      await server.close();
      rmSync(dataDir, {recursive: true, force: true});
    }
  }, 30_000);

  it('are unchanged, on TCP and in process', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ob-portkey-open-'));
    const server = await startServer({dataDir, host: '127.0.0.1', port: 0});
    try {
      expect((await fetch(`${server.url}${API.pages}`)).status).toBe(200);
    } finally {
      await server.close();
      rmSync(dataDir, {recursive: true, force: true});
    }
  }, 30_000);
});

describe('starting on a port', () => {
  it('says it is listening before it works on the library folder, and answers from then on', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ob-portkey-ready-'));
    const bookDir = join(root, 'folder');
    let early: {folder: boolean; status: Promise<number>} | undefined;
    const server = await startServer({
      dataDir: join(root, 'db'), bookDir, host: '127.0.0.1', port: 0,
      onListening: (url) => { early = {folder: existsSync(bookDir), status: fetch(`${url}${API.pages}`).then((res) => res.status)}; },
    });
    try {
      expect(early?.folder).toBe(false);
      expect(await early?.status).toBe(200);
      expect(existsSync(bookDir)).toBe(true);
    } finally {
      await server.close();
      rmSync(root, {recursive: true, force: true});
    }
  }, 30_000);

  it('names the port when another program holds it', async () => {
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const {port} = other.address() as AddressInfo;
    const dataDir = mkdtempSync(join(tmpdir(), 'ob-portkey-taken-'));
    try {
      const failure = await startServer({dataDir, host: '127.0.0.1', port}).catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(PortTakenError);
      expect((failure as PortTakenError).port).toBe(port);
    } finally {
      other.close();
      rmSync(dataDir, {recursive: true, force: true});
    }
  }, 30_000);
});
