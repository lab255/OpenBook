/** The library's own name: its owner sets it, and only its own people hear it. */
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, expect, it} from 'vitest';
import {API, FORWARDED_HEADER, LOCAL_OWNER_HEADER, mintIdentityKeypair, signIdentity, type IdentityKeypair} from '@book.dev/sdk';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {IDENTITY_HEADER} from './principal';
import {PageStore} from './store';

const ISS = 'https://account.book.pub';
const SECRET = 'machine-owner-secret';
const here = {[LOCAL_OWNER_HEADER]: SECRET};
const web = {[FORWARDED_HEADER]: '1'};
const dir = join(tmpdir(), `ob-libraryname-${process.pid}`);
let store: PageStore;
let app: ReturnType<typeof createApp>;
let kp: IdentityKeypair;

const as = async (sub: string): Promise<Record<string, string>> => ({[IDENTITY_HEADER]: await signIdentity(kp.privateKey, {
  iss: ISS, sub, name: sub, jti: `${sub}-${Math.random()}`, iat: Math.floor(Date.now() / 1000) - 30, exp: Math.floor(Date.now() / 1000) + 3600,
}, kp.publicJwk.kid)});
const ask = async (headers: Record<string, string> = {}): Promise<Record<string, unknown>> =>
  await (await app.request(API.instance, {headers})).json() as Record<string, unknown>;
const call = async (name: unknown, headers: Record<string, string> = here): Promise<number> => (await app.request(API.instance, {
  method: 'PUT', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers}, body: JSON.stringify({name}),
})).status;

beforeAll(async () => {
  store = new PageStore(await PgliteDb.create(dir));
  await store.migrate();
  kp = await mintIdentityKeypair('k1');
  await store.updateInstanceConfig({trustedIssuers: [{issuer: ISS, jwks: {keys: [kp.publicJwk]}}]});
  app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store), localOwnerSecret: SECRET});
});
afterAll(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

it('is only for the person at the computer while nobody owns the library', async () => {
  expect(await ask(here)).toHaveProperty('name', null);
  expect(await call('Recipes', {})).toBe(403);
  expect(await call('  Recipes\n for two ')).toBe(200);
  expect(await ask(here)).toHaveProperty('name', 'Recipes for two');
  for (const visitor of [{}, web, await as('stranger')]) expect(await ask(visitor)).not.toHaveProperty('name');
});

it('is for its owner and its members, and nobody else hears that it has one', async () => {
  await store.updateInstanceConfig({ownerSubject: `${ISS}#owner`, guestAccess: 'write'});
  await store.addMember({subject: `${ISS}#member`, role: 'viewer', status: 'active'});
  for (const person of ['owner', 'member']) {
    expect(await ask(await as(person)), person).toHaveProperty('name', 'Recipes for two');
    expect(await ask({...web, ...await as(person)}), person).toHaveProperty('name', 'Recipes for two');
  }
  for (const visitor of [{}, web, await as('stranger'), {...web, ...await as('stranger')}]) expect(await ask(visitor)).not.toHaveProperty('name');
});

it('is set by its owner alone, and has to fit on a line', async () => {
  expect(await call('Theirs', await as('member'))).toBe(403);
  expect(await call('Theirs', await as('stranger'))).toBe(403);
  expect(await call('Cooking', await as('owner'))).toBe(200);
  for (const wrong of [7, {}, 'x'.repeat(61)]) expect(await call(wrong)).toBe(400);
  expect(await ask(here)).toHaveProperty('name', 'Cooking');
  for (const blank of ['\u200b\u2060', '\ufe0f', '\u{e0100} \u2800', '\u202e']) {
    expect(await call(blank)).toBe(200);
    expect(await ask(here)).toHaveProperty('name', null);
  }
  expect(await call('Recipes\u202efor two')).toBe(200);
  expect(await ask(here)).toHaveProperty('name', 'Recipes\ufffdfor two');
  expect(await call(' ')).toBe(200);
  expect(await ask(here)).toHaveProperty('name', null);
});
