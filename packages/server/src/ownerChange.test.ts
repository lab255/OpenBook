/**
 * Ownership changes need a yes in the app. On a server that the app started, a library gets a
 * new owner, also its first one, only with the app's proof. A server without the app works as
 * it did.
 */
import {spawn} from 'node:child_process';
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  API, DEFAULT_ACCOUNT_URL, FORWARDED_HEADER, LOCAL_OWNER_HEADER, mintIdentityKeypair, OWNER_CHANGE_HEADER, signIdentity, type IdentityKeypair,
} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';
import {IdentityService} from './instanceConfig';
import {confirmsOwnerChange, ownerChangeProof} from './ownerChange';
import {IDENTITY_HEADER} from './principal';
import {startServer} from './server';
import {accountKeys} from './testUtils/accountKeys';

const SECRET = 'owner-change-secret';
const LOCAL = {[LOCAL_OWNER_HEADER]: SECRET};
const OWN = 'https://sign-in.example';
const ADA = `${DEFAULT_ACCOUNT_URL}#ada`;
const BEN = `${DEFAULT_ACCOUNT_URL}#ben`;
const CY = `${OWN}#cy`;

let store: PageStore;
let keys: IdentityKeypair;
let app: ReturnType<typeof createApp>;
const at = (): number => Math.floor(Date.now() / 1000);

const started = (appStarted: boolean) => createApp(store, undefined, new PageHub(), {
  identity: new IdentityService(store, accountKeys({keys: [keys.publicJwk]})), localOwnerSecret: SECRET, appStarted,
});
beforeEach(async () => {
  store = new PageStore(await PgliteDb.create('memory://'));
  await store.migrate();
  keys = await mintIdentityKeypair('k');
  await store.updateInstanceConfig({trustedIssuers: [{issuer: DEFAULT_ACCOUNT_URL}, {issuer: OWN, jwks: {keys: [keys.publicJwk]}}]});
  app = started(true);
});
afterEach(() => store.close());

const as = async (subject: string): Promise<Record<string, string>> => {
  const [iss, sub] = subject.split('#');
  return {[IDENTITY_HEADER]: await signIdentity(keys.privateKey, {iss, sub, name: sub, iat: at() - 30, exp: at() + 3600, jti: subject}, keys.publicJwk.kid)};
};
const yes = (subject: string, owner: string | null, seconds = at(), secret = SECRET) => ({[OWNER_CHANGE_HEADER]: ownerChangeProof(secret, seconds, subject, owner)});
const put = async (headers: Record<string, string>, patch: unknown, to = app) => {
  const res = await to.request(API.instance, {method: 'PUT', headers: {'content-type': 'application/json', 'x-openbook-client': '1', ...headers}, body: JSON.stringify(patch)});
  return {status: res.status, body: await res.json() as {error?: string; code?: string; ownerSubject?: string}};
};
const owner = async () => (await store.getInstanceConfig()).ownerSubject ?? null;
const UNCONFIRMED = {status: 403, body: {code: 'owner-change-unconfirmed', error: 'confirm this in the OpenBook app on the computer that has the library'}};

describe('on a server that the app started', () => {
  it.each([['the first owner', null], ['a new owner', ADA]])('%s needs a yes in the app, whoever asks', async (_, before) => {
    if (before) await store.claimOwnership(before);
    for (const subject of [BEN, CY]) {
      for (const headers of [await as(subject), {...LOCAL, ...await as(subject)}]) {
        expect(await put(headers, {ownerSubject: subject}), subject).toEqual(UNCONFIRMED);
      }
    }
    expect(await owner()).toBe(before);

    for (const [subject, from] of [[BEN, before], [CY, BEN], [BEN, CY]] as const) {
      expect(await put({...await as(subject), ...yes(subject, from)}, {ownerSubject: subject})).toMatchObject({status: 200, body: {ownerSubject: subject}});
      expect(await owner()).toBe(subject);
    }
  });

  it('a yes is for one account, one owner before it, and about a minute', async () => {
    await store.claimOwnership(ADA);
    const ben = {...LOCAL, ...await as(BEN)};
    for (const [what, proof] of Object.entries({
      'another account': yes(CY, ADA),
      'another owner': yes(BEN, CY),
      'no owner': yes(BEN, null),
      'another secret': yes(BEN, ADA, at(), 'another'),
      'too old': yes(BEN, ADA, at() - 70),
      'not yet': yes(BEN, ADA, at() + 70),
      'cut off': {[OWNER_CHANGE_HEADER]: yes(BEN, ADA)[OWNER_CHANGE_HEADER].slice(0, -1)},
      'from elsewhere': {...yes(BEN, ADA), [FORWARDED_HEADER]: '1'},
    })) expect(await put({...ben, ...proof}, {ownerSubject: BEN}), what).toEqual(UNCONFIRMED);
    expect(await owner()).toBe(ADA);

    const proof = yes(BEN, ADA);
    expect((await put({...ben, ...proof}, {ownerSubject: BEN})).status).toBe(200);
    expect((await put({...await as(ADA), ...yes(ADA, BEN)}, {ownerSubject: ADA})).status).toBe(200);
    // The owner is the same again, but the yes for Ben was for Ben alone, and only once.
    expect(await put({...await as(CY), ...proof}, {ownerSubject: CY})).toEqual(UNCONFIRMED);
    expect(await put({...ben, ...proof}, {ownerSubject: BEN})).toEqual(UNCONFIRMED);
  });

  it('is checked against the owner there is when the change is made', async () => {
    const confirm = (from: string | null) => { if (from !== null) throw new Error(`asked about ${from}`); };
    await store.claimOwnership(ADA);
    await expect(store.claimOwnership(BEN, confirm)).rejects.toThrow(`asked about ${ADA}`);
    await expect(store.repairOwnership(BEN, confirm)).rejects.toThrow(`asked about ${ADA}`);
    expect(await owner()).toBe(ADA);
  });

  it('a yes covers the owner alone, and the account\'s own sign-in is still needed', async () => {
    const proof = yes(BEN, null);
    expect(await put({...LOCAL, ...await as(BEN), ...proof}, {ownerSubject: BEN, guestAccess: 'write'})).toMatchObject({status: 400, body: {code: 'owner-change-alone'}});
    for (const headers of [{}, LOCAL, await as(CY)]) expect((await put({...headers, ...proof}, {ownerSubject: BEN})).status).toBe(403);
    expect((await put({...LOCAL, ...await as(BEN), ...proof}, {ownerSubject: null})).status).toBe(403);
    expect(await owner()).toBeNull();
  });

  it('nobody can take the owner away', async () => {
    await store.claimOwnership(ADA);
    for (const headers of [LOCAL, await as(ADA), {...await as(ADA), ...yes(ADA, ADA)}]) expect((await put(headers, {ownerSubject: null})).status).toBe(403);
    expect(await owner()).toBe(ADA);
    expect((await put(await as(ADA), {ownerSubject: ADA})).status).toBe(200); // nothing changes
  });

  it('everything else stays the owner\'s, without a question', async () => {
    await store.claimOwnership(ADA);
    for (const headers of [LOCAL, await as(ADA)]) expect((await put(headers, {guestAccess: 'off'})).status).toBe(200);
    expect((await put(await as(BEN), {guestAccess: 'write'})).status).toBe(403);
  });

  it('tells somebody with a genuine sign-in who they are and who owns the library, also when it is closed to them', async () => {
    await store.claimOwnership(ADA);
    await store.updateInstanceConfig({guestAccess: 'off', defaultVisibility: 'restricted'});
    const res = await app.request(API.instance, {headers: await as(BEN)});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      you: {subject: BEN, verifiedVia: 'jws', issuer: DEFAULT_ACCOUNT_URL, name: 'ben'}, claimed: true, ownerSubject: ADA, localOwner: false,
    });
    expect((await app.request(API.instance, {headers: {[IDENTITY_HEADER]: 'x.y.z'}})).status).toBe(401);
  });

  it('the service that the owner signs in through stays as it is', async () => {
    await store.claimOwnership(CY);
    const other = await mintIdentityKeypair('other');
    const account = {issuer: DEFAULT_ACCOUNT_URL};
    const own = {issuer: OWN, jwks: {keys: [keys.publicJwk]}};
    const changed = {issuer: OWN, jwks: {keys: [other.publicJwk]}};
    for (const headers of [LOCAL, await as(CY)]) {
      for (const list of [[account], [account, changed], [changed, account, own], [account, {...own, jwksUrl: `${OWN}/keys`}], [account, {issuer: OWN}]]) {
        const refused = await put(headers, {trustedIssuers: list});
        expect(refused.status, JSON.stringify(list)).toBe(400);
        expect(refused.body.error).toContain('Move the library to another account in the OpenBook app first');
      }
      // In another order of its parts it is still the same.
      const same = {jwks: {keys: [Object.fromEntries(Object.entries(keys.publicJwk).reverse())]}, issuer: OWN};
      expect((await put(headers, {trustedIssuers: [account, {issuer: 'https://other.example', jwks: {keys: [other.publicJwk]}}, same]})).status).toBe(200);
      expect((await put(headers, {trustedIssuers: [same], emailAuthority: OWN})).status).toBe(200);
      expect((await put(headers, {trustedIssuers: [own, account], emailAuthority: DEFAULT_ACCOUNT_URL})).status).toBe(200);
    }

    expect((await put({...await as(ADA), ...yes(ADA, CY)}, {ownerSubject: ADA})).status).toBe(200);
    expect((await put(LOCAL, {trustedIssuers: [own], emailAuthority: OWN})).status).toBe(400);
    expect((await put(LOCAL, {trustedIssuers: [account, changed]})).status).toBe(200);
  });

  it('no service can be added whose people could pass for the owner', async () => {
    await store.claimOwnership(`${OWN}#cy#2`);
    const other = await mintIdentityKeypair('other');
    const list = [...(await store.getInstanceConfig()).trustedIssuers, {issuer: `${OWN}#cy`, jwks: {keys: [other.publicJwk]}}];
    expect((await put(LOCAL, {trustedIssuers: list})).status).toBe(400);
  });
});

it('a server without the app works as it did: the first sign-in claims, and its secret repairs', async () => {
  app = started(false);
  expect((await put(await as(ADA), {ownerSubject: ADA})).status).toBe(200);
  expect((await put({...await as(BEN), ...yes(BEN, ADA)}, {ownerSubject: BEN})).status).toBe(403);
  expect((await put({...LOCAL, ...await as(CY)}, {ownerSubject: CY, guestAccess: 'off'})).status).toBe(200);
  expect(await store.getInstanceConfig()).toMatchObject({ownerSubject: CY, guestAccess: 'off'});
  expect((await put(LOCAL, {trustedIssuers: [{issuer: DEFAULT_ACCOUNT_URL}]})).status).toBe(200);
});

it('the app and the server make the same proof', () => {
  const vectors = JSON.parse(readFileSync(new URL('./testUtils/fixtures/ownerChange.json', import.meta.url), 'utf8')) as
    {secret: string; seconds: number; subject: string; owner: string | null; header: string}[];
  expect(vectors).toHaveLength(3);
  for (const {secret, seconds, subject, owner: from, header} of vectors) {
    expect(ownerChangeProof(secret, seconds, subject, from)).toBe(header);
    expect(confirmsOwnerChange(header, secret, subject, from, seconds * 1000)).toBe(true);
  }
});

describe('a server that the app starts without the owner\'s secret', () => {
  it('doesn\'t start, and opens no library', async () => {
    expect(() => createApp(store, undefined, new PageHub(), {appStarted: true})).toThrow('secret');
    const dir = mkdtempSync(join(tmpdir(), 'ob-owner-change-'));
    try {
      for (const localOwnerSecret of [undefined, '']) await expect(startServer({dataDir: dir, appStarted: true, localOwnerSecret})).rejects.toThrow('secret');
      const env: NodeJS.ProcessEnv = {...process.env, OPENBOOK_SIDECAR: '1'};
      delete env.OPENBOOK_LOCAL_OWNER_SECRET;
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/bin.ts', '--data-dir', dir, '--socket', join(dir, 's')], {
        env, stdio: ['pipe', 'ignore', 'pipe'],
      });
      let said = '';
      child.stderr.on('data', (chunk) => { said += String(chunk); });
      expect(await new Promise((resolve) => child.on('exit', resolve))).not.toBe(0);
      expect(said).toContain('the app must give its server the local owner\'s secret');
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});
