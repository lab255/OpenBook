/**
 * An identity belongs in the header. In the address it counts only when a live stream
 * is opened directly, because an `EventSource` can't set headers. It never counts on a
 * forwarded request.
 */

import {Hono} from 'hono';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  API,
  CLIENT_HEADER,
  FORWARDED_HEADER,
  mintIdentityKeypair,
  signIdentity,
  type IdentityKeypair,
} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER, resolvePrincipal} from './principal';
import routes from './access-route-inventory.json';

const ISSUER = 'https://account.book.pub';
const OWNER = `${ISSUER}#owner`;
const FORWARDED = {[FORWARDED_HEADER]: '1'};

let store: PageStore;
let app: ReturnType<typeof createApp>;
let keys: IdentityKeypair;
let owner: string;
let page: string;
let database: string;

const identity = (audience?: string): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  return signIdentity(keys.privateKey, {
    iss: ISSUER, sub: 'owner', name: 'Owner', iat: now - 30, exp: now + 600, jti: 'j', ...(audience ? {aud: audience} : {}),
  }, keys.publicJwk.kid);
};

/** The same identity, written in every way that a server reads as `identity`. */
const forms = (jws: string): string[] => [
  `identity=${jws}`,
  `%69dentity=${jws}`,
  `%69%64%65%6E%74%69%74%79=${jws}`,
  `identity=${jws}&identity=${jws}`,
  `identity=&%69dentity=${jws}`,
  `other=1&identity=${jws}`,
];

const streams = () => [API.live, API.stream, API.pageStream(page), API.databaseStream(database)];

/** Only who the server takes the caller for, whatever route the address names. */
const asked = async (method: string, path: string, headers: Record<string, string> = {}): Promise<string> => {
  const probe = new Hono();
  probe.all('*', async (c) => {
    const resolved = await resolvePrincipal(c, new IdentityService(store, accountKeys({keys: [keys.publicJwk]})));
    return c.body(null, 200, {who: 'reject' in resolved ? 'rejected' : resolved.principal.kind === 'guest' ? 'guest' : resolved.principal.subject});
  });
  return (await probe.request(path, {method, headers})).headers.get('who')!;
};

/** Open a stream on the real app and read its first frame. */
const firstFrame = async (path: string, headers: Record<string, string> = {}): Promise<{status: number; text: string}> => {
  const res = await app.request(path, {headers});
  if (!res.headers.get('content-type')?.startsWith('text/event-stream')) return {status: res.status, text: await res.text()};
  const reader = res.body!.getReader();
  const {value} = await reader.read();
  await reader.cancel();
  return {status: res.status, text: new TextDecoder().decode(value)};
};

beforeEach(async () => {
  store = new PageStore(await PgliteDb.create('memory://'));
  await store.migrate();
  keys = await mintIdentityKeypair('k');
  await store.updateInstanceConfig({
    ownerSubject: OWNER,
  });
  owner = await identity();
  const data = {editorjs: {blocks: []}, values: [], names: []};
  page = (await store.upsertPage({name: 'Private page', data})).id;
  await store.setPageVisibility(page, 'restricted');
  database = (await store.createDatabase({pageId: page, name: null, schema: {properties: [], views: []}})).id;
  await store.createRow(database, {name: 'Private row'});
  app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store, accountKeys({keys: [keys.publicJwk]}))});
});

afterEach(() => store.close());

describe('an identity in the address', () => {
  it('opens each live stream directly', async () => {
    for (const path of streams()) {
      for (const key of ['identity', '%69dentity']) {
        const {status, text} = await firstFrame(`${path}?${key}=${owner}`);
        expect([path, status]).toEqual([path, 200]);
        expect(text).toContain('Private');
      }
    }
  });

  it('means nothing for the same streams on a forwarded request', async () => {
    for (const path of streams()) {
      for (const query of forms(owner)) {
        expect(await asked('GET', `${path}?${query}`, FORWARDED)).toBe('guest');
        expect((await firstFrame(`${path}?${query}`, FORWARDED)).text).not.toContain('Private');
      }
      // However the mark is written, it is there.
      expect(await asked('GET', `${path}?identity=${owner}`, {[FORWARDED_HEADER]: ''})).toBe('guest');
    }
  });

  it('means nothing for any other method on a stream', async () => {
    for (const path of streams()) {
      for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        for (const query of forms(owner)) expect(await asked(method, `${path}?${query}`)).toBe('guest');
      }
    }
  });

  it('means nothing on any other route, direct or forwarded', async () => {
    const open = new Set(streams());
    const others = routes
      .map(({method, path}) => ({method, path: path.replace(/^(\/api\/pages)\/:\w+/, `$1/${page}`)
        .replace(/^(\/api\/databases)\/:\w+/, `$1/${database}`).replace(/:\w+(\{[^}]*\})?/g, 'x')}))
      .filter(({method, path}) => !(method === 'GET' && open.has(path)));
    expect(others.length).toBe(routes.length - open.size);
    for (const {method, path} of others) {
      for (const query of forms(owner)) {
        for (const headers of [{}, FORWARDED]) {
          expect([method, path, await asked(method, `${path}?${query}`, headers)]).toEqual([method, path, 'guest']);
        }
      }
    }
  });

  it('means nothing on a path that only looks like a stream', async () => {
    for (const path of [
      `${API.live}/`, `${API.live}/x`, `/x${API.live}`, `//${API.live}`, `${API.stream}/x`, '/api/pages/stream',
      `${API.pageStream(page)}/x`, `/api/pages/${page}/x/stream`, `/api/pages/${page}%2Fstream`, '/api/comments/x/stream',
      `/api/pages/${page}?path=${API.live}`,
    ]) {
      expect([path, await asked('GET', `${path}${path.includes('?') ? '&' : '?'}identity=${owner}`)]).toEqual([path, 'guest']);
    }
  });

  it('changes nothing in the library', async () => {
    for (const query of forms(owner)) {
      for (const headers of [{[CLIENT_HEADER]: '1'}, {[CLIENT_HEADER]: '1', ...FORWARDED}]) {
        const send = (method: string, path: string, body?: unknown) => app.request(`${path}?${query}`, {
          method, headers: {...headers, 'Content-Type': 'application/json'}, ...(body ? {body: JSON.stringify(body)} : {}),
        });
        expect((await send('GET', API.page(page))).status).toBe(404);
        expect((await send('GET', API.exportLibrary)).status).toBe(403);
        expect((await send('PUT', API.instance, {guestAccess: 'off'})).status).toBe(403);
        expect((await send('POST', API.members, {invitee: 'a@example.com', role: 'admin'})).status).toBe(403);
        expect((await send('DELETE', API.page(page))).status).toBe(404);
      }
    }
    expect(await store.getPage(page)).not.toBeNull();
    expect(await store.listMembers()).toEqual([]);
    expect((await store.getInstanceConfig()).guestAccess).not.toBe('off');
  });

  it('can’t lift the audience rule: that takes the header, and a sign-in that names the library', async () => {
    await store.updateInstanceConfig({audience: 'https://this.example', requireAudience: true});
    const elsewhere = await identity('https://other.example');
    const relax = (path: string, headers: Record<string, string> = {}) => app.request(path, {
      method: 'PUT', headers: {[CLIENT_HEADER]: '1', 'Content-Type': 'application/json', ...headers},
      body: JSON.stringify({requireAudience: false}),
    });
    for (const query of forms(elsewhere)) {
      expect((await relax(`${API.instance}?${query}`)).status).toBe(403);
      expect((await relax(`${API.instance}?${query}`, FORWARDED)).status).toBe(403);
    }
    const marks: Array<Record<string, string>> = [{}, {[FORWARDED_HEADER]: '1'}, {[FORWARDED_HEADER]: ''}];
    for (const mark of marks) {
      expect((await relax(API.instance, {[IDENTITY_HEADER]: elsewhere, ...mark})).status).toBe(401);
    }
    expect((await store.getInstanceConfig()).requireAudience).toBe(true);
    expect((await relax(API.instance, {[IDENTITY_HEADER]: await identity('https://this.example')})).status).toBe(200);
    expect((await store.getInstanceConfig()).requireAudience).toBe(false);
  });

  it('never stands in for the header', async () => {
    expect(await asked('GET', `${API.live}?identity=${owner}`, {[IDENTITY_HEADER]: 'broken'})).toBe('rejected');
    expect(await asked('GET', `${API.live}?identity=broken`, {[IDENTITY_HEADER]: owner})).toBe(OWNER);
    // A signed-in request keeps working, forwarded or not.
    for (const headers of [{}, FORWARDED]) {
      expect(await asked('GET', API.page(page), {[IDENTITY_HEADER]: owner, ...headers})).toBe(OWNER);
    }
  });

  it('is still refused when it is broken and a stream is opened directly', async () => {
    expect(await asked('GET', `${API.live}?identity=broken`)).toBe('rejected');
    expect(await asked('GET', `${API.page(page)}?identity=broken`)).toBe('guest');
  });
});
