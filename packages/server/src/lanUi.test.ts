import {Agent, createServer, get, request} from 'node:http';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {API} from '@book.dev/sdk';
import {isLiveStream, listeners} from './listeners';
import {startServer, type RunningServer} from './server';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';

// STAB-7 spike: prove the sidecar can ALSO serve a pre-built web UI on its TCP
// port (the LAN bind) without shadowing the API. A tiny fixture bundle stands in
// for the real Next static export — the serving contract is what's under test,
// not the bundle's contents.

let server: RunningServer;
let dataDir: string;
let uiDir: string;
let seq = 0;

const INDEX_HTML = '<!doctype html><html><head><title>OpenBook</title></head><body><div id="__next">shell</div><script src="/_next/static/app.abcdef01.js"></script></body></html>';
const CALLBACK_HTML = '<!doctype html><title>Sign-in</title>';
const APP_JS = 'console.log("openbook web bundle");';

beforeEach(() => {
  seq += 1;
  dataDir = join(tmpdir(), `ob-lanui-db-${process.pid}-${seq}`);
  uiDir = join(tmpdir(), `ob-lanui-ui-${process.pid}-${seq}`);
  rmSync(dataDir, {recursive: true, force: true});
  rmSync(uiDir, {recursive: true, force: true});
  // Lay down a minimal static bundle: index shell + one hashed asset in _next.
  mkdirSync(join(uiDir, '_next', 'static'), {recursive: true});
  writeFileSync(join(uiDir, 'index.html'), INDEX_HTML);
  mkdirSync(join(uiDir, 'account'));
  writeFileSync(join(uiDir, 'account', 'callback.html'), CALLBACK_HTML);
  writeFileSync(join(uiDir, 'lab.html'), CALLBACK_HTML);
  writeFileSync(join(uiDir, '_next', 'static', 'app.abcdef01.js'), APP_JS);
});

afterEach(async () => {
  await server?.close();
  rmSync(dataDir, {recursive: true, force: true});
  rmSync(uiDir, {recursive: true, force: true});
});

describe('STAB-7 — sidecar serves the LAN web UI alongside the API', () => {
  it('serves the SPA shell, hashed assets, deep-link fallback — and never shadows /api', async () => {
    server = await startServer({dataDir, host: '127.0.0.1', port: 0, uiDir});
    const base = server.url; // http://127.0.0.1:<port>

    // GET / → the UI shell (HTML), not a 404.
    const root = await fetch(`${base}/`);
    expect(root.status).toBe(200);
    expect(root.headers.get('content-type')).toMatch(/text\/html/);
    expect(await root.text()).toContain('id="__next"');

    // A hashed asset serves with the right type and an immutable cache hint.
    const asset = await fetch(`${base}/_next/static/app.abcdef01.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toMatch(/javascript/);
    expect(asset.headers.get('cache-control')).toContain('immutable');
    // Every served asset is `nosniff` — a LAN-reachable origin must never let a
    // browser content-sniff a file into an executable type (Sasha).
    expect(asset.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await asset.text()).toBe(APP_JS);

    // The API still answers JSON on the same port — the UI catch-all is mounted
    // AFTER the API routes, so it never intercepts them.
    const pages = await fetch(`${base}/api/pages`);
    expect(pages.status).toBe(200);
    expect(pages.headers.get('content-type')).toMatch(/application\/json/);
    expect(Array.isArray(await pages.json())).toBe(true);

    // A round-trip write over the same origin proves the served UI could list/edit.
    // X-OpenBook-Client is the first-party marker the sdk transport stamps on every
    // request; STAB-8's guest-write gate 403s writes without it.
    const created = await fetch(`${base}/api/pages`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1'},
      body: JSON.stringify({name: 'LAN Page', data: {editorjs: {blocks: []}, values: [], names: []}}),
    });
    expect(created.status).toBe(201);
    const listed = await (await fetch(`${base}/api/pages`)).json();
    expect((listed as Array<{name: string}>).some((p) => p.name === 'LAN Page')).toBe(true);

    // A page of its own (`account/callback.html`) is served at its route, not the shell.
    const callback = await fetch(`${base}/account/callback`);
    expect(callback.status).toBe(200);
    expect(callback.headers.get('content-type')).toMatch(/text\/html/);
    expect(callback.headers.get('cache-control')).toBe('no-cache');
    expect(callback.headers.get('content-security-policy')).toBe('frame-ancestors \'none\'');
    expect(callback.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await callback.text()).toBe(CALLBACK_HTML);
    expect(root.headers.get('content-security-policy')).toBeNull();
    // No other page of the export opens at its route.
    expect(await (await fetch(`${base}/lab`)).text()).toContain('id="__next"');

    // A client-routed deep link (no such file) falls back to the SPA shell so the
    // browser boots the app and resolves the route client-side.
    const deep = await fetch(`${base}/some/nested/page`);
    expect(deep.status).toBe(200);
    expect(deep.headers.get('content-type')).toMatch(/text\/html/);
    expect(await deep.text()).toContain('id="__next"');

    // An UNMATCHED API path must still 404 as the API — NOT be answered with the
    // SPA shell. This is the anti-shadowing guarantee for /api.
    const missingApi = await fetch(`${base}/api/does-not-exist`);
    expect(missingApi.status).toBe(404);
    expect(missingApi.headers.get('content-type') ?? '').not.toMatch(/text\/html/);

    // Health stays a plain text probe, not the shell.
    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
    expect(await health.text()).toBe('ok');

    // Path traversal out of the UI root is refused. Use a PERCENT-ENCODED `../`
    // (`%2e%2e%2f`) so the escape survives fetch/URL client-side normalization and
    // reaches the server STILL encoded — a raw `../../` would be collapsed by the
    // client before it ever hit the wire, so it never exercised `resolveWithinRoot`.
    // The server decodes it, `resolveWithinRoot` rejects the escape, and the request
    // falls back to the SPA shell — never leaking a file above the bundle.
    const traversal = await fetch(`${base}/%2e%2e%2f%2e%2e%2f%2e%2e%2f%2e%2e%2fetc%2fpasswd`);
    expect(traversal.status).toBe(200);
    const traversalBody = await traversal.text();
    expect(traversalBody).not.toContain('root:');
    expect(traversalBody).toContain('id="__next"'); // the shell, not the escaped file
  });

  it('is OFF by default: with no uiDir a UI request 404s (API-only, unchanged)', async () => {
    server = await startServer({dataDir, host: '127.0.0.1', port: 0});
    const base = server.url;

    const root = await fetch(`${base}/`);
    expect(root.status).toBe(404);

    // The API is unaffected.
    const pages = await fetch(`${base}/api/pages`);
    expect(pages.status).toBe(200);
    expect(Array.isArray(await pages.json())).toBe(true);
  });
});

// STAB-7 invariant (owner-decided): serving the LAN web UI and the shared-secret
// `accessToken` gate are MUTUALLY EXCLUSIVE. The token gate runs BEFORE `guestAccess`
// and would 401 every `/api` call the served (tokenless) shell makes — the empty-shell
// bug. `createApp` fails closed when both are set so that state can never boot.
describe('STAB-7 — uiDir and accessToken cannot combine', () => {
  let store: PageStore;
  let guardDir: string;

  beforeEach(async () => {
    // These tests drive `createApp` directly, not `startServer`, so null out the
    // shared `server` handle — otherwise the top-level `afterEach` would re-close
    // the (already-closed) instance left by the previous describe ("PGlite is closed").
    server = undefined as unknown as RunningServer;
    guardDir = join(tmpdir(), `ob-lanui-guard-${process.pid}-${(seq += 1)}`);
    rmSync(guardDir, {recursive: true, force: true});
    store = new PageStore(await PgliteDb.create(guardDir));
    await store.migrate();
  });

  afterEach(async () => {
    await store.close();
    rmSync(guardDir, {recursive: true, force: true});
  });

  it('createApp throws when both uiDir and accessToken are set', () => {
    expect(() => createApp(store, undefined, new PageHub(), {uiDir, accessToken: 'sekret'})).toThrow(
      /mutually exclusive/i,
    );
  });

  it('createApp accepts either one alone', () => {
    expect(() => createApp(store, undefined, new PageHub(), {uiDir})).not.toThrow();
    expect(() => createApp(store, undefined, new PageHub(), {accessToken: 'sekret'})).not.toThrow();
  });
});

it('stops promptly under a live stream, after the last request, and starts again', async () => {
  server = await startServer({dataDir, host: '127.0.0.1', port: 0});
  const live = await fetch(`${server.url}/api/live`, {headers: {accept: 'text/event-stream'}});
  const reader = live.body!.getReader();
  await reader.read();

  // A save that is still arriving when the server is asked to stop.
  const body = JSON.stringify({name: 'Last words', data: {editorjs: {blocks: []}, values: [], names: []}});
  const last = request(`${server.url}/api/pages`, {method: 'POST', headers: {'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-openbook-client': '1'}});
  const answered = new Promise<number | undefined>((resolve, reject) => {
    last.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    last.on('error', reject);
  });
  last.write(body.slice(0, 20));
  await new Promise((resolve) => setTimeout(resolve, 100));

  const started = Date.now();
  const closed = server.close();
  const ended = (async () => { for (;;) if ((await reader.read()).done) return; })().catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 100));
  last.end(body.slice(20));
  expect(await answered).toBe(201);
  await Promise.all([closed, ended]);
  expect(Date.now() - started).toBeLessThan(2000);

  server = await startServer({dataDir, host: '127.0.0.1', port: 0});
  const pages = await (await fetch(`${server.url}/api/pages`)).json() as {name: string}[];
  expect(pages.map((page) => page.name)).toContain('Last words');
});

it('gives stuck requests one limit together, not one per address', async () => {
  const listening = listeners(300);
  const cutOff: Promise<unknown>[] = [];
  for (let i = 0; i < 2; i++) {
    const stuck = createServer(() => undefined);
    listening.add(stuck);
    await new Promise<void>((resolve) => stuck.listen(0, '127.0.0.1', resolve));
    const reached = new Promise((resolve) => stuck.once('request', resolve));
    cutOff.push(new Promise((resolve) => get({port: (stuck.address() as {port: number}).port, host: '127.0.0.1'}).on('error', resolve)));
    await reached;
  }
  const started = Date.now();
  await listening.close();
  expect(Date.now() - started).toBeGreaterThanOrEqual(290);
  expect(Date.now() - started).toBeLessThan(550);
  await Promise.all(cutOff);
});

it('lets a change finish on a connection that carried a stream before', async () => {
  const listening = listeners(1000);
  const used = createServer(({method}, response) => {
    if (method === 'GET') response.writeHead(404).end();
    else setTimeout(() => response.end('saved'), 150);
  });
  listening.add(used);
  await new Promise<void>((resolve) => used.listen(0, '127.0.0.1', resolve));
  const agent = new Agent({keepAlive: true, maxSockets: 1});
  const send = (method: string, path: string) => new Promise<string>((resolve, reject) => {
    request({agent, method, path, host: '127.0.0.1', port: (used.address() as {port: number}).port}, (response) => {
      let text = '';
      response.on('data', (part) => { text += part; }).on('end', () => resolve(text)).on('error', reject);
    }).on('error', reject).end();
  });
  await send('GET', '/api/pages/gone/stream');
  const reached = new Promise((resolve) => used.once('request', resolve));
  const saved = send('POST', '/api/pages');
  await reached;
  await listening.close();
  expect(await saved).toBe('saved');
  agent.destroy();
});

it('knows every stream of changes by its address', () => {
  for (const path of [API.live, API.stream, `${API.pages}/p1/stream`, '/api/databases/d1/stream', `${API.live}?clientId=c`]) {
    expect(isLiveStream('GET', path), path).toBe(true);
  }
  expect(isLiveStream('POST', API.live)).toBe(false);
  for (const path of [API.pages, `${API.pages}/live-music`, `${API.assets}/stream.png`, `${API.pages}?q=/stream`]) {
    expect(isLiveStream('GET', path), path).toBe(false);
  }
});
