import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {networkInterfaces, tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {API, FORWARDED_HEADER, LOCAL_OWNER_HEADER, type StoredPage} from '@book.dev/sdk';
import {createPgliteDb} from './db';
import {isViewable, NETWORK_VIEW_ERROR, networkView} from './networkView';
import {HOST_BRIDGE_HEADER, hostBridgeProof} from './portKey';
import {startServer} from './server';
import {PageStore} from './store';
import {accessFixture, classes, ISS, snapshot, type PrincipalClass} from './testUtils/accessFixture';

const SECRET = 'fixture-secret';
const MAC = '192.168.1.50';
const PHONE = {remoteAddress: '192.168.1.77', localAddress: MAC};
const HERE = {remoteAddress: '127.0.0.1', localAddress: '127.0.0.1'};
const JSON_CLIENT = {'Content-Type': 'application/json', 'X-OpenBook-Client': '1'};

const inventory = (JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8')) as Array<{method: string; path: string}>);

type Fixture = Awaited<ReturnType<typeof accessFixture>>;

/** Requests to the network listener, from the device at the other end of `socket`. */
const from = (f: Fixture, socket: {remoteAddress?: string; localAddress: string}, app = f.app()) => (path: string, headers: Record<string, string> = {}, method = 'GET', body?: unknown) =>
  networkView(app.fetch)(
    new Request(`http://${MAC}:4319${path}`, {method, headers: {Host: socket.localAddress === MAC ? `${MAC}:4319` : 'localhost:4319', ...JSON_CLIENT, ...headers}, body: body === undefined ? undefined : JSON.stringify(body)}),
    {incoming: {socket: {...socket, localPort: 4319}}},
  );

/** Status and content; of a stream, which never ends, what it starts with, if anything. */
async function answer(response: Response | Promise<Response>): Promise<{status: number; body: string}> {
  const res = await response;
  if (!res.headers.get('content-type')?.includes('event-stream')) return {status: res.status, body: await res.text()};
  const reader = res.body!.getReader();
  const start = await Promise.race([reader.read(), new Promise<null>((resolve) => { setTimeout(resolve, 500, null); })]);
  await reader.cancel();
  return {status: res.status, body: start?.value ? new TextDecoder().decode(start.value) : ''};
}

describe('which routes answer on the network', () => {
  it('are these, and no others', () => {
    const open = inventory.filter(({method, path}) => isViewable(method === 'ALL' ? 'POST' : method, path)).map(({method, path}) => `${method} ${path}`);
    // Adding a line opens a route to everyone on the network. Each must apply the page's own access.
    expect(open.sort()).toEqual([
      'GET /*',
      'GET /api/assets/:id',
      'GET /api/databases/:id',
      'GET /api/databases/:id/rows',
      'GET /api/databases/:id/stream',
      'GET /api/instance',
      'GET /api/live',
      'GET /api/page-graph',
      'GET /api/pages',
      'GET /api/pages/:id',
      'GET /api/pages/:id/awareness',
      'GET /api/pages/:id/backlinks',
      'GET /api/pages/:id/comments',
      'GET /api/pages/:id/database',
      'GET /api/pages/:id/stream',
      'GET /api/pages/:id/suggestions',
      'GET /api/stream',
      'GET /health',
      'POST /api/ai/search',
    ]);
  });

  it('stay closed however the address is written', () => {
    for (const path of ['/api', '/api/', '/api/export', '/api/pages/', '/api/pages/x/versions', '/api/pages/x/', '/api/agent-proof', '/api/instance/', '/api/unknown']) {
      expect(isViewable('GET', path), path).toBe(false);
    }
  });
});

describe('another device on the network', () => {
  let f: Fixture;
  let open: StoredPage;
  let closed: StoredPage;
  let trashed: StoredPage;
  let paths: string[];
  const databases: string[] = [];
  let phone: ReturnType<typeof from>;
  beforeAll(async () => {
    f = await accessFixture();
    [open, closed, trashed] = [await f.page(), await f.page(), await f.page()];
    await f.store.setPageVisibility(open.id, 'public');
    await f.store.setPageVisibility(closed.id, 'members');
    await f.store.setPageVisibility(trashed.id, 'public');
    await f.store.deletePage(trashed.id);
    for (const page of [open, closed]) {
      await f.store.setPageAcl(page.id, {subject: `${ISS}#writer`, level: 'write'});
      databases.push((await f.store.createDatabase({pageId: page.id, schema: {properties: [], views: []}})).id);
    }
    paths = inventory.filter(({method, path}) => method === 'GET' && isViewable(method, path) && path.startsWith('/api/')).map(({path}) => path);
    phone = from(f, PHONE);
  }, 60_000);
  afterAll(() => f.close());

  const everyPath = () => paths.flatMap((path) => {
    const ids = path.includes('/databases/:id') ? databases : path.includes('/pages/:id') ? [open.id, closed.id, trashed.id] : ['missing'];
    return path.includes(':id') ? ids.map((id) => path.replace(':id', id)) : [path];
  });

  it('opens a public page, and no other', async () => {
    expect((await phone(API.page(open.id))).status).toBe(200);
    expect((await phone(API.page(closed.id))).status).toBe(404);
    expect((await phone(API.page(trashed.id))).status).toBe(404);
    expect(((await (await phone(API.pages)).json()) as StoredPage[]).map((p) => p.id)).toEqual([open.id]);
  });

  it.each(classes.filter((who) => !who.endsWith('-pat')))('sees no more when it presents what the %s has', async (who: PrincipalClass) => {
    const signedIn = 'X-OpenBook-Identity' in f.headers[who];
    await Promise.all(everyPath().map(async (path) => {
      const guest = await answer(phone(path));
      // Someone signed in is told, rather than shown less than they had without a word.
      expect(await answer(phone(path, f.headers[who])), path)
        .toEqual(signedIn ? {status: 403, body: JSON.stringify(NETWORK_VIEW_ERROR)} : guest);
      expect(guest.body, path).not.toContain(closed.id);
    }));
  });

  it('is told where to go instead with a sign-in in the address, or a bad one', async () => {
    const refused = {status: 403, body: JSON.stringify(NETWORK_VIEW_ERROR)};
    const jws = f.headers.owner['X-OpenBook-Identity'];
    expect(await answer(phone(`${API.live}?identity=${encodeURIComponent(jws)}`))).toEqual(refused);
    expect(await answer(phone(API.live, {'X-OpenBook-Identity': 'a.b.c'}))).toEqual(refused);
  });

  it('opens the web app itself for anyone', async () => {
    expect((await phone('/health', f.headers.owner)).status).toBe(200);
  });

  it('sees the same with the app\'s own proof', async () => {
    const guest = await answer(phone(API.live));
    expect(await answer(phone(API.live, {[HOST_BRIDGE_HEADER]: hostBridgeProof(SECRET)}))).toEqual(guest);
    expect(await answer(phone(API.live, {[FORWARDED_HEADER]: '1'}))).toEqual(guest);
  });

  it.each(['members', 'authenticated', 'public'] as const)('sees what a visitor to the web address sees, by default %s', async (defaultVisibility) => {
    const own = await f.page();
    await f.store.setPageVisibility(own.id, 'inherit');
    await f.store.updateInstanceConfig({defaultVisibility});
    const web = f.app();
    const list = async (res: Response | Promise<Response>) => ((await (await res).json()) as StoredPage[]).map((p) => p.id).sort();
    try {
      const seen = await list(phone(API.pages));
      expect(seen).toEqual(await list(web.request(API.pages, {headers: {[FORWARDED_HEADER]: '1'}})));
      expect(seen).toEqual((defaultVisibility === 'public' ? [open.id, own.id] : [open.id]).sort());
      expect((await phone(API.page(own.id))).status).toBe(defaultVisibility === 'public' ? 200 : 404);
    } finally {
      await f.store.updateInstanceConfig({defaultVisibility: 'members'});
      await f.store.deletePage(own.id);
    }
  });

  it('can\'t pass for this computer by naming it', async () => {
    const res = await phone(API.page(closed.id), {Host: '127.0.0.1:4319', 'X-Forwarded-For': '127.0.0.1', [LOCAL_OWNER_HEADER]: SECRET});
    expect(res.status).toBe(404);
  });

  it('is told where to go instead when it brings a token', async () => {
    for (const who of ['read-pat', 'write-pat'] as const) {
      for (const path of [API.pages, API.page(open.id), API.instance]) {
        const res = await phone(path, f.headers[who]);
        expect([res.status, await res.json()]).toEqual([403, NETWORK_VIEW_ERROR]);
      }
    }
  });

  it.each(['guest', 'writer', 'owner', 'local', 'write-pat'] as const)('changes nothing, as %s', async (who) => {
    for (const {method, path} of inventory) {
      if (isViewable(method, path)) continue;
      const res = await phone(path.replace(/:\w+/g, open.id), f.headers[who], method === 'ALL' ? 'POST' : method, method === 'GET' ? undefined : {name: 'changed'});
      expect([res.status, await res.json()], `${method} ${path}`).toEqual([403, NETWORK_VIEW_ERROR]);
    }
    expect((await f.store.getPage(open.id))?.name).toBe(open.name);
  });

  it('is offered viewing only, also when guests may write', async () => {
    await f.store.updateInstanceConfig({guestAccess: 'write'});
    try {
      const info = await (await phone(API.instance)).json();
      expect(info).toMatchObject({networkViewOnly: true, guestAccess: 'read', ownerSubject: null, claimed: true, you: {kind: 'guest'}, youRole: null, localOwner: false});
      expect((await phone(`${API.page(open.id)}/comments`, {}, 'POST', {body: []})).status).toBe(403);
    } finally {
      await f.store.updateInstanceConfig({guestAccess: 'read'});
    }
  });

  it('finds only what it can open, by the same rules as on the web', async () => {
    const search = (query: string, headers = {}) => phone(API.aiSearch, headers, 'POST', {query, limit: 25});
    await f.store.updateInstanceConfig({guestAccess: 'write'});
    try {
      const found = await (await search(open.name!)).json() as {results: {pageId: string}[]};
      expect(found.results.map(({pageId}) => pageId)).toEqual([open.id]); // the other two have the same name
      const web = await f.app().request(API.aiSearch, {method: 'POST', headers: {...JSON_CLIENT, [FORWARDED_HEADER]: '1'}, body: JSON.stringify({query: open.name, limit: 25})});
      expect(await web.json()).toEqual(found);
      expect((await search('page', f.headers.owner)).status).toBe(403);
      expect((await search('page', {'X-OpenBook-Client': ''})).status).toBe(403);
    } finally {
      await f.store.updateInstanceConfig({guestAccess: 'read'});
    }
    expect((await search('page')).status).toBe(403);
  });

  it('opens nothing while guests are turned off, signed in or not', async () => {
    await f.store.updateInstanceConfig({guestAccess: 'off'});
    try {
      for (const path of everyPath()) {
        expect((await phone(path)).status, path).toBe(401);
        expect((await phone(path, f.headers.owner)).status, path).toBe(403);
      }
    } finally {
      await f.store.updateInstanceConfig({guestAccess: 'read'});
    }
  });
});

describe('this computer, on the same port', () => {
  let f: Fixture;
  let closed: StoredPage;
  beforeAll(async () => {
    f = await accessFixture();
    closed = await f.page();
    await f.store.setPageVisibility(closed.id, 'members');
  }, 60_000);
  afterAll(() => f.close());

  it.each([
    ['IPv4', HERE],
    ['IPv4 on a socket for both', {remoteAddress: '::ffff:127.0.0.1', localAddress: '::ffff:127.0.0.1'}],
    ['IPv6', {remoteAddress: '::1', localAddress: '::1'}],
  ])('keeps working for apps with a token and for OpenBook itself: %s', async (_name, socket) => {
    const here = from(f, socket);
    expect((await here(API.page(closed.id), f.headers['read-pat'])).status).toBe(200);
    expect((await here(API.pages, f.headers['write-pat'], 'POST', {name: 'From an app', data: snapshot})).status).toBe(201);
    expect((await here(API.page(closed.id), f.headers.local)).status).toBe(200);
    expect((await here(API.page(closed.id), {Authorization: 'Bearer obat_made-up'})).status).toBe(401);
  });

  it('shows no more than the network does without a key', async () => {
    const here = from(f, HERE);
    expect((await here(API.page(closed.id))).status).toBe(404);
    expect((await here(API.page(closed.id), f.headers.owner)).status).toBe(403);
    expect((await here(API.pages, {}, 'POST', {name: 'x'})).status).toBe(403);
  });

  it.each([
    ['only one end here', {remoteAddress: '192.168.1.77', localAddress: '127.0.0.1'}],
    ['an unknown other end', {localAddress: '127.0.0.1'}],
  ])('is not recognised by %s', async (_name, socket) => {
    const res = await from(f, socket)(API.page(closed.id), f.headers['read-pat']);
    expect([res.status, await res.json()]).toEqual([403, NETWORK_VIEW_ERROR]);
  });
});

it('names the address for an app on this computer that uses the other one', async () => {
  const f = await accessFixture();
  try {
    const app = from(f, {remoteAddress: MAC, localAddress: MAC});
    for (const path of [API.pages, '/api/mcp', '/api/agent-proof?id=x&nonce=y']) {
      const res = await app(path, f.headers['read-pat']);
      expect([res.status, await res.json()]).toEqual([403, {
        code: NETWORK_VIEW_ERROR.code, error: expect.stringContaining('Apps on this computer connect to http://127.0.0.1:4319.'),
      }]);
    }
  } finally {
    await f.close();
  }
}, 60_000);

describe('the server as the desktop app starts it', () => {
  const lanAddress = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4')?.address;
  const start = async (owned: boolean) => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ob-network-'));
    const db = await createPgliteDb(dataDir);
    const store = new PageStore(db);
    await store.migrate();
    const page = await store.upsertPage({name: 'Public', data: snapshot as never});
    await store.setPageVisibility(page.id, 'public');
    if (owned) await store.claimOwnership('https://account.example#owner');
    await db.close();
    // Loopback only, or a library without an owner wouldn't start at all.
    const server = await startServer({dataDir, host: owned ? '0.0.0.0' : '127.0.0.1', port: 0, networkViewOnly: true, localOwnerSecret: SECRET});
    const close = async () => {
      await server.close();
      rmSync(dataDir, {recursive: true, force: true});
    };
    return {page, port: new URL(server.url).port, close};
  };

  it.skipIf(!lanAddress)('tells the network from this computer', async () => {
    const {page, port, close} = await start(true);
    try {
      const call = (host: string, path: string, init: RequestInit = {}) =>
        fetch(`http://${host}:${port}${path}`, {...init, headers: {...JSON_CLIENT, [LOCAL_OWNER_HEADER]: SECRET, ...init.headers}});
      const rename = {method: 'PATCH', body: JSON.stringify({name: 'Renamed'})};
      expect((await call(lanAddress!, API.page(page.id))).status).toBe(200);
      expect((await call(lanAddress!, API.page(page.id), rename)).status).toBe(403);
      expect((await call(lanAddress!, '/api/export')).status).toBe(403);
      expect((await call('127.0.0.1', '/api/export')).status).toBe(200);
      expect((await call('127.0.0.1', API.page(page.id), rename)).status).toBeLessThan(300);
    } finally {
      await close();
    }
  }, 60_000);

  it('shows nothing of a library without an owner', async () => {
    const {page, port, close} = await start(false);
    try {
      for (const path of [API.pages, API.page(page.id), API.instance]) {
        expect((await fetch(`http://127.0.0.1:${port}${path}`)).status, path).toBe(403);
      }
      expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
    } finally {
      await close();
    }
  }, 60_000);
});
