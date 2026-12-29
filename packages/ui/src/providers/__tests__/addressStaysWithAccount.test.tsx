import React from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {createNamespacedKeyStore, decodeIdentity, getIdentityCredential, mintSiteKeypair, setIdentityToken, type FetchLike} from '@book.dev/sdk';
import {AccountProvider, readActiveAccountId, useAccount} from '../AccountProvider';
import {ForwardingProvider, useForwarding} from '../ForwardingProvider';
import {PlatformCapabilitiesProvider, type PlatformCapabilities} from '../PlatformCapabilitiesProvider';
import {PreferencesProvider} from '../PreferencesProvider';
import {LibraryProvider} from '../LibraryProvider';

// The accounts, the web address and its connection are real. Stand-ins: the account
// service, the relay's socket and the library's server.

const ISSUER = 'https://account.book.pub';
const h = vi.hoisted(() => ({
  library: {} as {owner: string | null; off: boolean},
  /** Who asks, by the identity in use. */
  you: (): string | null => null,
  /** What the library on this device says instead, when asked who owns it. */
  says: null as null | (() => Response),
  /** Runs before the library on this device changes anything. */
  changing: null as null | (() => Promise<void>),
  /** The library that the window shows: the one on this device, unless a test says otherwise. */
  data: {getInstanceInfo: vi.fn(), setInstancePolicy: vi.fn()},
}));
vi.mock('@/data/DataProvider', () => ({useData: () => h.data}));
vi.mock('@/components/ui/toast', () => ({showToast: vi.fn()}));
vi.mock('../HudProvider', () => ({useHud: () => ({setHud: vi.fn()})}));

const b64 = (value: object): string => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
h.you = () => {
  const claims = decodeIdentity(getIdentityCredential().jws ?? '')?.claims;
  return claims ? `${claims.iss}#${claims.sub}` : null;
};
const info = () => ({
  ownerSubject: h.library.owner, claimed: h.library.owner !== null, localOwner: true, webAddressOff: h.library.off,
  you: h.you() ? {verifiedVia: 'jws', subject: h.you()} : {verifiedVia: 'local', subject: 'local'},
});
const setPolicy = (patch: {ownerSubject?: string}) => {
  if (patch.ownerSubject) h.library.owner = patch.ownerSubject;
  return {ownerSubject: h.library.owner, ...patch};
};
/** The way to the library on this device. */
const localFetch: FetchLike = async (_input, init) => {
  const patch = init?.method === 'PUT' ? JSON.parse(String(init.body)) as {ownerSubject?: string; webAddressOff?: boolean} : null;
  if (patch?.webAddressOff !== undefined) h.library.off = patch.webAddressOff;
  else if (patch) {
    await h.changing?.();
    return answer(200, setPolicy(patch));
  }
  return h.says?.() ?? answer(200, info());
};
const answer = (status: number, body: unknown): Response => new Response(JSON.stringify(body), {status});

/** Every address there is, and whose. */
let sites: Array<{id: string; host: string; publicKey: string; owner: string}>;
let secrets: Map<string, string>;
let network: boolean;
/** The account service can say who somebody is. */
let identities: boolean;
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
  const {pathname} = new URL(String(input), 'http://localhost');
  const key = new Headers(init?.headers).get('authorization')?.slice(7) ?? '';
  if (refused.has(key)) return answer(401, {error: 'unauthorized'});
  const person = key.split('-')[0];
  if (pathname === '/api/settings') return answer(200, {settings: {}, updatedAt: null});
  if (pathname === '/api/identity/token') {
    if (!identities) return answer(503, {error: 'unavailable'});
    const claims = {iss: ISSUER, sub: person, name: person, email: `${person}@example.com`, exp: Math.floor(Date.now() / 1000) + 3600};
    return answer(200, {identity: `${b64({alg: 'EdDSA', typ: 'JWT'})}.${b64(claims)}.sig`, expiresAt: new Date(claims.exp * 1000).toISOString()});
  }
  if (pathname === '/api/sites') {
    const keys = await mintSiteKeypair();
    const site = {id: `s${sites.length}`, host: `${person}.book.cloud`, publicKey: keys.publicKey, owner: person};
    sites.push(site);
    return answer(201, {site: {...site, prefix: person}, privateKey: keys.privateKey});
  }
  if (pathname === '/api/sites/challenge') return answer(200, {nonce: 'n', ts: Date.now()});
  const asked = JSON.parse(String(init?.body ?? '{}')) as {siteId?: string; publicKey?: string};
  const site = sites.find((one) => one.id === asked.siteId || one.publicKey === asked.publicKey);
  if (site && site.owner !== person) return answer(403, {error: 'not yours'});
  if (pathname === '/api/sites/reattach') {
    await settingUp;
    return answer(200, {});
  }
  if (pathname === '/api/sites/attach-ticket') return answer(200, {ticket: 't', relayBase: 'wss://relay.test', host: site!.host, region: 'sin1'});
  return answer(200, {site: {visibility: 'restricted'}});
};

/** Opens the app, on the settings and keys that the last one left. */
function openApp() {
  const keysOf = (getAccountId: () => string | null) => createNamespacedKeyStore({
    backend: {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => void secrets.set(key, value),
      delete: async (key) => void secrets.delete(key),
    },
    baseKey: 'site',
    getAccountId,
  });
  const platform: PlatformCapabilities = {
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
    forwarding: {keyStore: keysOf(readActiveAccountId), keyStoreFor: (id) => keysOf(() => id), localFetch},
  };
  return renderHook(() => ({account: useAccount(), web: useForwarding()}), {
    wrapper: ({children}: {children: React.ReactNode}) => (
      <PreferencesProvider>
        <PlatformCapabilitiesProvider value={platform}>
          <LibraryProvider>
            <AccountProvider><ForwardingProvider>{children}</ForwardingProvider></AccountProvider>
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

beforeEach(() => {
  localStorage.clear();
  h.library.owner = null;
  h.library.off = false;
  h.says = null;
  h.changing = null;
  h.data.getInstanceInfo.mockReset().mockImplementation(async () => info());
  h.data.setInstancePolicy.mockReset().mockImplementation(async (patch: object) => setPolicy(patch));
  settingUp = null;
  storing = null;
  deleting = null;
  sites = [];
  secrets = new Map();
  network = true;
  identities = true;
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
    expect(onTheWeb()).toEqual(['mira.book.cloud']);
    expect(sites.map((site) => site.owner)).toEqual(['mira']);
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    expect(again.result.current.web.publishedHost).toBe('mira.book.cloud');
  });

  it('after a restart of an app that did not record the account yet', async () => {
    const {app} = await sharedByMira();
    localStorage.removeItem(RECORD);
    const again = await restart(app);
    expect(onTheWeb()).toEqual(['mira.book.cloud']);
    expect(again.result.current.web.waitsFor).toBeNull();
    // A library without an owner is that of the account in use, as before.
    localStorage.removeItem(RECORD);
    h.library.owner = null;
    await restart(again);
    expect(onTheWeb()).toEqual(['firm.book.cloud']);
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
    expect(h.you()).toBe(`${ISSUER}#firm`); // the removal took only its own identity along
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
      expect(again.result.current.account).toMatchObject({activeAccountId: firm, status: 'connected'});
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
    await restart(app);
    expect(onTheWeb()).toEqual(['firm.book.cloud']);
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
    await restart(again);
    expect(onTheWeb()).toEqual(['mira.book.cloud']);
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
    return {app, mira, firm};
  }

  it('and the library goes to it too once its identity arrives', async () => {
    const {app} = await sharedBeforeTheIdentity();
    identities = true;
    h.data.setInstancePolicy.mockClear();
    await act(async () => void app.result.current.account.remintIdentity());
    await waitFor(() => expect(h.library.owner).toBe(`${ISSUER}#mira`));
    await waitFor(() => expect(app.result.current.web.ownedByOther).toBeNull());
    // What only the owner may set for the address is set now.
    await waitFor(() => expect(h.data.setInstancePolicy.mock.calls[0]).toEqual([{audience: 'mira.book.cloud', requireAudience: false}]));
    expect(onTheWeb()).toEqual(['mira.book.cloud']);
    expect(sites).toHaveLength(2);
  });

  it('and the library goes to it once it is in use, not to the other one after a restart', async () => {
    const {app, mira, firm} = await sharedBeforeTheIdentity();
    identities = true;
    const again = await restart(app, 'connected', () => localStorage.setItem('openbook.accounts.active', firm));
    expect(onTheWeb()).toEqual(['mira.book.cloud']);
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
    await restart(app);
    expect(h.library.owner).toBe(`${ISSUER}#anna`);
    expect(onTheWeb()).toEqual(['mira.book.cloud']);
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
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    expect(onTheWeb()).toEqual(['firm.book.cloud']);
    expect(again.result.current.web.ownedByOther).toEqual({account: 'firm@example.com', id: firm, pending: false});
    await act(async () => void again.result.current.account.remintIdentity());
    await act(async () => again.result.current.web.enable()); // on already: only tried again
    await settle();
    expect(h.library.owner).toBe(`${ISSUER}#mira`);
    await act(async () => again.result.current.web.disable());
    await act(async () => again.result.current.web.enable(agrees));
    await waitFor(() => expect(h.library.owner).toBe(`${ISSUER}#firm`));
    await waitFor(() => expect(again.result.current.web.ownedByOther).toBeNull());
    expect(onTheWeb()).toEqual(['firm.book.cloud']);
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
    expect(h.library.off).toBe(true);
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
