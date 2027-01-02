import React from 'react';
import {afterEach, beforeEach, describe, expect, it, vi, type Mock} from 'vitest';
import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {createNamespacedKeyStore, decodeIdentity, getIdentityCredential, HttpDataClient, identityFor, mintSiteKeypair, setIdentityToken, setServerUrlOverride, type FetchLike} from '@book.dev/sdk';
import {AccountProvider, readActiveAccountId, useAccount} from '../AccountProvider';
import {ForwardingProvider, useForwarding} from '../ForwardingProvider';
import {PlatformCapabilitiesProvider, type PlatformCapabilities} from '../PlatformCapabilitiesProvider';
import {PreferencesProvider} from '../PreferencesProvider';
import {LibraryProvider} from '../LibraryProvider';
import {pageLinkUrl} from '@/lib/pageActions';

// The accounts, the web address and its connection are real. Stand-ins: the account
// service, the relay's socket and the library's server.

const ISSUER = 'https://account.book.pub';
const h = vi.hoisted(() => ({
  library: {} as {owner: string | null; off: boolean; policy: {audience?: string; requireAudience?: boolean}},
  /** What the library on this device says instead, when asked who owns it. */
  says: null as null | (() => Response),
  /** Runs before the library on this device changes anything. */
  changing: null as null | (() => Promise<void>),
  /** What the app's own question comes to. Set where the app runs the library's server. */
  own: null as null | Mock<(identity: string, language: string) => Promise<'done' | 'already' | 'no'>>,
  /** What was changed in the library on this device. */
  changes: [] as object[],
  /** The library that the window shows: the one on this device, unless a test says otherwise. */
  data: {getInstanceInfo: vi.fn(), setInstancePolicy: vi.fn()} as {getInstanceInfo: Mock; setInstancePolicy: Mock; connectionBaseUrl?: string},
  /** A real client in its place. */
  client: null as object | null,
  /** As in the web app: the accounts stay while the library changes. Else they start anew. */
  accountsStay: false,
}));
vi.mock('@/data/DataProvider', () => ({useData: () => h.client ?? h.data, useOptionalData: () => (h.accountsStay ? null : h.client ?? h.data)}));
vi.mock('@/components/ui/toast', () => ({showToast: vi.fn()}));
vi.mock('../HudProvider', () => ({useHud: () => ({setHud: vi.fn()})}));

const b64 = (value: object): string => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const whoIs = (jws: string | null | undefined): string | null => {
  const claims = decodeIdentity(jws ?? '')?.claims;
  return claims ? `${claims.iss}#${claims.sub}` : null;
};
const info = (you = whoIs(getIdentityCredential().jws)) => ({
  ownerSubject: h.library.owner, claimed: h.library.owner !== null, localOwner: true, webAddressOff: h.library.off, ...h.library.policy,
  you: you ? {verifiedVia: 'jws', subject: you} : {verifiedVia: 'local', subject: 'local'},
});
const setPolicy = (patch: {ownerSubject?: string; audience?: string; requireAudience?: boolean}) => {
  if (patch.ownerSubject) h.library.owner = patch.ownerSubject;
  return {ownerSubject: h.library.owner, ...patch};
};
/** The way to the library on this device. */
const localFetch: FetchLike = async (input, init) => {
  const jws = took('here', input, init);
  const patch = init?.method === 'PUT' ? JSON.parse(String(init.body)) as {ownerSubject?: string; webAddressOff?: boolean; audience?: string; requireAudience?: boolean} : null;
  if (patch?.webAddressOff !== undefined) h.library.off = patch.webAddressOff;
  else if (patch) {
    await h.changing?.();
    h.changes.push(patch);
    const {audience, requireAudience} = {...h.library.policy, ...patch};
    h.library.policy = {audience, requireAudience};
    return answer(200, setPolicy(patch));
  }
  return h.says?.() ?? answer(200, info(whoIs(jws)));
};
/** Every identity a library's server was sent, and to whom it is made out. Null: to nobody. */
let received: Array<{server: string; to: string | null; sub: string}>;
/** Notes the identity of a request, in its headers or in its address, and returns it. */
function took(server: string, input: Parameters<FetchLike>[0], init?: RequestInit): string | null {
  const jws = new Headers(init?.headers).get('X-OpenBook-Identity') ?? new URL(String(input), 'http://here').searchParams.get('identity');
  const claims = decodeIdentity(jws ?? '')?.claims;
  if (claims) received.push({server, to: (claims.aud as string | undefined) ?? null, sub: String(claims.sub)});
  return jws;
}
const answer = (status: number, body: unknown): Response => new Response(JSON.stringify(body), {status});

/** Every address there is, and whose. */
let sites: Array<{id: string; host: string; publicKey: string; owner: string}>;
let secrets: Map<string, string>;
let network: boolean;
/** The account service can say who somebody is. */
let identities: boolean;
/** Whom it was asked to make identities out to. */
let asked: Array<string | null>;
/** The servers it makes identities out to besides a person's own address. */
let names: Set<string>;
/** It leaves the name out without saying so. */
let nameless: boolean;
/** The libraries on everybody's list. */
let listed: Array<{id: string; icon: string; name: string; serverUrl: string | null}> | null;
/** Holds its answer back until it resolves. */
let saying: ((aud: string | null) => Promise<void> | undefined) | null;
/** The keychain can't be read. */
let locked: boolean;
let refused: Set<string>;
/** Holds the relay's look at the address back until it resolves. */
let settingUp: Promise<void> | null;
/** Holds back storing the key of a sign-in. */
let storing: (() => Promise<void>) | null;
/** Holds back deleting the key of an account. */
let deleting: Promise<void> | null;

class Socket {
  static open: Socket[] = [];
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  onmessage: ((event: {data: string}) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly site: string;
  constructor(url: string) {
    this.site = new URL(url).searchParams.get('site')!;
    Socket.open.push(this);
    setTimeout(() => this.onmessage?.({data: JSON.stringify({t: 'ready', siteId: this.site})}), 0);
  }
  send(): void { /* nobody listens */ }
  close(): void {
    this.readyState = 3;
    Socket.open = Socket.open.filter((socket) => socket !== this);
    this.onclose?.();
  }
}
const onTheWeb = (): string[] => Socket.open.map((socket) => sites.find((site) => site.id === socket.site)!.host);

/** A key is "<person>-<anything>". */
const accountService: typeof fetch = async (input, init) => {
  if (!network) throw new TypeError('fetch failed');
  const {pathname, searchParams} = new URL(String(input), 'http://localhost');
  const key = new Headers(init?.headers).get('authorization')?.slice(7) ?? '';
  if (refused.has(key)) return answer(401, {error: 'unauthorized'});
  const person = key.split('-')[0];
  if (pathname === '/api/settings') return answer(200, listed ? {settings: {libraries: listed, librariesHeard: true}, updatedAt: '2027-01-01T00:00:00Z'} : {settings: {}, updatedAt: null});
  if (pathname === '/api/identity/token') {
    if (!identities) return answer(503, {error: 'unavailable'});
    const aud = searchParams.get('aud') ?? undefined;
    asked.push(aud ?? null);
    await saying?.(aud ?? null);
    if (aud && aud !== `${person}.book.cloud` && !names.has(aud)) return answer(400, {error: 'not a name of yours'});
    const claims = {aud: nameless ? undefined : aud, iss: ISSUER, sub: person, name: person, email: `${person}@example.com`, exp: Math.floor(Date.now() / 1000) + 3600};
    return answer(200, {identity: `${b64({alg: 'EdDSA', typ: 'JWT'})}.${b64(claims)}.sig`, expiresAt: new Date(claims.exp * 1000).toISOString()});
  }
  if (pathname === '/api/sites' && init?.method !== 'POST') return answer(200, {sites: sites.filter((one) => one.owner === person).map((one) => ({...one, prefix: person}))});
  if (pathname === '/api/sites') {
    const keys = await mintSiteKeypair();
    const site = {id: `s${sites.length}`, host: `${person}.book.cloud`, publicKey: keys.publicKey, owner: person};
    sites.push(site);
    return answer(201, {site: {...site, prefix: person}, privateKey: keys.privateKey});
  }
  if (pathname === '/api/sites/challenge') return answer(200, {nonce: 'n', ts: Date.now()});
  const body = JSON.parse(String(init?.body ?? '{}')) as {siteId?: string; publicKey?: string};
  const site = sites.find((one) => one.id === body.siteId || one.publicKey === body.publicKey);
  if (site && site.owner !== person) return answer(403, {error: 'not yours'});
  if (pathname === '/api/sites/reattach') {
    await settingUp;
    return answer(200, {});
  }
  if (pathname === '/api/sites/attach-ticket') return answer(200, {ticket: 't', relayBase: 'wss://relay.test', host: site!.host, region: 'sin1'});
  return answer(200, {site: {visibility: 'restricted'}});
};

/** As the app's shell: another library starts everything about the open one anew. */
let reopen = (): void => undefined;
function Shell({children}: {children: React.ReactNode}) {
  const [opened, setOpened] = React.useState(0);
  reopen = () => setOpened((count) => count + 1);
  return <React.Fragment key={opened}>{children}</React.Fragment>;
}

/** Counts the tests. */
let test = 0;
/** For an app of this test only: one that is still at work when its test ends gets no further answer. */
function forThisTest<A extends unknown[], R>(answers: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  const mine = test;
  return (...args) => (test === mine ? answers(...args) : new Promise<R>(() => undefined));
}

/** Opens the app, on the settings and keys that the last one left. */
function openApp(more: PlatformCapabilities = {}) {
  const backend = {
    get: forThisTest(async (key: string) => secrets.get(key) ?? null),
    set: forThisTest(async (key: string, value: string) => void secrets.set(key, value)),
    delete: forThisTest(async (key: string) => void secrets.delete(key)),
  };
  const keysOf = (getAccountId: () => string | null) => createNamespacedKeyStore({
    backend,
    baseKey: 'site',
    getAccountId,
  });
  const platform: PlatformCapabilities = {
    ...more,
    ownLibrary: h.own ?? undefined,
    account: {secretStore: {
      get: async (id) => {
        if (locked) throw new Error('the keychain is locked');
        return secrets.get(`token ${id}`) ?? null;
      },
      set: async (id, key) => {
        await storing?.();
        secrets.set(`token ${id}`, key);
      },
      delete: async (id) => {
        await deleting;
        secrets.delete(`token ${id}`);
      },
    }},
    forwarding: {keyStore: keysOf(readActiveAccountId), keyStoreFor: (id) => keysOf(() => id), localFetch: forThisTest(localFetch)},
  };
  return renderHook(() => ({account: useAccount(), web: useForwarding()}), {
    wrapper: ({children}: {children: React.ReactNode}) => (
      <PreferencesProvider>
        <PlatformCapabilitiesProvider value={platform}>
          <LibraryProvider>
            {h.accountsStay
              ? <AccountProvider><Shell><ForwardingProvider>{children}</ForwardingProvider></Shell></AccountProvider>
              : <Shell><AccountProvider><ForwardingProvider>{children}</ForwardingProvider></AccountProvider></Shell>}
          </LibraryProvider>
        </PlatformCapabilitiesProvider>
      </PreferencesProvider>
    ),
  });
}
type App = ReturnType<typeof openApp>;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 150)); });

async function signIn({result}: App, key: string): Promise<string> {
  act(() => result.current.account.submitCode(key));
  await waitFor(() => expect(result.current.account.token).toBe(key));
  return result.current.account.activeAccountId!;
}

/** Mira's library is on the web; then Mira goes on with the account of the firm. */
async function sharedByMira(): Promise<{app: App; mira: string; firm: string}> {
  const app = openApp();
  const mira = await signIn(app, 'mira-1');
  await act(async () => app.result.current.web.enable());
  await waitFor(() => expect(app.result.current.web.publishedHost).toBe('mira.book.cloud'));
  const firm = await signIn(app, 'firm-1');
  await settle();
  expect(onTheWeb()).toEqual(['mira.book.cloud']);
  expect(app.result.current.account.activeAccountId).toBe(firm);
  return {app, mira, firm};
}
const agrees = async (): Promise<boolean> => true;
const RECORD = 'openbook.forwarding.account';
const change = (key: string, to: (value: never) => unknown): void =>
  localStorage.setItem(key, JSON.stringify(to(JSON.parse(localStorage.getItem(key)!) as never)));
/** The account is gone from this device, as if signed out before the app was updated. */
const forget = (id: string): void => change('openbook.accounts', (rows: Array<{id: string}>) => rows.filter((row) => row.id !== id));
const changeRow = (id: string, to: object): void =>
  change('openbook.accounts', (rows: Array<{id: string}>) => rows.map((row) => (row.id === id ? {...row, ...to} : row)));
/** Quits the app and opens it again. */
async function restart(app: App, status = network ? 'connected' : 'error', closed = (): void => undefined): Promise<App> {
  app.unmount();
  expect(onTheWeb()).toEqual([]);
  closed();
  const again = openApp();
  await waitFor(() => expect(again.result.current.account.status).toBe(status));
  await settle();
  return again;
}
/** The address goes on the web, and no other one before it. */
async function comesOn({result}: App, host: string): Promise<void> {
  await waitFor(() => expect(onTheWeb()).not.toEqual([]));
  expect(onTheWeb()).toEqual([host]);
  await waitFor(() => expect(result.current.web.publishedHost).toBe(host));
}

beforeEach(() => {
  test += 1;
  localStorage.clear();
  h.library.owner = null;
  h.library.off = false;
  h.library.policy = {};
  h.says = null;
  h.changing = null;
  h.own = null;
  h.changes = [];
  h.client = null;
  identityFor(null);
  h.data.connectionBaseUrl = '';
  h.data.getInstanceInfo.mockReset().mockImplementation(async () => info());
  h.data.setInstancePolicy.mockReset().mockImplementation(async (patch: object) => setPolicy(patch));
  settingUp = null;
  storing = null;
  deleting = null;
  sites = [];
  secrets = new Map();
  network = true;
  identities = true;
  asked = [];
  names = new Set();
  nameless = false;
  listed = null;
  saying = null;
  received = [];
  locked = false;
  refused = new Set();
  Socket.open = [];
  vi.stubGlobal('fetch', vi.fn(accountService));
  vi.stubGlobal('WebSocket', Socket);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setIdentityToken(null);
  localStorage.clear();
});

describe('the web address stays with the account that turned it on', () => {
  it('after a restart with another account in use', async () => {
    const {app} = await sharedByMira();
    const again = await restart(app);
    await comesOn(again, 'mira.book.cloud');
    expect(sites.map((site) => site.owner)).toEqual(['mira']);
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
  });

  it('after a restart of an app that did not record the account yet', async () => {
    const {app} = await sharedByMira();
    localStorage.removeItem(RECORD);
    const again = await restart(app);
    await comesOn(again, 'mira.book.cloud');
    expect(again.result.current.web.waitsFor).toBeNull();
    // A library without an owner is that of the account in use, as before.
    localStorage.removeItem(RECORD);
    h.library.owner = null;
    await comesOn(await restart(again), 'firm.book.cloud');
  });

  it('off, while nothing is recorded and the library’s owner isn’t signed in here', async () => {
    const {app, mira} = await sharedByMira();
    localStorage.removeItem(RECORD);
    forget(mira);
    const again = await restart(app);
    expect(onTheWeb()).toEqual([]);
    expect(localStorage.getItem(RECORD)).toBeNull();
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    expect(again.result.current.web.waitsFor).toEqual({reason: 'signIn', account: null, id: null});
    // "Publish" in the Share dialog is not a choice of account while it is on.
    await act(async () => again.result.current.web.enable());
    await settle();
    expect(onTheWeb()).toEqual([]);
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    // The owner's sign-in is.
    await signIn(again, 'mira-2');
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(again.result.current.web.waitsFor).toBeNull();
  });

  it('or goes to the one in use when a person turns it off and on', async () => {
    const {app, mira} = await sharedByMira();
    localStorage.removeItem(RECORD);
    forget(mira);
    const again = await restart(app);
    await act(async () => again.result.current.web.disable());
    await act(async () => again.result.current.web.enable());
    await waitFor(() => expect(onTheWeb()).toEqual(['firm.book.cloud']));
  });

  it.each<[string, () => Response]>([
    ['answers with an error', () => answer(500, {error: 'internal'})],
    ['does not answer', () => { throw new Error('ipc connect failed'); }],
    ['won’t say who its owner is', () => answer(200, {ownerSubject: null, claimed: true})],
    ['answers with something else', () => answer(200, {})],
  ])('is asked for again when the library %s', async (_, says) => {
    const {app} = await sharedByMira();
    localStorage.removeItem(RECORD);
    h.says = says;
    const again = await restart(app);
    expect(onTheWeb()).toEqual([]);
    expect(localStorage.getItem(RECORD)).toBeNull();
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    h.says = null;
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']), {timeout: 5000});
    await waitFor(() => expect(again.result.current.web.error).toBeNull());
    expect(sites).toHaveLength(1);
  }, 15_000);

  it('without claiming the library, or handing it over, when that account has no subject', async () => {
    const {app, mira} = await sharedByMira();
    changeRow(mira, {subject: null});
    const first = await restart(app);
    await comesOn(first, 'mira.book.cloud');
    expect(localStorage.getItem(RECORD)).toContain(`${ISSUER}#mira`); // what is known stays
    change(RECORD, (record: object) => ({...record, subject: null}));
    const again = await restart(first);
    // Whose address it is, nobody knows until the library's owner is seen there again.
    expect(onTheWeb()).toEqual([]);
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    // Without an owner the library isn't served at all, and not the firm's either.
    h.library.owner = null;
    const last = await restart(again);
    expect(onTheWeb()).toEqual([]);
    expect(h.library.owner).toBeNull();
    expect(last.result.current.web.claimRefusal).toBe('unverified');
    last.unmount();
    // Nor is the firm asked when only the entry of the library's owner lacks it.
    h.library.owner = `${ISSUER}#mira`;
    localStorage.removeItem(RECORD);
    const other = openApp();
    await waitFor(() => expect(other.result.current.account.status).toBe('connected'));
    await settle();
    expect(onTheWeb()).toEqual([]);
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
  });

  it('without going to whoever signs in to that account’s nameless entry', async () => {
    const {app, mira, firm} = await sharedByMira();
    forget(firm);
    localStorage.setItem('openbook.accounts.active', mira);
    changeRow(mira, {subject: null, email: null, name: 'account.book.pub', needsSignIn: true});
    change(RECORD, (record: object) => ({...record, subject: null}));
    h.library.owner = null;
    refused.add('mira-1');
    const again = await restart(app, 'error');
    expect(await signIn(again, 'firm-2')).toBe(mira); // the entry is taken over
    await settle();
    expect(JSON.parse(localStorage.getItem(RECORD)!)).toMatchObject({id: mira, subject: null});
    expect(h.library.owner).toBeNull();
    expect(onTheWeb()).toEqual([]);
  });

  it('and a library without an owner waits for a switch to it', async () => {
    const {app, mira} = await sharedByMira();
    h.library.owner = null;
    const again = await restart(app);
    expect(onTheWeb()).toEqual([]);
    expect(h.library.owner).toBeNull();
    expect(again.result.current.web.waitsFor).toEqual({reason: 'switch', account: 'mira@example.com', id: mira});
    act(() => again.result.current.account.setActiveAccount(mira));
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']), {timeout: 4000});
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    expect(again.result.current.web.waitsFor).toBeNull();
  });

  it('and says so when that account is listed but its key is gone', async () => {
    const {app, mira} = await sharedByMira();
    const again = await restart(app, 'connected', () => void secrets.delete(`token ${mira}`));
    expect(onTheWeb()).toEqual([]);
    expect(again.result.current.web.waitsFor).toEqual({reason: 'signIn', account: 'mira@example.com', id: mira});
    await signIn(again, 'mira-2');
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(again.result.current.web.waitsFor).toBeNull();
  });

  it.each([true, false])('and says so when that account is signed in only for its identity (recorded: %s)', async (recorded) => {
    const {app, mira} = await sharedByMira();
    if (!recorded) localStorage.removeItem(RECORD);
    changeRow(mira, {identityOnly: true});
    const again = await restart(app);
    expect(onTheWeb()).toEqual([]);
    expect(again.result.current.web.waitsFor).toEqual({reason: 'noAddress', account: 'mira@example.com', id: mira});
  });

  it('and shows no old error beside that', async () => {
    const {app, mira} = await sharedByMira();
    network = false;
    const again = await restart(app);
    await waitFor(() => expect(again.result.current.web.status).toBe('stalled'), {timeout: 5000});
    expect(again.result.current.web.error).toBeTruthy();
    act(() => again.result.current.account.removeAccount(mira));
    await waitFor(() => expect(again.result.current.web.waitsFor).toBeTruthy());
    await settle();
    expect(again.result.current.web).toMatchObject({status: 'offline', error: null, errorClass: null});
  }, 15_000);

  it('and can come back after it was removed while its key couldn’t be read', async () => {
    const {app, mira} = await sharedByMira();
    const again = await restart(app);
    locked = true;
    act(() => again.result.current.account.removeAccount(mira));
    await waitFor(() => expect(again.result.current.account.accounts).toHaveLength(1));
    expect(onTheWeb()).toEqual([]);
    locked = false;
    await signIn(again, 'mira-2');
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
  });

  it.each([['signOut', 'mira@example.com'], ['removeAccount', null]] as const)('and goes off the web when that account, in use, leaves while another sign-in arrives (%s)', async (leave, name) => {
    const app = openApp();
    const mira = await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    let go = (): void => undefined;
    const held = vi.fn(() => new Promise<void>((done) => { go = done; }));
    storing = held;
    act(() => app.result.current.account.submitCode('firm-1'));
    await waitFor(() => expect(held).toHaveBeenCalled());
    act(() => app.result.current.account[leave](mira));
    await waitFor(() => expect(onTheWeb()).toEqual([])); // before the firm is in use
    await waitFor(() => expect(h.library.off).toBe(true));
    expect(app.result.current.account.accounts).toEqual([]);
    go();
    await waitFor(() => expect(app.result.current.account).toMatchObject({token: 'firm-1', status: 'connected'}));
    await settle();
    expect(app.result.current.account.accounts.map((one) => one.email)).toEqual(['firm@example.com']);
    expect(whoIs(getIdentityCredential().jws)).toBe(`${ISSUER}#firm`); // the removal took only its own identity along
    // The firm neither serves that address nor gets one, and the library stays Mira's.
    expect(onTheWeb()).toEqual([]);
    expect(sites.map((site) => site.owner)).toEqual(['mira']);
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    expect(app.result.current.web.waitsFor).toEqual({reason: 'signIn', account: name, id: null});
    storing = null;
    await signIn(app, 'mira-2');
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(sites).toHaveLength(1);
    expect(h.library.off).toBe(false);
  });

  it.each(['signOut', 'removeAccount'] as const)('and goes off the web before its key is deleted, and is back after a new sign-in meanwhile (%s)', async (leave) => {
    const {app, mira} = await sharedByMira();
    let go = (): void => undefined;
    deleting = new Promise((done) => { go = done; });
    act(() => app.result.current.account[leave](mira));
    expect(onTheWeb()).toEqual([]); // at once
    await waitFor(() => expect(h.library.off).toBe(true));
    act(() => app.result.current.account.submitCode('mira-2'));
    await settle();
    expect(onTheWeb()).toEqual([]);
    go();
    await waitFor(() => expect(app.result.current.account.token).toBe('mira-2'));
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(secrets.get(`token ${mira}`)).toBe('mira-2');
    expect(h.library.off).toBe(false);
    expect(sites).toHaveLength(1);
  });

  describe('when the app ends, or a window opens, while the key of the account is being deleted', () => {
    /** Neither on the web, nor signed in, nor able to come back by itself. */
    const gone = (app: App, mira: string): void => {
      expect(onTheWeb()).toEqual([]);
      expect(h.library.off).toBe(true);
      expect(localStorage.getItem('openbook.forwarding.signedOut')).toBe(mira);
      expect(app.result.current.account.accounts.map((account) => account.id)).not.toContain(mira);
      expect(app.result.current.web.waitsFor).toMatchObject({reason: 'signIn', account: 'mira@example.com'});
    };
    const backAfterSignIn = async (app: App): Promise<void> => {
      await signIn(app, 'mira-2');
      await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
      expect(h.library.off).toBe(false);
      expect(sites).toHaveLength(1);
    };
    /** The app is gone before the key is. */
    const cutShort = async (app: App, id: string): Promise<App> => {
      deleting = new Promise(() => undefined);
      act(() => app.result.current.account.signOut(id));
      await waitFor(() => expect(h.library.off).toBe(true));
      app.unmount();
      deleting = null;
      expect(secrets.has(`token ${id}`)).toBe(true);
      const again = openApp();
      await settle();
      return again;
    };

    it('stays off the web and signed out, with no other account', async () => {
      const app = openApp();
      const mira = await signIn(app, 'mira-1');
      await act(async () => app.result.current.web.enable());
      await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
      const again = await cutShort(app, mira);
      gone(again, mira);
      expect(again.result.current.account).toMatchObject({activeAccountId: null, status: 'disconnected', accounts: []});
      expect(secrets.has(`token ${mira}`)).toBe(false); // and the key is deleted now
      await backAfterSignIn(again);
    });

    it('stays off the web with another account in use', async () => {
      const {app, mira, firm} = await sharedByMira();
      const again = await cutShort(app, mira);
      gone(again, mira);
      await waitFor(() => expect(again.result.current.account).toMatchObject({activeAccountId: firm, status: 'connected'}));
      expect(secrets.has(`token ${mira}`)).toBe(false);
      await backAfterSignIn(again);
    });

    it('stays off the web in a new window, also after the key is deleted', async () => {
      const {app, mira} = await sharedByMira();
      let go = (): void => undefined;
      deleting = new Promise((done) => { go = done; });
      act(() => app.result.current.account.signOut(mira));
      await waitFor(() => expect(h.library.off).toBe(true));
      const other = openApp();
      await settle();
      gone(other, mira);
      go();
      await settle();
      gone(other, mira);
      gone(app, mira);
      expect(secrets.has(`token ${mira}`)).toBe(false);
      await backAfterSignIn(other);
    });
  });

  it('and leaves no removed account in use when the next one’s key can’t be read', async () => {
    const {app, mira, firm} = await sharedByMira();
    act(() => app.result.current.account.setActiveAccount(mira));
    await waitFor(() => expect(app.result.current.account.token).toBe('mira-1'));
    const again = await restart(app); // only the key in use has been read
    locked = true;
    act(() => again.result.current.account.removeAccount(mira));
    await waitFor(() => expect(again.result.current.account).toMatchObject({activeAccountId: null, token: null, status: 'disconnected'}));
    expect(onTheWeb()).toEqual([]);
    locked = false;
    // Its key was only locked away, so the other account needs no new sign-in.
    expect(again.result.current.account.accounts).toMatchObject([{id: firm, needsSignIn: false}]);
    act(() => again.result.current.account.setActiveAccount(firm));
    await waitFor(() => expect(again.result.current.account).toMatchObject({token: 'firm-1', status: 'connected'}));
    expect(onTheWeb()).toEqual([]);
  });

  it('when “Publish” is pressed during an outage, with the other account in use', async () => {
    const {app} = await sharedByMira();
    network = false;
    const again = await restart(app);
    const browser = vi.spyOn(window, 'open').mockReturnValue(null);
    await act(async () => again.result.current.web.enable());
    await settle();
    expect(browser).not.toHaveBeenCalled(); // and nobody is asked to sign in
    browser.mockRestore();
    network = true;
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']), {timeout: 5000});
    expect(sites).toHaveLength(1);
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
  }, 15_000);

  it('and goes off the web with it, saying whom to sign in as', async () => {
    const {app, mira} = await sharedByMira();
    act(() => app.result.current.account.signOut(mira));
    await waitFor(() => expect(onTheWeb()).toEqual([]));
    await settle();
    expect(onTheWeb()).toEqual([]);
    expect(app.result.current.web.waitsFor).toEqual({reason: 'signIn', account: 'mira@example.com', id: null});
    expect(app.result.current.web.publishedHost).toBeNull();
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    // Turning it off forgets the account.
    await act(async () => app.result.current.web.disable());
    expect(localStorage.getItem(RECORD)).toBeNull();
    expect(app.result.current.web.waitsFor).toBeNull();
  });

  it('and is not set up any more once that account has left', async () => {
    const {app, mira} = await sharedByMira();
    let go = (): void => undefined;
    settingUp = new Promise((done) => { go = done; });
    const again = await restart(app);
    expect(onTheWeb()).toEqual([]);
    act(() => again.result.current.account.signOut(mira));
    await settle();
    go();
    await settle();
    expect(onTheWeb()).toEqual([]);
    expect(again.result.current.web.waitsFor).toEqual({reason: 'signIn', account: 'mira@example.com', id: null});
  });

  it('when the connection is lost and has to be set up anew', async () => {
    const {app} = await sharedByMira();
    network = false;
    const again = await restart(app);
    expect(onTheWeb()).toEqual([]);
    network = true;
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']), {timeout: 5000});
    await waitFor(() => expect(again.result.current.web.error).toBeNull());
    expect(sites).toHaveLength(1);
  }, 15_000);

  it('while its key is refused: nothing is shared under the other account', async () => {
    const {app} = await sharedByMira();
    refused.add('mira-1');
    const again = await restart(app);
    expect(onTheWeb()).toEqual([]);
    expect(sites).toHaveLength(1);
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    await signIn(again, 'mira-2');
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(sites).toHaveLength(1);
  });

  it('when that account is no longer signed in here', async () => {
    const {app, mira, firm} = await sharedByMira();
    forget(mira);
    const again = await restart(app);
    expect(again.result.current.account.activeAccountId).toBe(firm);
    expect(onTheWeb()).toEqual([]);
    expect(sites).toHaveLength(1);
  });

  it('until a person turns it on with the other one', async () => {
    const {app} = await sharedByMira();
    await act(async () => app.result.current.web.disable());
    await act(async () => app.result.current.web.enable());
    await waitFor(() => expect(onTheWeb()).toEqual(['firm.book.cloud']));
    await comesOn(await restart(app), 'firm.book.cloud');
  });

  /** Mira is the first to sign in, while nobody can say who that is. */
  async function sharedByNobodyKnown(): Promise<{app: App; mira: string}> {
    identities = false;
    const app = openApp();
    const mira = await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    await waitFor(() => expect(app.result.current.web.claimRefusal).toBe('unverified'));
    await settle();
    expect(JSON.parse(localStorage.getItem(RECORD)!)).toMatchObject({id: mira, subject: null});
    expect(localStorage.getItem(RECORD)).not.toContain('mira-1');
    expect(onTheWeb()).toEqual([]);
    identities = true;
    return {app, mira};
  }
  const known = () => {
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    expect(JSON.parse(localStorage.getItem(RECORD)!)).toEqual({id: expect.any(String), subject: `${ISSUER}#mira`, name: 'mira@example.com'});
  };

  it('also when its identity is only confirmed later', async () => {
    const {app} = await sharedByNobodyKnown();
    await act(async () => void app.result.current.account.remintIdentity());
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    known();
    expect(app.result.current.account.accounts).toMatchObject([{email: 'mira@example.com', personName: 'mira', subject: `${ISSUER}#mira`}]);
  });

  it('also when its identity is only confirmed after a restart, and with another account in use then', async () => {
    const {app, mira} = await sharedByNobodyKnown();
    const again = await restart(app);
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    known();
    await signIn(again, 'firm-1');
    await comesOn(await restart(again), 'mira.book.cloud');
    expect(JSON.parse(localStorage.getItem(RECORD)!)).toMatchObject({id: mira});
    known();
  });

  it.each([true, false])('but not when somebody else signs in to that entry instead (after a restart: %s)', async (anew) => {
    const {app, mira} = await sharedByNobodyKnown();
    refused.add('mira-1');
    let now = app;
    if (anew) now = await restart(app, 'error');
    else await act(async () => void app.result.current.account.remintIdentity());
    await waitFor(() => expect(now.result.current.account.accounts[0].needsSignIn).toBe(true));
    expect(await signIn(now, 'firm-1')).toBe(mira); // the entry is taken over
    await settle();
    for (const app of [now, null]) {
      if (!app) await restart(now);
      expect(JSON.parse(localStorage.getItem(RECORD)!)).toMatchObject({id: mira, subject: null});
      expect(h.library.owner).toBeNull();
      expect(onTheWeb()).toEqual([]);
    }
  });

  /** The firm shared the library. Mira turns the address on instead, before anybody can say
   *  who Mira is. */
  async function sharedBeforeTheIdentity(): Promise<{app: App; mira: string; firm: string}> {
    const app = openApp();
    const mira = await signIn(app, 'mira-1');
    const firm = await signIn(app, 'firm-1');
    await act(async () => app.result.current.web.enable());
    await waitFor(() => expect(onTheWeb()).toEqual(['firm.book.cloud']));
    await act(async () => app.result.current.web.disable());
    identities = false;
    act(() => app.result.current.account.setActiveAccount(mira));
    await waitFor(() => expect(app.result.current.account.token).toBe('mira-1'));
    await act(async () => app.result.current.web.enable(agrees));
    await waitFor(() => expect(app.result.current.web.publishedHost).toBe('mira.book.cloud'));
    expect(h.library.owner).toBe(`${ISSUER}#firm`);
    expect(app.result.current.web.ownedByOther).toEqual({account: 'mira@example.com', id: mira, pending: true});
    // What can be set for the address without an identity is set.
    await waitFor(() => expect(app.result.current.web.audienceNotice?.code).toBe('partialUnscoped'));
    return {app, mira, firm};
  }

  it('and the library goes to it too once its identity arrives', async () => {
    const {app} = await sharedBeforeTheIdentity();
    identities = true;
    h.changes = [];
    await act(async () => void app.result.current.account.remintIdentity());
    await waitFor(() => expect(h.library.owner).toBe(`${ISSUER}#mira`));
    await waitFor(() => expect(app.result.current.web.ownedByOther).toBeNull());
    // What only the owner may set for the address is set now.
    await waitFor(() => expect(h.changes).toEqual([{ownerSubject: `${ISSUER}#mira`}, {audience: 'mira.book.cloud', requireAudience: false}, {requireAudience: true}]));
    expect(onTheWeb()).toEqual(['mira.book.cloud']);
    expect(sites).toHaveLength(2);
  });

  it('and the library goes to it once it is in use, not to the other one after a restart', async () => {
    const {app, mira, firm} = await sharedBeforeTheIdentity();
    identities = true;
    const again = await restart(app, 'connected', () => localStorage.setItem('openbook.accounts.active', firm));
    await comesOn(again, 'mira.book.cloud');
    expect(h.library.owner).toBe(`${ISSUER}#firm`);
    expect(again.result.current.web.ownedByOther).toEqual({account: 'mira@example.com', id: mira, pending: true});
    act(() => again.result.current.account.setActiveAccount(mira));
    await waitFor(() => expect(h.library.owner).toBe(`${ISSUER}#mira`));
    await waitFor(() => expect(again.result.current.web.ownedByOther).toBeNull());
    expect(onTheWeb()).toEqual(['mira.book.cloud']);
  });

  it('but the library doesn’t, if it got another owner meanwhile', async () => {
    const {app, mira} = await sharedBeforeTheIdentity();
    h.library.owner = `${ISSUER}#anna`;
    identities = true;
    await act(async () => void app.result.current.account.remintIdentity());
    await waitFor(() => expect(app.result.current.web.ownedByOther).toEqual({account: 'mira@example.com', id: mira, pending: false}));
    await comesOn(await restart(app), 'mira.book.cloud');
    expect(h.library.owner).toBe(`${ISSUER}#anna`);
  });

  it('while a library that somebody took back stays theirs, until a person turns the address on again', async () => {
    const app = openApp();
    await signIn(app, 'mira-1');
    const firm = await signIn(app, 'firm-1');
    await act(async () => app.result.current.web.enable());
    await waitFor(() => expect(onTheWeb()).toEqual(['firm.book.cloud']));
    expect(h.library.owner).toBe(`${ISSUER}#firm`);
    h.library.owner = `${ISSUER}#mira`; // "Repair" in Diagnostics
    const again = await restart(app);
    await comesOn(again, 'firm.book.cloud');
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    expect(again.result.current.web.ownedByOther).toEqual({account: 'firm@example.com', id: firm, pending: false});
    await act(async () => void again.result.current.account.remintIdentity());
    await act(async () => again.result.current.web.enable()); // on already: only tried again
    await settle();
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    await act(async () => again.result.current.web.disable());
    await act(async () => again.result.current.web.enable(agrees));
    await comesOn(again, 'firm.book.cloud'); // after the library went to the firm
    expect(h.library.owner).toBe(`${ISSUER}#firm`);
    expect(again.result.current.web.ownedByOther).toBeNull();
  });

  it('and nobody else’s address serves the library of somebody the record can’t name', async () => {
    const {app, mira, firm} = await sharedByMira();
    forget(firm);
    localStorage.setItem('openbook.accounts.active', mira);
    changeRow(mira, {subject: null, email: null, name: 'account.book.pub', needsSignIn: true});
    change(RECORD, (record: object) => ({...record, subject: null}));
    refused.add('mira-1');
    const again = await restart(app, 'error', () => {
      for (const key of [...secrets.keys()]) if (!key.startsWith('token ')) secrets.delete(key); // no address saved
    });
    expect(await signIn(again, 'firm-2')).toBe(mira); // the entry is taken over
    await settle();
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    expect(onTheWeb()).toEqual([]);
    expect(sites.map((site) => site.owner)).toEqual(['mira']);
    expect(again.result.current.web).toMatchObject({claimRefusal: 'unverified', needsTurn: {owner: `${ISSUER}#mira`}});
    // Off and on is a choice: now the firm is asked whether to move the library.
    const asked = vi.fn(agrees);
    await act(async () => again.result.current.web.disable());
    await act(async () => again.result.current.web.enable(asked));
    expect(asked).toHaveBeenCalledWith('firm@example.com');
    await waitFor(() => expect(onTheWeb()).toEqual(['firm.book.cloud']));
    expect(h.library.owner).toBe(`${ISSUER}#firm`);
    expect(again.result.current.web).toMatchObject({claimRefusal: null, needsTurn: null, ownedByOther: null});
  });

  it.each([true, false])('but takes no library that got its owner after that (after a restart: %s)', async (anew) => {
    const {app, mira} = await sharedByNobodyKnown(); // it had no owner then
    h.library.owner = `${ISSUER}#firm`;
    const now = anew ? await restart(app) : app;
    await act(async () => void now.result.current.account.remintIdentity());
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    await settle();
    expect(h.library.owner).toBe(`${ISSUER}#firm`);
    expect(now.result.current.web.ownedByOther).toEqual({account: 'mira@example.com', id: mira, pending: false});
  });

  it('also when somebody whom the app knows turned it on, and the owner came later', async () => {
    const app = openApp();
    const mira = await signIn(app, 'mira-1');
    await signIn(app, 'firm-1');
    identities = false;
    act(() => app.result.current.account.setActiveAccount(mira));
    await waitFor(() => expect(app.result.current.account.token).toBe('mira-1'));
    const asked = vi.fn(agrees);
    await act(async () => app.result.current.web.enable(asked));
    await waitFor(() => expect(app.result.current.web.claimRefusal).toBe('unverified'));
    expect(asked).not.toHaveBeenCalled(); // nobody owns the library
    h.library.owner = `${ISSUER}#firm`;
    identities = true;
    const again = await restart(app);
    await act(async () => void again.result.current.account.remintIdentity());
    await settle();
    expect(h.library.owner).toBe(`${ISSUER}#firm`);
  });

  it('takes a library once: not again after its account left just as it got it', async () => {
    const app = openApp();
    const firm = await signIn(app, 'firm-1');
    await act(async () => app.result.current.web.enable(agrees));
    await waitFor(() => expect(h.library.owner).toBe(`${ISSUER}#firm`));
    await act(async () => app.result.current.web.disable());
    const mira = await signIn(app, 'mira-1');
    let go = (): void => undefined;
    const changing = vi.fn(() => new Promise<void>((done) => { go = done; }));
    h.changing = changing;
    await act(async () => app.result.current.web.enable(agrees));
    await waitFor(() => expect(changing).toHaveBeenCalled());
    act(() => app.result.current.account.removeAccount(mira));
    await waitFor(() => expect(app.result.current.account.activeAccountId).toBe(firm));
    h.changing = null;
    go();
    await waitFor(() => expect(h.library.owner).toBe(`${ISSUER}#mira`));
    await settle();
    h.library.owner = `${ISSUER}#firm`; // taken back
    await signIn(app, 'mira-2');
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    await settle();
    expect(h.library.owner).toBe(`${ISSUER}#firm`);
  });

  it('asks before the library leaves another owner, and a no turns nothing on', async () => {
    const app = openApp();
    await signIn(app, 'mira-1');
    h.library.owner = `${ISSUER}#mira`;
    const asked = vi.fn(async () => false);
    await act(async () => app.result.current.web.enable(asked));
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(asked).not.toHaveBeenCalled(); // it is hers already
    await act(async () => app.result.current.web.disable());
    await signIn(app, 'firm-1');
    await act(async () => app.result.current.web.enable(asked));
    await settle();
    expect(asked).toHaveBeenCalledWith('firm@example.com');
    expect(app.result.current.web.enabled).toBe(false);
    expect(localStorage.getItem(RECORD)).toBeNull();
    expect(onTheWeb()).toEqual([]);
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
  });

  it('turning it on and off changes only the library on this device while the window shows another one', async () => {
    h.data.getInstanceInfo.mockImplementation(async () => ({...info(), ownerSubject: `${ISSUER}#mira`, claimed: true, audience: 'other.example', requireAudience: true}));
    h.data.connectionBaseUrl = 'https://other.example';
    const app = openApp();
    expect(app.result.current.web.otherLibrary).toBe('https://other.example');
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable(agrees));
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    await waitFor(() => expect(h.changes).toEqual(expect.arrayContaining([{audience: 'mira.book.cloud', requireAudience: false}, {requireAudience: true}])));
    // A copied link leads to the page's own library, not to this device's address.
    expect(pageLinkUrl('p')).toBe('https://other.example/?page=p');
    h.changes = [];
    await act(async () => app.result.current.web.disable());
    await waitFor(() => expect(h.changes).toEqual([{requireAudience: false}]));
    expect(h.data.setInstancePolicy).not.toHaveBeenCalled();
  });

  it('what was left to undo after turning it off is undone in the library on this device', async () => {
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable(agrees));
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    h.changing = async () => { throw new Error('the library is not there'); };
    await act(async () => app.result.current.web.disable());
    await settle();
    h.changing = null;
    h.changes = [];
    h.data.setInstancePolicy.mockClear();
    await restart(app); // now with another library in the window
    await waitFor(() => expect(h.changes).toContainEqual({requireAudience: false}));
    expect(h.data.setInstancePolicy).not.toHaveBeenCalled();
  });

  it('goes by the library on this device while the window shows one from another server', async () => {
    h.data.getInstanceInfo.mockImplementation(async () => ({...info(), ownerSubject: `${ISSUER}#anna`, claimed: true}));
    const {app} = await sharedBeforeTheIdentity();
    identities = true;
    await act(async () => void app.result.current.account.remintIdentity());
    await waitFor(() => expect(h.library.owner).toBe(`${ISSUER}#mira`));
    expect(h.data.setInstancePolicy.mock.calls.flat()).not.toContainEqual(expect.objectContaining({ownerSubject: expect.anything()}));
  });

  it('and says what helps when that account signed in anew before anybody could say who it is', async () => {
    const {app} = await sharedByNobodyKnown();
    refused.add('mira-1');
    await act(async () => void app.result.current.account.remintIdentity());
    await waitFor(() => expect(app.result.current.account.accounts[0].needsSignIn).toBe(true));
    await signIn(app, 'mira-2'); // another key, so nobody can tell that it is the same person
    await waitFor(() => expect(app.result.current.web.needsTurn).toEqual({owner: null}));
    expect(onTheWeb()).toEqual([]);
    await act(async () => app.result.current.web.disable());
    await act(async () => app.result.current.web.enable(agrees));
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    known();
  });

  /** The other windows of the app hear of a change through the browser. */
  const tellOtherWindows = () => act(async () => {
    for (const key of ['openbook.forwarding.stopped', 'openbook.forwarding.signedOut']) window.dispatchEvent(new StorageEvent('storage', {key}));
  });

  it('and signing that account out says so, and ends it, while another window has the connection', async () => {
    const one = openApp();
    const mira = await signIn(one, 'mira-1');
    const two = openApp();
    await waitFor(() => expect(two.result.current.account.status).toBe('connected'));
    await act(async () => one.result.current.web.enable());
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(two.result.current.web.enabled).toBe(false); // it was opened before that
    expect(two.result.current.web.leavesWeb?.(mira)).toBe(true);

    act(() => two.result.current.account.signOut(mira));
    await waitFor(() => expect(h.library.off).toBe(true)); // for every connection there is
    await tellOtherWindows();
    expect(onTheWeb()).toEqual([]);
    await settle();
    expect(onTheWeb()).toEqual([]); // the first window still has the key, and doesn't use it
    expect(one.result.current.web.waitsFor).toMatchObject({reason: 'signIn', account: 'mira@example.com'});

    await signIn(two, 'mira-2');
    await waitFor(() => expect(h.library.off).toBe(false));
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(sites).toHaveLength(1);
  });

  it('and signing that account out says so, and ends it, while the connection is still being set up', async () => {
    const app = openApp();
    const mira = await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    let go = (): void => undefined;
    settingUp = new Promise((done) => { go = done; });
    const again = await restart(app);
    const firm = await signIn(again, 'firm-1');
    expect(onTheWeb()).toEqual([]);
    expect(again.result.current.web.leavesWeb?.(mira)).toBe(true);
    expect(again.result.current.web.leavesWeb?.(firm)).toBe(false);

    act(() => again.result.current.account.signOut(mira));
    go();
    await settle();
    expect(onTheWeb()).toEqual([]);
    await waitFor(() => expect(h.library.off).toBe(true));
    expect(again.result.current.web.waitsFor).toEqual({reason: 'signIn', account: 'mira@example.com', id: null});
    expect(again.result.current.web.leavesWeb?.(firm)).toBe(false);

    // Signed in again, it is the same account and the same address.
    await signIn(again, 'mira-2');
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(h.library.off).toBe(false);
    expect(JSON.parse(localStorage.getItem(RECORD)!)).toEqual({id: mira, subject: `${ISSUER}#mira`, name: 'mira@example.com'});
    expect(sites).toHaveLength(1);
  });

  it('and is found again after that account was removed, though nothing names it any more', async () => {
    const {app, mira} = await sharedByMira();
    act(() => app.result.current.account.removeAccount(mira));
    await waitFor(() => expect(h.library.off).toBe(true));
    await settle();
    expect(JSON.stringify({...localStorage})).not.toContain('mira@example.com');
    await signIn(app, 'mira-2');
    await waitFor(() => expect(onTheWeb()).toEqual(['mira.book.cloud']));
    expect(sites).toHaveLength(1);
  });

  it('and signing another account out changes nothing', async () => {
    const {app, firm} = await sharedByMira();
    expect(app.result.current.web.leavesWeb?.(firm)).toBe(false);
    act(() => app.result.current.account.signOut(firm));
    await settle();
    expect(onTheWeb()).toEqual(['mira.book.cloud']);
    expect(h.library.off).toBe(false);
  });
});

describe('ownership changes need a yes in the app', () => {
  const MIRA = `${ISSUER}#mira`;
  const FIRM = `${ISSUER}#firm`;
  const owners = () => h.changes.filter((change) => 'ownerSubject' in change);
  beforeEach(() => {
    // The app's yes makes the library belong to whom the identity is made out to.
    h.own = vi.fn(async (identity) => {
      if (h.library.owner === whoIs(identity)) return 'already';
      h.library.owner = whoIs(identity);
      return 'done';
    });
  });
  afterEach(() => expect(owners()).toEqual([])); // the page itself never changes the owner

  it('for the first owner and for another one, and the page asks nothing itself', async () => {
    const app = openApp();
    await signIn(app, 'mira-1');
    const asks = vi.fn(agrees);
    const still: Array<string | null> = [];
    const stillSo = async () => still.push(h.library.owner) > 0;
    await act(async () => app.result.current.web.enable(asks, stillSo));
    await comesOn(app, 'mira.book.cloud');
    expect(h.own!.mock.calls.map(([identity, language]) => [whoIs(identity), language])).toEqual([[MIRA, 'en']]);
    expect(still).toEqual([null]); // what it opens was said for a library without an owner

    await signIn(app, 'firm-1');
    await act(async () => app.result.current.web.disable());
    await act(async () => app.result.current.web.enable(asks, stillSo));
    await comesOn(app, 'firm.book.cloud');
    expect(whoIs(h.own!.mock.calls[1][0])).toBe(FIRM);
    expect(h.library.owner).toBe(FIRM);
    expect(still).toEqual([null, MIRA, FIRM]);
    expect(app.result.current.web.ownedByOther).toBeNull();
    expect(asks).not.toHaveBeenCalled();
  });

  it('also when the person has to sign in for it first', async () => {
    vi.stubGlobal('open', vi.fn());
    const app = openApp();
    await act(async () => app.result.current.web.enable());
    expect(app.result.current.web.signInPending).toBe(true);
    expect(h.own).not.toHaveBeenCalled();
    await signIn(app, 'mira-1');
    await comesOn(app, 'mira.book.cloud');
    expect(h.own).toHaveBeenCalledTimes(1);
  });

  it('and nobody is asked about a library that is theirs', async () => {
    h.library.owner = MIRA;
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    await comesOn(app, 'mira.book.cloud');
    expect(h.own).not.toHaveBeenCalled();
  });

  it.each(['no', 'not-again', 'busy', 'no-sign-in', 'changed', 'unreachable', 'something new'])('and without one the address stays off and says why (%s)', async (said) => {
    h.library.owner = MIRA;
    const app = openApp();
    await signIn(app, 'firm-1');
    h.own = h.own!.mockImplementation(() => (said === 'no' ? Promise.resolve(said) : Promise.reject(said)));
    await act(async () => app.result.current.web.enable());
    const {web} = app.result.current;
    expect(web).toMatchObject({enabled: false, claimRefusal: said === 'something new' ? 'unreachable' : said});
    expect(localStorage.getItem(RECORD)).toBeNull();
    await restart(app);
    expect(onTheWeb()).toEqual([]);
    expect(h.own).toHaveBeenCalledTimes(1);
    expect(h.library.owner).toBe(MIRA);
    act(() => web.forgetRefusal!());
    expect(web.enabled).toBe(false);
  });

  it.each(['signs out', 'switches account'])('and says so when somebody %s before it, and the address stays off', async (what) => {
    const app = openApp();
    const firm = await signIn(app, 'firm-1');
    await signIn(app, 'mira-1');
    const yes = h.own!.getMockImplementation()!;
    let confirm = (): void => undefined;
    h.own!.mockImplementation(async (identity, language) => {
      await new Promise<void>((resolve) => { confirm = resolve; });
      return yes(identity, language);
    });
    act(() => void app.result.current.web.enable());
    await waitFor(() => expect(h.own).toHaveBeenCalled());
    await act(async () => (what === 'signs out' ? app.result.current.account.signOut() : app.result.current.account.setActiveAccount(firm)));
    await act(async () => confirm());
    await settle();
    expect(h.library.owner).toBe(MIRA);
    expect(app.result.current.web).toMatchObject({enabled: false, claimRefusal: 'account-changed'});
    expect(onTheWeb()).toEqual([]);
  });

  it('which can’t be asked for while nobody can say who somebody is', async () => {
    identities = false;
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    expect(app.result.current.web).toMatchObject({enabled: false, claimRefusal: 'unverified'});
    act(() => app.result.current.web.forgetRefusal!());
    expect(app.result.current.web.claimRefusal).toBeNull();
    identities = true;
    await settle();
    expect(h.own).not.toHaveBeenCalled(); // not by itself once it is known
    await act(async () => app.result.current.web.enable());
    await comesOn(app, 'mira.book.cloud');
  });

  it('and not for what opens to others, when that changed meanwhile', async () => {
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable(agrees, async () => false));
    expect(h.own).not.toHaveBeenCalled();
    expect(app.result.current.web.enabled).toBe(false);
  });

  it('which is never asked for while the window shows another library', async () => {
    h.data.connectionBaseUrl = 'https://other.example';
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    expect(h.own).not.toHaveBeenCalled();
    expect(app.result.current.web.enabled).toBe(false);
  });

  it('which no start asks for: a library without an owner waits for a person', async () => {
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    await comesOn(app, 'mira.book.cloud');
    h.own!.mockClear();
    h.library.owner = null; // another library in its place
    const again = await restart(app);
    await waitFor(() => expect(again.result.current.web.needsTurn).toEqual({owner: null}));
    expect(onTheWeb()).toEqual([]);
    expect(again.result.current.web.waitsFor).toBeNull();
    await signIn(again, 'mira-2'); // nor does a new sign-in
    await settle();
    expect(h.own).not.toHaveBeenCalled();
    expect(h.library.owner).toBeNull();
    await act(async () => again.result.current.web.disable());
    await act(async () => again.result.current.web.enable());
    await comesOn(again, 'mira.book.cloud');
    expect(h.own).toHaveBeenCalledTimes(1);
  });

  it('nor one for a library that has another owner, also when that was agreed to before the app asked itself', async () => {
    const own = h.own;
    h.own = null;
    h.library.owner = MIRA;
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    await comesOn(app, 'mira.book.cloud');
    h.library.owner = FIRM;
    change(RECORD, (record: object) => ({...record, takes: FIRM}));
    h.changes = [];
    h.own = own;
    const again = await restart(app);
    await comesOn(again, 'mira.book.cloud');
    await settle();
    expect(again.result.current.web.ownedByOther).toMatchObject({account: 'mira@example.com', pending: false});
    expect(h.own).not.toHaveBeenCalled();
    expect(h.library.owner).toBe(FIRM);
  });
});

describe('each library gets its own identity', () => {
  const OTHER = 'https://books.example';
  const MINE = 'mira.book.cloud';
  let client: HttpDataClient;
  let closeLive = (): void => undefined;

  /** Opens the library of `server` in the window, or with null the one on this device. */
  function open(server: string | null): void {
    closeLive();
    client?.dispose();
    setServerUrlOverride(server);
    const name = server ?? 'here';
    client = new HttpDataClient(server ?? '', undefined, {
      ...identityFor(server),
      fetchImpl: server ? async (input, init) => {
        took(name, input, init);
        return answer(200, info());
      } : localFetch,
      createLiveSource: (url) => {
        took(name, url);
        return {addEventListener: () => undefined, close: () => undefined} as never;
      },
    });
    h.client = client;
    closeLive = client.subscribePages(() => undefined);
  }
  const goTo = (server: string | null) => act(async () => { open(server); reopen(); });
  /** What each library's server is sent from now on: whom the identities are made out to. */
  async function sent(): Promise<Record<string, Array<string | null>>> {
    await settle();
    received = [];
    await act(async () => { await client.getInstanceInfo(); });
    const open = [...received];
    return Object.fromEntries([...new Set(open.map((one) => one.server))].map((server) => [server, open.filter((one) => one.server === server).map((one) => one.to)]));
  }
  /** Every one that a server was sent so far, each once. */
  const everSent = (server: string) => [...new Set(received.filter((one) => one.server === server).map((one) => one.to))];
  const online = (app: App) => waitFor(() => expect(app.result.current.web.publishedHost).toBe(MINE));
  const strict = () => waitFor(() => expect(h.library.policy).toEqual({audience: MINE, requireAudience: true}));

  beforeEach(() => { names.add('books.example'); });
  afterEach(() => {
    closeLive();
    closeLive = () => undefined;
    client.dispose();
    setServerUrlOverride(null);
    identityFor(null);
  });

  it('when the address is turned on and off while another library is open', async () => {
    open(OTHER);
    const app = openApp();
    await signIn(app, 'mira-1');
    expect(await sent()).toEqual({[OTHER]: ['books.example']});
    received = [];
    await act(async () => app.result.current.web.enable(agrees));
    await online(app);
    await strict();
    expect(received.filter((one) => one.server === 'here').pop()?.to).toBe(MINE); // the strict rule came with it
    await act(async () => { await client.getInstanceInfo(); });
    expect(everSent(OTHER)).toEqual(['books.example']);

    received = [];
    await act(async () => app.result.current.web.disable());
    await waitFor(() => expect(h.library.policy.requireAudience).toBe(false));
    await settle();
    expect(everSent('here')).toContain(MINE);
    await act(async () => { await client.getInstanceInfo(); });
    expect(everSent(OTHER)).toEqual(['books.example']);
  });

  it('when the other library is opened after that, and after a restart', async () => {
    open(null);
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    await online(app);
    await strict();
    expect(await sent()).toEqual({here: [MINE]}); // its own requests too

    received = [];
    await goTo(OTHER);
    await act(async () => { await client.getInstanceInfo(); }); // before there is one for it
    await online(app);
    expect(await sent()).toEqual({[OTHER]: ['books.example']});
    await goTo(null);
    await online(app);
    expect(await sent()).toEqual({here: [MINE]});

    await goTo(OTHER);
    received = [];
    const again = await restart(app);
    await online(again);
    await act(async () => { await client.getInstanceInfo(); });
    expect(everSent(OTHER)).toEqual(['books.example']);
    expect(everSent('here').pop()).toBe(MINE);
    expect(h.library.policy).toEqual({audience: MINE, requireAudience: true});
  });

  it('also when the other one is on this computer, at the address of one in development', async () => {
    const NEAR = 'http://localhost:4319';
    names.add('localhost:4319');
    open(null);
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable());
    await online(app);
    await strict();
    received = [];
    await goTo(NEAR);
    await act(async () => { await client.getInstanceInfo(); });
    await online(app);
    await act(async () => void await app.result.current.account.remintIdentity());
    expect(await sent()).toEqual({[NEAR]: ['localhost:4319']});
    expect(everSent(NEAR)).toEqual(['localhost:4319']);
    expect(pageLinkUrl('p')).toBe(`${NEAR}/?page=p`);
    const again = await restart(app);
    await online(again);
    await act(async () => { await client.getInstanceInfo(); });
    expect(everSent(NEAR)).toEqual(['localhost:4319']);
    expect(h.library.policy).toEqual({audience: MINE, requireAudience: true});
  });

  it.each([[undefined, [null]], ['anna.book.cloud', []]])('and a page that came from a web address presents none there (%s)', async (forwardedHost, to) => {
    open(null);
    const app = openApp({forwardedHost});
    await signIn(app, 'mira-1');
    await act(async () => void await app.result.current.account.remintIdentity());
    await act(async () => { await client.getInstanceInfo(); });
    expect(everSent('here')).toEqual(to);
    expect(app.result.current.account.status).toBe('connected');
  });

  it('when they are renewed', async () => {
    open(OTHER);
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable(agrees));
    await online(app);
    await strict();
    received = [];
    await act(async () => void await app.result.current.account.remintIdentity());
    await act(async () => { await client.getInstanceInfo(); });
    let to: string | null = null;
    await act(async () => { to = await app.result.current.account.identityHere.remint(); });
    expect(to).toBe(MINE);
    expect(asked.slice(-2)).toEqual(['books.example', MINE]);
    expect(everSent(OTHER)).toEqual(['books.example']);
    expect(decodeIdentity(app.result.current.account.identityHere.kept()!)?.claims.aud).toBe(MINE);
  });

  it('one without a name where the account service has none, once the person agrees', async () => {
    names.clear();
    open(OTHER);
    const app = openApp();
    await signIn(app, 'mira-1');
    act(() => app.result.current.account.answerVisit(app.result.current.account.visit!, true));
    await act(async () => app.result.current.web.enable(agrees));
    await online(app);
    await strict();
    await act(async () => { await client.getInstanceInfo(); });
    expect(everSent(OTHER)).toEqual([null]);
  });

  it('and one that isn’t confirmed for the address keeps the strict rule off, whatever the open library has', async () => {
    open(OTHER);
    saying = (aud) => (aud === MINE ? Promise.reject(new TypeError('fetch failed')) : undefined);
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable(agrees));
    await online(app);
    await waitFor(() => expect(app.result.current.web.audienceNotice).toMatchObject({code: 'partialUnscoped'}));
    expect(h.changes).not.toContainEqual({requireAudience: true});
    expect(await sent()).toEqual({[OTHER]: ['books.example']});
  });

  it.each(['https://anna.book.cloud', `https://${MINE}`])('and none is sent to a web address, which says itself who asks (%s)', async (address) => {
    open(address);
    const app = openApp();
    await signIn(app, 'mira-1');
    await waitFor(() => expect(app.result.current.account).toMatchObject({status: 'connected', identityExpired: false, identityIssuance: 'ok'}));
    expect(app.result.current.account.accounts[0].email).toBe('mira@example.com');
    await act(async () => app.result.current.web.enable(agrees));
    await online(app);
    await strict();
    expect(await sent()).toEqual({});
    expect(everSent(address)).toEqual([]);
  });

  it('and signing out ends both, also while they are being made', async () => {
    open(OTHER);
    const app = openApp();
    const mira = await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable(agrees));
    await online(app);
    await strict();
    let go = (): void => undefined;
    const held = new Promise<void>((done) => { go = done; });
    const before = asked.length;
    saying = () => held;
    const {remintIdentity, identityHere} = app.result.current.account;
    const late = Promise.all([remintIdentity(), identityHere.remint()]);
    await waitFor(() => expect(asked).toHaveLength(before + 2));
    act(() => app.result.current.account.signOut(mira));
    await waitFor(() => expect(app.result.current.account.status).toBe('disconnected'));
    go();
    await act(async () => { expect(await late).toEqual([null, null]); });
    expect(identityHere.kept()).toBeNull();
    expect(await identityHere.ask()).toBeNull();
    expect(await sent()).toEqual({});
  });

  it('and so does going on with another account', async () => {
    open(OTHER);
    const app = openApp();
    await signIn(app, 'mira-1');
    await act(async () => app.result.current.web.enable(agrees));
    await online(app);
    await strict();
    await signIn(app, 'firm-1');
    received = [];
    await act(async () => { await client.getInstanceInfo(); await app.result.current.account.identityHere.ask(); });
    await settle();
    expect(received.map((one) => one.sub)).not.toContain('mira');
    expect(decodeIdentity(app.result.current.account.identityHere.kept()!)?.claims.sub).toBe('firm');
  });

  it('and one that arrives after the window went to another library is presented to nobody', async () => {
    open(OTHER);
    names.add('second.example');
    const app = openApp();
    await signIn(app, 'mira-1');
    let go = (): void => undefined;
    const held = new Promise<void>((done) => { go = done; });
    saying = (aud) => (aud === 'books.example' ? held : undefined);
    const before = asked.length;
    const late = app.result.current.account.remintIdentity();
    await waitFor(() => expect(asked).toHaveLength(before + 1));
    received = [];
    await goTo('https://second.example');
    await settle();
    go();
    await act(async () => { expect(await late).toBeNull(); });
    expect(await sent()).toEqual({'https://second.example': ['second.example']});
  });
});

describe.each([['anew', false], ['on', true]])('a sign-in without a name is only for servers that the person trusts (accounts go %s with another library)', (_how, stay) => {
  const [ONE, TWO] = ['https://one.example', 'https://two.example'];
  const who = (sub: string) => `${ISSUER}#${sub}`;
  let client: HttpDataClient;
  let closeLive = (): void => undefined;
  let app: App;
  const account = () => app.result.current.account;

  function open(server: string, chosen = true): void {
    closeLive();
    client?.dispose();
    setServerUrlOverride(server);
    client = new HttpDataClient(server, undefined, {
      ...identityFor(server, chosen),
      fetchImpl: async (input, init) => {
        took(server, input, init);
        return answer(200, info());
      },
      createLiveSource: (url) => {
        took(server, url);
        return {addEventListener: () => undefined, close: () => undefined} as never;
      },
    });
    h.client = client;
    closeLive = client.subscribePages(() => undefined);
  }
  const goTo = async (server: string) => {
    await act(async () => { open(server); reopen(); });
    await settle();
  };
  /** Whose sign-ins the open library is sent, in requests and in the live stream. */
  const sent = async (): Promise<string[]> => {
    await settle();
    await act(async () => { await client.getInstanceInfo(); });
    return [...new Set(received.filter((one) => one.server === client.connectionBaseUrl).map((one) => one.sub))];
  };
  const answerIt = (yes: boolean) => act(async () => account().answerVisit(account().visit!, yes));

  beforeEach(() => {
    h.accountsStay = stay;
    open(ONE);
  });
  afterEach(() => {
    h.accountsStay = false;
    closeLive();
    closeLive = () => undefined;
    client.dispose();
    setServerUrlOverride(null);
    identityFor(null);
  });

  it('so a new one is opened without it, and the person can still agree after “Not now”', async () => {
    app = openApp();
    await signIn(app, 'mira-1');
    expect(await sent()).toEqual([]);
    expect(account()).toMatchObject({visit: {server: ONE, who: who('mira'), declined: false}, identityExpired: false, status: 'connected'});
    expect(account().accounts[0].email).toBe('mira@example.com');

    await answerIt(false);
    await goTo(ONE);
    expect(account().visit?.declined).toBe(true); // not asked at every start
    expect(await sent()).toEqual([]);

    act(() => account().askVisit());
    const visit = account().visit;
    expect(visit?.declined).toBe(false);
    act(() => account().askVisit()); // each time they ask counts, so that the library is asked again
    expect(account().visit).not.toBe(visit);
    await answerIt(true);
    expect(await sent()).toEqual(['mira']);
    expect(account().visit).toBeNull();
    await goTo(ONE);
    expect(account().visit).toBeNull();
  });

  it('and the account service isn’t even asked for one', async () => {
    app = openApp();
    await signIn(app, 'mira-1');
    asked = [];
    await goTo(TWO);
    await act(async () => { await account().remintIdentity(); });
    expect(new Set(asked)).toEqual(new Set(['two.example']));
  });

  it('each server by its scheme, host and port, and each person by themselves', async () => {
    app = openApp();
    await signIn(app, 'mira-1');
    await answerIt(true);
    for (const other of [TWO, 'http://one.example', 'https://one.example:444']) {
      await goTo(other);
      expect(await sent(), other).toEqual([]);
      expect(account().visit?.server).toBe(other);
    }
    await goTo(`${ONE}/books`);
    expect(await sent()).toEqual(['mira']);
    await signIn(app, 'firm-1');
    await settle();
    expect(account().visit).toMatchObject({who: who('firm'), declined: false});
    received = [];
    expect(await sent()).toEqual([]);
  });

  it('and an answer counts only for the library and the person in the question', async () => {
    app = openApp();
    await signIn(app, 'mira-1');
    const visit = account().visit!;
    await goTo(TWO);
    await act(async () => account().answerVisit(visit, true));
    expect(await sent()).toEqual([]);
    await goTo(ONE);
    expect(account().visit).not.toBeNull();
  });

  it('until they sign out', async () => {
    app = openApp();
    const mira = await signIn(app, 'mira-1');
    await answerIt(true);
    expect(await sent()).toEqual(['mira']);
    act(() => account().signOut(mira));
    await waitFor(() => expect(account().status).toBe('disconnected'));
    received = [];
    await signIn(app, 'mira-2');
    expect(await sent()).toEqual([]);
    expect(account().visit).not.toBeNull();
  });

  it('also when the account service leaves the name out without saying so', async () => {
    names.add('one.example');
    nameless = true;
    app = openApp();
    await signIn(app, 'mira-1');
    expect(await sent()).toEqual([]);
    expect(account().visit?.server).toBe(ONE);
    await answerIt(true);
    expect(await sent()).toEqual(['mira']);
  });

  it('but one with the server’s name needs no question', async () => {
    names.add('one.example');
    app = openApp();
    await signIn(app, 'mira-1');
    expect(await sent()).toEqual(['mira']);
    expect(received.every((one) => one.to === 'one.example')).toBe(true);
    expect(account().visit).toBeNull();
  });

  it('nor does the server that the app itself comes with', async () => {
    open(ONE, false);
    app = openApp();
    await signIn(app, 'mira-1');
    expect(await sent()).toEqual(['mira']);
  });

  it('and libraries that were here before the question existed count as trusted, but not those that only the account lists', async () => {
    app = openApp();
    await signIn(app, 'mira-1');
    localStorage.removeItem('openbook.signInServers');
    localStorage.setItem('openbook.libraries', JSON.stringify([{id: 'one', icon: '', name: 'One', serverUrl: ONE}]));
    listed = [{id: 'one', icon: '', name: 'One', serverUrl: ONE}, {id: 'two', icon: '', name: 'Two', serverUrl: TWO}];
    app = await restart(app);
    expect(await sent()).toEqual(['mira']);
    await goTo(TWO);
    expect(await sent()).toEqual([]);
    app = await restart(app); // the list is stored here by now
    expect(await sent()).toEqual([]);
    expect(account().visit?.server).toBe(TWO);
    await goTo(ONE);
    received = [];
    expect(await sent()).toEqual(['mira']);

    // Removed on another device, and back on the list later.
    await goTo(TWO);
    listed = [{id: 'two', icon: '', name: 'Two', serverUrl: TWO}];
    await act(async () => account().syncNow());
    await settle();
    await goTo(ONE);
    received = [];
    expect(await sent()).toEqual([]);
  });

  it('but one of them without encryption is asked about once, except on this computer', async () => {
    const [NETWORK, HERE] = ['http://books.example:4319', 'http://127.0.0.1:4319'];
    app = openApp();
    await signIn(app, 'mira-1');
    localStorage.removeItem('openbook.signInServers');
    listed = [NETWORK, HERE].map((serverUrl, at) => ({id: `library-${at}`, icon: '', name: 'Books', serverUrl}));
    localStorage.setItem('openbook.libraries', JSON.stringify([...listed, {id: 'odd', icon: '', name: 'Odd', serverUrl: 'books:4319'}]));
    app = await restart(app);
    await goTo(HERE);
    expect(await sent()).toEqual(['mira']);
    await goTo(NETWORK);
    expect(await sent()).toEqual([]);
    expect(account().visit).toMatchObject({server: NETWORK, declined: false});
    await answerIt(true);
    app = await restart(app);
    expect(await sent()).toEqual(['mira']);
  });

  it('and an answer in another window counts here too', async () => {
    app = openApp();
    await signIn(app, 'mira-1');
    localStorage.setItem('openbook.signInServers', JSON.stringify({[who('mira')]: {[ONE]: true}}));
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', {key: 'openbook.signInServers'})));
    expect(await sent()).toEqual(['mira']);
  });
});
