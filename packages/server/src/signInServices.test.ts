/**
 * The account service's keys come with the app. A library's own list of sign-in services
 * is for the other services: an entry for the account service neither counts nor can be set.
 */
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  DEFAULT_ACCOUNT_URL, DEFAULT_INSTANCE_CONFIG, LOCAL_OWNER_HEADER, mintIdentityKeypair, signIdentity,
  type IdentityKeypair, type InstanceConfig,
} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';
import {IdentityService} from './instanceConfig';
import {IDENTITY_HEADER} from './principal';
import {isAccountService} from './signInServices';
import {accountKeys} from './testUtils/accountKeys';

const SECRET = 'sign-in-services-secret';
const OTHER = 'https://sign-in.example';
const OWNER = `${DEFAULT_ACCOUNT_URL}#owner`;
const BUILT_IN = DEFAULT_INSTANCE_CONFIG.trustedIssuers[0];
const LOCAL = {[LOCAL_OWNER_HEADER]: SECRET};
const WRITTEN_OTHERWISE = [
  'HTTPS://Account.Book.Pub', `${DEFAULT_ACCOUNT_URL}/`, `${DEFAULT_ACCOUNT_URL}:443`, 'https://account.book.pub.',
  'http://account.book.pub', ` ${DEFAULT_ACCOUNT_URL} `, `${DEFAULT_ACCOUNT_URL}#owner`, `${DEFAULT_ACCOUNT_URL}/other?x=1`,
  'account.book.pub', 'account.book.pub:443', 'https://x@account.book.pub', 'https://account\u3002book\u3002pub',
];

let db: PgliteDb;
let store: PageStore;
/** The account service's keys, and keys it doesn't publish. */
let account: IdentityKeypair;
let unpublished: IdentityKeypair;
let now: number;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  db = await PgliteDb.create('memory://');
  store = new PageStore(db);
  await store.migrate();
  account = await mintIdentityKeypair('account');
  unpublished = await mintIdentityKeypair('unpublished');
  now = Date.now();
  const identity = new IdentityService(store, {
    now: () => now, fetchImpl: (url) => accountKeys({keys: [account.publicJwk]}).fetchImpl!(url),
  });
  app = createApp(store, undefined, new PageHub(), {identity, localOwnerSecret: SECRET});
});
afterEach(() => store.close());

/** As an earlier version can have left it. */
const stored = (policy: Record<string, unknown>) => db.query(
  'INSERT INTO settings (key, value) VALUES (\'instance\', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [JSON.stringify(policy)],
);
const signedIn = async (keys: IdentityKeypair, {iss = DEFAULT_ACCOUNT_URL, sub = 'owner', email}: {iss?: string; sub?: string; email?: string} = {}) => ({
  [IDENTITY_HEADER]: await signIdentity(keys.privateKey, {
    iss, sub, name: sub, email, iat: Math.floor(now / 1000) - 30, exp: Math.floor(now / 1000) + 7200, jti: `${iss}-${sub}`,
  }, keys.publicJwk.kid),
});
const read = (headers: Record<string, string>, path = '/api/instance') => app.request(path, {headers});
const change = (headers: Record<string, string>, patch: unknown) => app.request('/api/instance', {
  method: 'PUT', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers}, body: JSON.stringify(patch),
});
const entryOf = (keys: IdentityKeypair, issuer = DEFAULT_ACCOUNT_URL) => ({issuer, jwks: {keys: [keys.publicJwk]}});
const services = async () => (await store.getInstanceConfig()).trustedIssuers;

describe('signing in with the account service', () => {
  it.each([['before', {}], ['after', {ownerSubject: OWNER}]])('takes its keys from the app, %s a claim, whatever the library has stored', async (_, policy) => {
    await stored({...policy, trustedIssuers: [entryOf(unpublished), entryOf(unpublished, OTHER)]});

    expect((await read(await signedIn(unpublished))).status).toBe(401);
    const mine = await (await read(await signedIn(account))).json();
    expect(mine.you).toMatchObject({subject: OWNER, verifiedVia: 'jws'});
    expect(mine.youRole).toBe('ownerSubject' in policy ? 'owner' : null);
    expect((await change(await signedIn(unpublished), {ownerSubject: OWNER})).status).toBe(401);
    expect(await services()).toEqual([BUILT_IN, entryOf(unpublished, OTHER)]);
  });

  it('follows the keys the service publishes', async () => {
    await store.updateInstanceConfig({ownerSubject: OWNER});
    const before = account;
    expect((await read(await signedIn(before))).status).toBe(200);
    account = await mintIdentityKeypair('account-2');
    now += 11 * 60 * 1000;
    expect((await read(await signedIn(account))).status).toBe(200);
    expect((await read(await signedIn(before))).status).toBe(401);
  });

  it('reads a stored entry as the app\'s own, however its address is written', async () => {
    for (const issuer of WRITTEN_OTHERWISE) {
      await stored({ownerSubject: OWNER, trustedIssuers: [entryOf(unpublished, issuer)], emailAuthority: issuer});

      expect(await store.ensureInstanceId()).toBeTruthy(); // as at each start
      expect(await services(), issuer).toEqual([BUILT_IN]);
      expect((await read(await signedIn(unpublished, {iss: issuer}))).status, issuer).toBe(401);
      expect(await (await read(await signedIn(account), '/api/access')).json(), issuer)
        .toMatchObject({trustedIssuers: [DEFAULT_ACCOUNT_URL], emailAuthority: DEFAULT_ACCOUNT_URL});
    }
  });

  it('confirms an email invitation again where another spelling was stored', async () => {
    await stored({ownerSubject: OWNER, trustedIssuers: [BUILT_IN, entryOf(unpublished, WRITTEN_OTHERWISE[0])], emailAuthority: WRITTEN_OTHERWISE[0]});
    await store.addMember({email: 'dora@example.com', role: 'viewer', status: 'invited'});

    const dora = await signedIn(account, {sub: 'dora', email: 'dora@example.com'});
    expect(await (await read(dora)).json()).toMatchObject({youRole: 'viewer'});
  });
});

describe('a library\'s list of sign-in services', () => {
  it('can\'t set keys for the account service, however its address is written', async () => {
    const before = await store.getInstanceConfig();
    for (const issuer of [DEFAULT_ACCOUNT_URL, ...WRITTEN_OTHERWISE]) {
      const res = await change(LOCAL, {trustedIssuers: [BUILT_IN, entryOf(unpublished, issuer)]});
      expect(res.status, issuer).toBe(400);
      expect(await res.text()).toContain('comes with the app, so it can\'t have other values');
      await expect(store.updateInstanceConfig({trustedIssuers: [entryOf(unpublished, issuer)]})).rejects.toThrow('comes with the app');
    }
    expect(await store.getInstanceConfig()).toEqual(before);
  });

  const REFUSED: [string, unknown][] = [
    ['another key address', {trustedIssuers: [{...BUILT_IN, jwksUrl: `${OTHER}/keys`}]}],
    ['another address for ended sign-ins', {trustedIssuers: [{...BUILT_IN, revocationsUrl: `${OTHER}/ended`}]}],
    ['ended sign-ins of its own', {trustedIssuers: [{...BUILT_IN, revocations: {iss: DEFAULT_ACCOUNT_URL, revocations: []}}]}],
    ['something else than a list', {trustedIssuers: 'all'}],
    ['an entry without an issuer', {trustedIssuers: [BUILT_IN, {jwksUrl: OTHER}]}],
  ];
  it(`can't hold ${REFUSED.map(([what]) => what).join(', ')}`, async () => {
    await store.updateInstanceConfig({ownerSubject: OWNER});
    const before = await store.getInstanceConfig();
    for (const headers of [LOCAL, await signedIn(account)]) {
      for (const [what, patch] of REFUSED) expect((await change(headers, patch)).status, what).toBe(400);
    }
    expect(await store.getInstanceConfig()).toEqual(before);
  });

  it('leaves the library as it was when a claim brings such an entry', async () => {
    const claim = await change({...LOCAL, ...await signedIn(account)}, {ownerSubject: OWNER, trustedIssuers: [entryOf(unpublished)]});
    expect(claim.status).toBe(400);
    expect((await store.getInstanceConfig()).ownerSubject).toBeUndefined();
  });

  it('holds the owner\'s other services, next to the account service', async () => {
    await store.updateInstanceConfig({ownerSubject: OWNER});
    const owner = await signedIn(account);
    const person = await signedIn(unpublished, {iss: OTHER, sub: 'dora'});

    for (const ours of [BUILT_IN, {issuer: DEFAULT_ACCOUNT_URL}]) {
      expect((await change(owner, {trustedIssuers: [ours, entryOf(unpublished, OTHER)]})).status).toBe(200);
      expect((await (await read(person)).json()).you).toMatchObject({subject: `${OTHER}#dora`, verifiedVia: 'jws'});
      expect(await services()).toEqual([BUILT_IN, entryOf(unpublished, OTHER)]);
      expect((await change(owner, {trustedIssuers: [ours]})).status).toBe(200);
      expect((await read(person)).status).toBe(401);
    }
  });

  it.each([
    ['a new library', undefined],
    ['a library whose owner leaves it out', {ownerSubject: `${OTHER}#owner`}],
    ['a library that an earlier version left without it', {ownerSubject: `${OTHER}#owner`, trustedIssuers: [{issuer: OTHER}], emailAuthority: OTHER}],
  ])('can do without the account service, until it is added as it comes: %s', async (_, policy) => {
    if (policy) await stored(policy);
    expect((await change(LOCAL, {trustedIssuers: [entryOf(unpublished, OTHER)], emailAuthority: OTHER})).status).toBe(200);
    if (!policy) expect((await change(await signedIn(unpublished, {iss: OTHER}), {ownerSubject: `${OTHER}#owner`})).status).toBe(200);
    const owner = await signedIn(unpublished, {iss: OTHER});
    expect((await read(await signedIn(account))).status).toBe(401);
    expect((await change(owner, {trustedIssuers: [entryOf(unpublished, OTHER)]})).status).toBe(200);
    expect(await services()).toEqual([entryOf(unpublished, OTHER)]);
    expect((await change(owner, {trustedIssuers: [entryOf(unpublished, OTHER), entryOf(unpublished)]})).status).toBe(400);
    expect((await read(await signedIn(unpublished))).status).toBe(401);

    expect((await change(owner, {trustedIssuers: [{issuer: DEFAULT_ACCOUNT_URL}, entryOf(unpublished, OTHER)]})).status).toBe(200);
    expect((await read(await signedIn(account))).status).toBe(200);
  });

  it('asks for the service that confirms email addresses, when the one it had is left out', async () => {
    const own = [entryOf(unpublished, OTHER)];
    const left = await change(LOCAL, {trustedIssuers: own});
    expect(left.status).toBe(400);
    expect(await left.text()).toContain('set emailAuthority to one of them too');
    expect(await services()).toEqual([BUILT_IN]);

    await stored({trustedIssuers: own});
    const claim = await change(await signedIn(unpublished, {iss: OTHER}), {ownerSubject: `${OTHER}#owner`});
    expect(claim.status).toBe(400);
    expect(await claim.text()).toContain('set emailAuthority to one of them too');
    expect((await store.getInstanceConfig()).ownerSubject).toBeUndefined();
  });

  it('opens with a stored list that can\'t be read', async () => {
    for (const trustedIssuers of ['all', null, {}]) {
      await stored({trustedIssuers});
      expect(await services()).toEqual([BUILT_IN]);
    }
    await stored({trustedIssuers: [null, {jwksUrl: OTHER}, BUILT_IN]} satisfies Record<keyof Pick<InstanceConfig, 'trustedIssuers'>, unknown>);
    expect(await services()).toEqual([BUILT_IN]);
  });
});

it('tells other addresses from the account service\'s', () => {
  for (const issuer of ['https://account.book.pub.example', 'https://book.pub', 'https://account-book.pub', 'https://account.book.pub@sign-in.example', '', null, 4]) {
    expect(isAccountService(issuer)).toBe(false);
  }
});
