import React from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {API, createNamespacedKeyStore, FORWARDED_HEADER, mintSiteKeypair, setIdentityToken, type FetchLike} from '@book.dev/sdk';
import {AccountProvider, readActiveAccountId, useAccount} from '../AccountProvider';
import {ForwardingProvider, useForwarding} from '../ForwardingProvider';
import {PlatformCapabilitiesProvider, type PlatformCapabilities} from '../PlatformCapabilitiesProvider';
import {PreferencesProvider} from '../PreferencesProvider';
import {LibraryProvider} from '../LibraryProvider';

// The account, the web address and the connection behind it, all real. Only the account
// service, the relay's socket and the library's server are stand-ins.

const h = vi.hoisted(() => ({
  data: {
    getInstanceInfo: vi.fn(async () => ({ownerSubject: 'https://account.book.pub#mira', localOwner: true, you: {verifiedVia: 'jws', subject: 'https://account.book.pub#mira'}})),
    setInstancePolicy: vi.fn(async (patch: object) => patch),
  },
}));
vi.mock('@/data/DataProvider', () => ({useData: () => h.data, useOptionalData: () => h.data}));
vi.mock('@/components/ui/toast', () => ({showToast: vi.fn()}));
vi.mock('../HudProvider', () => ({useHud: () => ({setHud: vi.fn()})}));

const b64 = (value: object): string => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const answer = (status: number, body: unknown): Response => new Response(JSON.stringify(body), {status});

const MIRA = 'https://account.book.pub#mira';
let network: boolean;
let sites: string[];
let library: {off: boolean; visits: string[]};
let secrets: Map<string, string>;

/** The relay's end of a connection. Without a network a closed one never reports it. */
class Socket {
  static all: Socket[] = [];
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  onmessage: ((event: {data: string}) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    Socket.all.push(this);
    setTimeout(() => this.say({t: 'ready', siteId: 's'}), 0);
  }
  say(frame: object): void { this.onmessage?.({data: JSON.stringify(frame)}); }
  visit(id: number): void { this.say({t: 'req', id, method: 'GET', path: '/api/pages', headers: []}); }
  send(data: string): void { this.sent.push(data); }
  close(): void {
    this.readyState = 2;
    if (network) this.onclose?.();
  }
}

const accountService: typeof fetch = async (input, init) => {
  if (!network) throw new TypeError('fetch failed');
  const {pathname} = new URL(String(input), 'http://localhost');
  if (pathname === '/api/settings') return answer(200, {settings: {}, updatedAt: null});
  if (pathname === '/api/identity/token') {
    const claims = {iss: 'https://account.book.pub', sub: 'mira', name: 'Mira', email: 'mira@example.com', exp: Math.floor(Date.now() / 1000) + 3600};
    return answer(200, {identity: `${b64({alg: 'EdDSA', typ: 'JWT'})}.${b64(claims)}.sig`, expiresAt: new Date(claims.exp * 1000).toISOString()});
  }
  if (pathname === '/api/sites' && init?.method !== 'POST') return answer(200, {sites: sites.map((_, i) => ({prefix: `p${i + 1}`, host: `p${i + 1}.book.cloud`}))});
  if (pathname === '/api/sites') {
    const keys = await mintSiteKeypair();
    sites.push(keys.publicKey);
    return answer(201, {site: {id: `s${sites.length}`, prefix: 'p', host: `p${sites.length}.book.cloud`, publicKey: keys.publicKey}, privateKey: keys.privateKey});
  }
  if (pathname === '/api/sites/challenge') return answer(200, {nonce: 'n', ts: Date.now()});
  if (pathname === '/api/sites/reattach') return answer(200, {});
  if (pathname === '/api/sites/attach-ticket') {
    const {siteId} = JSON.parse(String(init?.body)) as {siteId: string};
    return answer(200, {ticket: 't', relayBase: 'wss://relay.test', host: `p${siteId.slice(1)}.book.cloud`, region: 'sin1'});
  }
  return answer(200, {site: {visibility: 'restricted'}});
};

/** The library on this device: reachable with or without a network. */
const localFetch: FetchLike = async (input, init) => {
  if (new Headers(init?.headers).has(FORWARDED_HEADER)) {
    library.visits.push(input);
    return answer(200, []);
  }
  if (input === API.instance && init?.method === 'PUT') {
    library.off = (JSON.parse(String(init.body)) as {webAddressOff?: boolean}).webAddressOff ?? library.off;
  }
  return answer(200, {webAddressOff: library.off, ownerSubject: MIRA, claimed: true, you: {verifiedVia: 'jws', subject: MIRA}});
};

function app() {
  const platform: PlatformCapabilities = {
    forwarding: {
      localFetch,
      keyStore: createNamespacedKeyStore({
        backend: {
          get: async (key) => secrets.get(key) ?? null,
          set: async (key, value) => void secrets.set(key, value),
          delete: async (key) => void secrets.delete(key),
        },
        baseKey: 'site',
        getAccountId: readActiveAccountId,
      }),
    },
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
  }).result;
}

type App = ReturnType<typeof app>;
async function signIn(result: App, key: string): Promise<void> {
  act(() => result.current.account.submitCode(key));
  await waitFor(() => expect(result.current.account.token).toBe(key));
}

beforeEach(() => {
  localStorage.clear();
  network = true;
  sites = [];
  library = {off: false, visits: []};
  secrets = new Map();
  Socket.all = [];
  vi.stubGlobal('fetch', vi.fn(accountService));
  vi.stubGlobal('WebSocket', Socket);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setIdentityToken(null);
  localStorage.clear();
});

it.each([['with', true], ['without', false]])('takes the library off the web at once %s a network, and back at the same address', async (_words, online) => {
  const result = app();
  await signIn(result, 'key-1');
  await act(async () => result.current.web.enable());
  await waitFor(() => expect(result.current.web.publishedHost).toBe('p1.book.cloud'));
  const [socket] = Socket.all;
  socket.visit(1);
  await waitFor(() => expect(library.visits).toHaveLength(1));

  network = online;
  act(() => {
    result.current.account.signOut();
    socket.visit(2); // in the same step, before anything was waited for
  });
  await waitFor(() => expect(result.current.account.status).toBe('disconnected'));
  await waitFor(() => expect(library.off).toBe(true));
  socket.visit(3);
  await act(async () => { await new Promise((done) => setTimeout(done, 700)); }); // past the first redial
  expect(library.visits).toHaveLength(1);
  expect(Socket.all).toHaveLength(1);
  expect(result.current.web).toMatchObject({enabled: true, publishedHost: null, waitsFor: {reason: 'signIn', account: 'mira@example.com'}});
  expect(result.current.account.accounts).toEqual([]);

  network = true;
  await signIn(result, 'key-2');
  await waitFor(() => expect(result.current.web.publishedHost).toBe('p1.book.cloud'));
  expect(library.off).toBe(false);
  expect(sites).toHaveLength(1); // the address it had, not a new one
  expect(Socket.all[1].url).toContain('site=s1');
});
