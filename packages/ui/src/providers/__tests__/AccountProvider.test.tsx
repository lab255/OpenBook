import React, {useEffect, useSyncExternalStore} from 'react';
import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {renderHook, act, waitFor, cleanup, fireEvent, screen} from '@testing-library/react';
import {API, AccountClient, decodeIdentity, getIdentityCredential, getServerUrlOverride, onServerOverrideChange, setForwardingAudience, setIdentityToken, setServerUrlOverride} from '@book.dev/sdk';
import {ACCOUNT_CHANNEL, AccountProvider, useAccount} from '../AccountProvider';
import {PlatformCapabilitiesProvider, type AccountSecretStore, type PlatformCapabilities} from '../PlatformCapabilitiesProvider';
import {PreferencesProvider, usePreferences} from '../PreferencesProvider';
import {LibraryProvider, useLibrary} from '../LibraryProvider';
import {ConfirmProvider} from '../ConfirmProvider';
import {I18nProvider} from '../I18nProvider';
import {useSignOut} from '@/components/account/accountPerson';
import {isAway, isSigningIn, isSignInMissing, watchPerson} from '@/lib/person';

// ── A fake account.book.pub, keyed by device token. Each token resolves to a
//    distinct identity (issuer#sub + persona email), so the provider can label
//    and dedupe accounts the way it does against the real service. ─────────────
const PERSONAS: Record<string, {iss: string; sub: string; name: string; email: string}> = {
  'tok-work': {iss: 'https://account.book.pub', sub: 'work', name: 'Work User', email: 'work@corp.example'},
  // The same person's key after signing in again.
  'tok-work-new': {iss: 'https://account.book.pub', sub: 'work', name: 'Work User', email: 'work@corp.example'},
  'tok-personal': {iss: 'https://account.book.pub', sub: 'personal', name: 'Home', email: 'me@home.example'},
};
const subjectOf = (tok: string): string => `${PERSONAS[tok].iss}#${PERSONAS[tok].sub}`;

// A token that is valid for settings but issues NO identity (the 501/dev path):
// account.book.pub accepts it for /api/settings but returns 501 from /api/identity.
const NO_IDENTITY_TOKEN = 'tok-dev';
const settingsValid = (tok: string): boolean => !!PERSONAS[tok] || tok === NO_IDENTITY_TOKEN;

// Test-controllable fakes, reset in beforeEach:
//  • settingsPuts — every PUT /api/settings the provider made, by token (so a test
//    can assert account A's blob is never pushed under account B's token).
//  • failSettingsGet — tokens whose next GET /api/settings returns 500, to force a
//    transient reconcile failure on an already-connected account.
//  • rejectAudMints — the account 400s any mint carrying an `aud` query (its
//    DEFAULT posture when no audience allowlist is configured — the bug class the
//    unscoped-fallback fix targets).
//  • failIdentityMint — tokens whose identity mint 503s (a transient failure).
//  • identityMintUrls — every /api/identity/token URL requested, in order.
let settingsPuts: Array<{token: string; settings: Record<string, unknown>}> = [];
//  • serverBlobs — a per-token stored settings blob the GET returns (defaults to an
//    empty blob). Lets an interop test stand up a server holding only the legacy
//    `workspaces` key, or the new `libraries` key, and assert the client dual-reads.
const serverBlobs = new Map<string, {settings: Record<string, unknown>; updatedAt: string}>();
const failSettingsGet = new Set<string>();
//  • keepSettings — the service keeps what is sent, as the real one does.
let keepSettings = false;
//  • holdSettings — tokens whose next settings answer waits, to make it a late one.
const holdSettings = new Map<string, Promise<void>>();
//  • holdIdentity — the same for the next identity answer.
const holdIdentity = new Map<string, Promise<void>>();
//  • refuseSettings — tokens the account service no longer accepts (401).
const refuseSettings = new Set<string>();
let rejectAudMints = false;
const failIdentityMint = new Set<string>();
//  • revokeIdentityMint — tokens whose identity mint 401s (the device token was
//    revoked/blocked server-side): a terminal auth failure that must surface a
//    visible re-auth state and drop the dead JWS, never a silent guest downgrade.
const revokeIdentityMint = new Set<string>();
//  • stopIdentityMint — tokens whose service has stopped issuing identities (501).
const stopIdentityMint = new Set<string>();
let identityMintUrls: string[] = [];
let ableRefreshRequests: Array<{method: string; authorization: string}> = [];
let failAbleRefresh = false;
let rejectAbleRefresh = false;
let ableRenewalSequence = 0;
const putsFor = (tok: string): Array<{token: string; settings: Record<string, unknown>}> =>
  settingsPuts.filter((p) => p.token === tok);

const b64u = (o: unknown): string => {
  let bin = '';
  for (const byte of new TextEncoder().encode(JSON.stringify(o))) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
/** Keys count from here, so a key made twice in a test is the same one, whatever the clock. */
let testStarted = Date.now();
const fakeJws = (tok: string, options: {expiresInMs?: number; marker?: string} = {}): string => {
  const p = PERSONAS[tok];
  const claims = {
    iss: p.iss,
    sub: p.sub,
    name: p.name,
    email: p.email,
    exp: Math.floor((testStarted + (options.expiresInMs ?? 3_600_000)) / 1000),
    ...(options.marker ? {jti: options.marker} : {}),
  };
  return `${b64u({alg: 'EdDSA', typ: 'JWT'})}.${b64u(claims)}.sig`;
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
}

function installFetchStub(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
      const tok = auth?.replace(/^Bearer\s+/, '') ?? '';
      if (url.includes(API.ableOauthRefresh)) {
        const method = init?.method ?? 'GET';
        ableRefreshRequests.push({method, authorization: auth ?? ''});
        if (method === 'DELETE') return new Response(null, {status: 204});
        if (rejectAbleRefresh) return jsonResponse(401, {error: 'able session could not be renewed'});
        if (failAbleRefresh) return jsonResponse(502, {error: 'able session could not be renewed'});
        ableRenewalSequence += 1;
        const identity = fakeJws('tok-work', {marker: `able-renewal-${ableRenewalSequence}`});
        return jsonResponse(200, {
          identity,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      if (url.includes('/api/identity/token')) {
        identityMintUrls.push(url);
        const held = holdIdentity.get(tok);
        holdIdentity.delete(tok);
        await held;
        if (revokeIdentityMint.has(tok)) return jsonResponse(401, {}); // device token revoked/blocked
        if (failIdentityMint.has(tok)) return jsonResponse(503, {}); // transient outage
        if (!PERSONAS[tok] || stopIdentityMint.has(tok)) return jsonResponse(501, {}); // issuance not configured
        if (rejectAudMints && url.includes('aud=')) {
          return jsonResponse(400, {error: 'audience binding is not configured on this server'});
        }
        return jsonResponse(200, {identity: fakeJws(tok), expiresAt: new Date(Date.now() + 3600_000).toISOString()});
      }
      if (url.includes('/api/settings')) {
        const held = holdSettings.get(tok);
        holdSettings.delete(tok);
        await held;
        if (refuseSettings.has(tok)) return jsonResponse(401, {});
        if (init?.method === 'PUT') {
          let settings: Record<string, unknown> = {};
          try {
            settings = (JSON.parse(String(init?.body ?? '{}')) as {settings?: Record<string, unknown>}).settings ?? {};
          } catch {
            /* ignore */
          }
          settingsPuts.push({token: tok, settings});
          if (keepSettings) serverBlobs.set(tok, {settings, updatedAt: new Date().toISOString()});
          return jsonResponse(200, {updatedAt: new Date().toISOString()});
        }
        if (failSettingsGet.has(tok)) return jsonResponse(500, {}); // forced transient failure
        if (!settingsValid(tok)) return jsonResponse(401, {}); // unknown/rejected token
        const seeded = serverBlobs.get(tok);
        if (seeded) return jsonResponse(200, seeded);
        return jsonResponse(200, {settings: {}, updatedAt: new Date().toISOString()});
      }
      return jsonResponse(404, {});
    }),
  );
}

const tokenKey = (id: string): string => `openbook.account.token.${id}`;
const readIndex = (): Array<{id: string; email: string | null; subject: string | null}> =>
  JSON.parse(localStorage.getItem('openbook.accounts') ?? '[]');

function makeWrapper(platform: PlatformCapabilities = {}) {
  const Wrapper = ({children}: {children: React.ReactNode}) => (
    <PlatformCapabilitiesProvider value={platform}>
      <PreferencesProvider>
        <LibraryProvider>
          <AccountProvider>{children}</AccountProvider>
        </LibraryProvider>
      </PreferencesProvider>
    </PlatformCapabilitiesProvider>
  );
  Wrapper.displayName = 'TestAccountWrapper';
  return Wrapper;
}

function renderAccount(platform?: PlatformCapabilities) {
  return renderHook(() => useAccount(), {wrapper: makeWrapper(platform)});
}

type Hook = ReturnType<typeof renderAccount>['result'];

/** Drive the manual-code path (skips the CSRF nonce a real deep link carries). */
async function addAccount(result: Hook, tok: string): Promise<void> {
  act(() => result.current.submitCode(tok));
  await waitFor(() => expect(result.current.status).toBe('connected'));
  await waitFor(() => expect(result.current.token).toBe(tok));
}

// Shared across both suites below (multi-account + identity resilience).
beforeEach(() => {
  testStarted = Date.now();
  localStorage.clear();
  sessionStorage.clear();
  setIdentityToken(null);
  settingsPuts = [];
  serverBlobs.clear();
  failSettingsGet.clear();
  keepSettings = false;
  holdSettings.clear();
  holdIdentity.clear();
  refuseSettings.clear();
  rejectAudMints = false;
  failIdentityMint.clear();
  revokeIdentityMint.clear();
  stopIdentityMint.clear();
  identityMintUrls = [];
  ableRefreshRequests = [];
  failAbleRefresh = false;
  rejectAbleRefresh = false;
  ableRenewalSequence = 0;
  installFetchStub();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setIdentityToken(null);
  localStorage.clear();
  sessionStorage.clear();
});

describe('AccountProvider — delegated able sign-in', () => {
  const pendingState = (): string =>
    (JSON.parse(sessionStorage.getItem('openbook.account.pending') ?? '{}') as {state?: string}).state ?? '';

  function popupHarness(): ReturnType<typeof vi.fn> {
    const replace = vi.fn();
    vi.spyOn(window, 'open').mockReturnValue({location: {replace}} as unknown as Window);
    return replace;
  }

  it('navigates the reserved popup to the able authorize route after a 204 same-origin probe', async () => {
    const replace = popupHarness();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(null, {status: 204}));
    const {result} = renderAccount();

    act(() => result.current.signIn());

    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    expect(result.current.ableMode).toBe(true);
    const state = pendingState();
    const target = new URL(String(replace.mock.calls[0][0]));
    expect(target.origin).toBe(window.location.origin);
    expect(target.pathname).toBe(API.ableOauthAuthorize);
    expect(target.searchParams.get('handoff_state')).toBe(state);
    expect(state).not.toBe('');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const probe = new URL(String(fetchMock.mock.calls[0][0]));
    expect(probe.origin + probe.pathname).toBe(`${window.location.origin}${API.ableOauthAuthorize}`);
    expect(probe.searchParams.get('probe')).toBe('1');
  });

  it.each([
    ['404 response', () => Promise.resolve(new Response(null, {status: 404}))],
    ['network failure', () => Promise.reject(new Error('offline'))],
  ])('retains the account connect URL after a probe %s', async (_case, probeResult) => {
    const replace = popupHarness();
    vi.mocked(fetch).mockImplementationOnce(probeResult);
    const {result} = renderAccount();

    act(() => result.current.signIn());

    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    const state = pendingState();
    const expected = new AccountClient().connectUrl({
      redirectUri: `${window.location.origin}/account/callback`,
      state,
      name: `OpenBook Web · ${localStorage.getItem('openbook.deviceId')}`,
    });
    expect(replace).toHaveBeenCalledWith(expected);
    expect(result.current.ableMode).toBe(false);
    expect(new URL(expected).searchParams.get('state')).toBe(state);
    expect(state).not.toBe('');
  });

  it('tells the sign-in window whom it signed in, or that it couldn\'t, and answers no other window', async () => {
    popupHarness();
    const channel = new BroadcastChannel(ACCOUNT_CHANNEL);
    const answers: unknown[] = [];
    channel.addEventListener('message', (event) => answers.push(event.data));
    const {result} = renderAccount();
    const returnWith = (token: string): string => {
      act(() => result.current.signIn());
      const state = pendingState();
      channel.postMessage({type: 'openbook-account-token', token, state: 'another sign-in'});
      channel.postMessage({type: 'openbook-account-token', token, state});
      return state;
    };
    const first = returnWith('tok-work');
    await waitFor(() => expect(answers).toEqual([
      {type: 'openbook-account-result', state: first, ok: true, name: 'Work User'},
    ]));
    await waitFor(() => expect(result.current.signedIn).toEqual({name: 'Work User'}));
    const announced = result.current.signedIn;
    const second = returnWith('refused-token');
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(answers[1]).toEqual({type: 'openbook-account-result', state: second, ok: false, name: null});
    expect(result.current.signedIn).toBe(announced);
    channel.close();
  });

  it('tells the sign-in window whom it signed in, also when the person chose another account meanwhile', async () => {
    popupHarness();
    const channel = new BroadcastChannel(ACCOUNT_CHANNEL);
    const answers: unknown[] = [];
    channel.addEventListener('message', (event) => answers.push(event.data));
    const keys = new Map<string, string>();
    let stored = Promise.resolve();
    const {result} = renderAccount({account: {secretStore: {
      get: async (id) => keys.get(id) ?? null,
      set: async (id, tok) => { await stored; keys.set(id, tok); },
      delete: async (id) => void keys.delete(id),
    }}});
    await addAccount(result, 'tok-work');
    const work = result.current.activeAccountId!;
    let release = (): void => undefined;
    stored = new Promise((resolve) => { release = resolve; });
    act(() => result.current.signIn());
    const state = pendingState();
    channel.postMessage({type: 'openbook-account-token', token: 'tok-personal', state});
    await waitFor(() => expect(decodeIdentity(getIdentityCredential().jws ?? '')?.claims.sub).toBe('personal'));
    act(() => result.current.setActiveAccount(work));
    release();
    await waitFor(() => expect(answers).toEqual([{type: 'openbook-account-result', state, ok: true, name: 'Home'}]));
    await waitFor(() => expect(result.current.signedIn).toEqual({name: 'Home'}));
    expect(result.current.activeAccountId).toBe(work);
    expect(result.current.token).toBe('tok-work');
    channel.close();
  });

  it('stops waiting when its own sign-in ended, and not for another', async () => {
    popupHarness();
    const channel = new BroadcastChannel(ACCOUNT_CHANNEL);
    const {result} = renderAccount();
    act(() => result.current.signIn());
    const state = pendingState();
    expect(result.current.status).toBe('connecting');
    channel.postMessage({type: 'openbook-account-ended', state: 'another sign-in'});
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    expect(result.current.status).toBe('connecting');
    expect(result.current.signInPending).toBe(true);
    channel.postMessage({type: 'openbook-account-ended', state});
    await waitFor(() => expect(result.current.status).toBe('disconnected'));
    expect(result.current.signInPending).toBe(false);
    expect(sessionStorage.getItem('openbook.account.pending')).toBeNull();
    channel.close();
  });

  it('remembers the page only when the sign-in has to use this tab', async () => {
    const replace = popupHarness();
    history.replaceState(null, '', '/?page=p1#b2');
    sessionStorage.setItem('openbook.account.return', '/left-over');
    const {result} = renderAccount();
    act(() => result.current.signIn());
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(sessionStorage.getItem('openbook.account.return')).toBeNull();

    vi.mocked(window.open).mockReturnValue(null); // blocked
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // jsdom can't navigate
    act(() => result.current.signIn());
    await waitFor(() => expect(sessionStorage.getItem('openbook.account.return')).toBe('/?page=p1#b2'));
    history.replaceState(null, '', '/');
  });
});

describe('AccountProvider — multi-account (OB-194)', () => {
  it('accepts a bridged identity assertion without treating it as an account API bearer', async () => {
    const {result} = renderAccount();
    const assertion = fakeJws('tok-work');
    act(() => result.current.submitCode(assertion));

    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(result.current.connected).toBe(true);
    expect(result.current.token).toBeNull();
    expect(getIdentityCredential().jws).toBe(assertion);
    expect(settingsPuts).toHaveLength(0);
    expect(readIndex()[0]).toMatchObject({subject: subjectOf('tok-work')});
  });

  it('presents a bridged identity only to the server this page came from', async () => {
    localStorage.setItem('openbook.serverUrl', 'https://books.example');
    const {result} = renderAccount();
    act(() => result.current.submitCode(fakeJws('tok-work')));
    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(getIdentityCredential().jws).toBeUndefined();
  });

  it('auto-renews an able identity before expiry and rotates its local assertion', async () => {
    const {result} = renderAccount();
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const prior = fakeJws('tok-work', {marker: 'able-initial'});
    act(() => result.current.submitCode(prior));
    await waitFor(() => expect(result.current.status).toBe('connected'));
    const id = result.current.activeAccountId!;
    const renewalTimer = timeoutSpy.mock.calls.find(([, delay]) => Number(delay) > 3_000_000);
    expect(Number(renewalTimer?.[1])).toBeGreaterThan(3_500_000);
    expect(Number(renewalTimer?.[1])).toBeLessThanOrEqual(3_600_000);

    act(() => (renewalTimer?.[0] as () => void)());

    await waitFor(() => expect(ableRefreshRequests).toHaveLength(1));
    await waitFor(() => expect(getIdentityCredential().jws).not.toBe(prior));
    expect(ableRefreshRequests[0]).toEqual({
      method: 'POST',
      authorization: `Bearer ${prior}`,
    });
    expect(localStorage.getItem(tokenKey(id))).toBe(getIdentityCredential().jws);
    expect(result.current.identityExpired).toBe(false);
  });

  it('falls back to identityExpired when able renewal fails at expiry', async () => {
    const {result} = renderAccount();
    const expiring = fakeJws('tok-work', {expiresInMs: 10_000, marker: 'able-expiring'});
    act(() => result.current.submitCode(expiring));
    await waitFor(() => expect(result.current.status).toBe('connected'));
    failAbleRefresh = true;

    act(() => result.current.syncNow());

    await waitFor(() => expect(result.current.identityExpired).toBe(true));
    expect(result.current.status).toBe('error');
    expect(getIdentityCredential().jws).toBeUndefined();
    expect(ableRefreshRequests).toEqual([{
      method: 'POST',
      authorization: `Bearer ${expiring}`,
    }]);
  });

  it('surfaces rejected able renewal as a re-authentication error', async () => {
    const {result} = renderAccount();
    const expiring = fakeJws('tok-work', {expiresInMs: 10_000, marker: 'able-rejected'});
    act(() => result.current.submitCode(expiring));
    await waitFor(() => expect(result.current.status).toBe('connected'));
    rejectAbleRefresh = true;

    act(() => result.current.syncNow());

    // First it waits for a key that another window may be fetching.
    await waitFor(() => expect(result.current.identityExpired).toBe(true), {timeout: 5_000});
    expect(result.current.error).toBe('That sign-in was rejected. Please sign in again.');
  });

  it('renews a just-expired stored able identity during activation', async () => {
    const id = 'expired-bridge';
    const expired = fakeJws('tok-work', {expiresInMs: -1_000, marker: 'able-just-expired'});
    localStorage.setItem('openbook.accounts', JSON.stringify([{
      id,
      name: 'Work User',
      email: 'work@corp.example',
      subject: subjectOf('tok-work'),
      accountUrl: PERSONAS['tok-work'].iss,
      connectedAt: Date.now() - 3_600_000,
      lastServerUpdatedAt: null,
      identityOnly: true,
    }]));
    localStorage.setItem('openbook.accounts.active', id);
    localStorage.setItem(tokenKey(id), expired);

    const {result} = renderAccount();

    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(result.current.identityExpired).toBe(false);
    expect(ableRefreshRequests).toEqual([{
      method: 'POST',
      authorization: `Bearer ${expired}`,
    }]);
    expect(localStorage.getItem(tokenKey(id))).toBe(getIdentityCredential().jws);
    expect(getIdentityCredential().jws).not.toBe(expired);
  });

  it('sends authenticated refresh-token cleanup when removing an able account', async () => {
    const {result} = renderAccount();
    const assertion = fakeJws('tok-work', {marker: 'able-remove'});
    act(() => result.current.submitCode(assertion));
    await waitFor(() => expect(result.current.status).toBe('connected'));

    act(() => result.current.signOut());

    await waitFor(() => expect(result.current.status).toBe('disconnected'));
    expect(ableRefreshRequests).toEqual([{
      method: 'DELETE',
      authorization: `Bearer ${assertion}`,
    }]);
  });

  it('ends an able session at the next start when its key couldn’t be deleted before', async () => {
    localStorage.setItem('openbook.accounts.undeleted', JSON.stringify({gone: true}));
    localStorage.setItem(tokenKey('gone'), 'left-behind');
    renderAccount();
    await waitFor(() => expect(localStorage.getItem(tokenKey('gone'))).toBeNull());
    expect(localStorage.getItem('openbook.accounts.undeleted')).toBeNull();
    expect(ableRefreshRequests).toEqual([{method: 'DELETE', authorization: 'Bearer left-behind'}]);
  });

  it('doesn’t wait for the end of an able session longer than ten seconds', async () => {
    const {result} = renderAccount();
    act(() => result.current.submitCode(fakeJws('tok-work', {marker: 'one'})));
    await waitFor(() => expect(result.current.status).toBe('connected'));
    const id = result.current.activeAccountId!;
    const answers = vi.mocked(fetch).getMockImplementation()!;
    let asked = 0;
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (init?.method !== 'DELETE') return answers(input, init);
      asked += 1;
      return new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))));
    });
    vi.useFakeTimers();
    try {
      const again = fakeJws('tok-work', {marker: 'two'});
      act(() => result.current.signOut());
      act(() => result.current.submitCode(again)); // waits for that
      await act(() => vi.advanceTimersByTimeAsync(9_900));
      expect(asked).toBe(1);
      expect(localStorage.getItem(tokenKey(id))).not.toBe(again);
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(localStorage.getItem(tokenKey(id))).toBe(again);
      expect(result.current).toMatchObject({activeAccountId: id, status: 'connected'});
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks an expired stored bridged identity as errored when able renewal fails', async () => {
    const id = 'expired-bridge';
    const expired = `${b64u({alg: 'EdDSA', typ: 'JWT'})}.${b64u({
      iss: PERSONAS['tok-work'].iss,
      sub: PERSONAS['tok-work'].sub,
      exp: Math.floor(Date.now() / 1000) - 1,
    })}.sig`;
    localStorage.setItem('openbook.accounts', JSON.stringify([{
      id,
      name: 'Work User',
      email: 'work@corp.example',
      subject: subjectOf('tok-work'),
      accountUrl: PERSONAS['tok-work'].iss,
      connectedAt: Date.now() - 3600_000,
      lastServerUpdatedAt: null,
      identityOnly: true,
    }]));
    localStorage.setItem('openbook.accounts.active', id);
    localStorage.setItem(tokenKey(id), expired);
    const fetchMock = vi.mocked(fetch);

    const {result} = renderAccount();

    failAbleRefresh = true;
    await waitFor(() => expect(result.current.identityExpired).toBe(true));
    expect(result.current.status).toBe('error');
    expect(result.current.token).toBeNull();
    expect(getIdentityCredential().jws).toBeUndefined();
    expect(fetchMock).toHaveBeenCalled();
    expect(ableRefreshRequests).toHaveLength(1);
    expect(identityMintUrls).toHaveLength(0);
    expect(settingsPuts).toHaveLength(0);
  });

  it('adds an account, makes it active, and stores its token in a namespaced slot', async () => {
    const {result} = renderAccount();
    await waitFor(() => expect(result.current.status).toBe('disconnected'));

    await addAccount(result, 'tok-work');

    expect(result.current.accounts).toHaveLength(1);
    const id = result.current.activeAccountId!;
    expect(id).toBeTruthy();
    expect(result.current.connected).toBe(true);
    expect(result.current.accounts[0]).toMatchObject({id, email: 'work@corp.example', status: 'connected'});

    // The device token is persisted under a per-account namespaced key…
    expect(localStorage.getItem(tokenKey(id))).toBe('tok-work');
    // …and never inlined into the (non-secret) account index.
    expect(localStorage.getItem('openbook.accounts')).not.toContain('tok-work');

    // The active account's identity JWS was minted and handed to the data client.
    const jws = getIdentityCredential().jws!;
    expect(decodeIdentity(jws)?.claims.email).toBe('work@corp.example');
  });

  it('a second sign-in ADDS without evicting the first; switching activates either', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const workId = result.current.activeAccountId!;

    await addAccount(result, 'tok-personal');
    const personalId = result.current.activeAccountId!;

    expect(workId).not.toBe(personalId);
    expect(result.current.accounts).toHaveLength(2);
    // Latest sign-in is active; the first is retained.
    expect(result.current.activeAccountId).toBe(personalId);
    expect(decodeIdentity(getIdentityCredential().jws!)?.claims.email).toBe('me@home.example');

    // Both tokens live in distinct namespaced slots — no cross-account leakage.
    expect(localStorage.getItem(tokenKey(workId))).toBe('tok-work');
    expect(localStorage.getItem(tokenKey(personalId))).toBe('tok-personal');

    // Switch back to the work account: identity + token follow the active one.
    act(() => result.current.setActiveAccount(workId));
    await waitFor(() => expect(result.current.activeAccountId).toBe(workId));
    await waitFor(() => expect(result.current.token).toBe('tok-work'));
    await waitFor(() => expect(decodeIdentity(getIdentityCredential().jws!)?.claims.email).toBe('work@corp.example'));
  });

  it('re-signing the same account refreshes its slot rather than duplicating it', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const firstId = result.current.activeAccountId!;

    await addAccount(result, 'tok-work'); // same identity subject
    expect(result.current.accounts).toHaveLength(1);
    expect(result.current.activeAccountId).toBe(firstId);
    expect(readIndex()[0].subject).toBe(subjectOf('tok-work'));
  });

  it('removeAccount drops only that account; removing the active one falls back to another', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const workId = result.current.activeAccountId!;
    await addAccount(result, 'tok-personal');
    const personalId = result.current.activeAccountId!;

    // Remove the active (personal) account → active falls back to work.
    act(() => result.current.removeAccount(personalId));
    await waitFor(() => expect(result.current.activeAccountId).toBe(workId));
    expect(result.current.accounts).toHaveLength(1);
    // Only the removed account's secret slot is cleared.
    expect(localStorage.getItem(tokenKey(personalId))).toBeNull();
    expect(localStorage.getItem(tokenKey(workId))).toBe('tok-work');
    await waitFor(() => expect(decodeIdentity(getIdentityCredential().jws!)?.claims.email).toBe('work@corp.example'));
  });

  it('gives an account that signs in again the id it had, and another person never', async () => {
    const {result} = renderAccount({forwarding: {keyStore: {load: async () => null}}} as unknown as PlatformCapabilities);
    await addAccount(result, 'tok-work');
    const work = result.current.activeAccountId!;
    const heard: unknown[] = [];
    const stop = result.current.onLeave!((id, removed) => {
      heard.push([id, removed, localStorage.getItem(tokenKey(id)) !== null]);
    });
    act(() => result.current.signOut());
    expect(heard).toEqual([[work, false, true]]); // told before the key is gone
    await waitFor(() => expect(result.current.status).toBe('disconnected'));

    await addAccount(result, 'tok-personal');
    const personal = result.current.activeAccountId!;
    expect(personal).not.toBe(work);
    await addAccount(result, 'tok-work-new');
    expect(result.current.activeAccountId).toBe(work);

    act(() => result.current.removeAccount(work)); // a removed account isn't named later
    expect(heard[1]).toEqual([work, true, true]);
    stop();
    await waitFor(() => expect(result.current.activeAccountId).toBe(personal));
    act(() => result.current.signOut());
    expect(heard).toHaveLength(2);
  });

  it('keeps nothing of a former account where it can’t have a web address', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    act(() => result.current.signOut());
    await waitFor(() => expect(result.current.status).toBe('disconnected'));
    expect(localStorage.getItem('openbook.accounts.former')).toBeNull();
  });

  it('signing out removes the comments that person has not sent, and nobody else’s', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const work = result.current.activeAccountId!;
    await addAccount(result, 'tok-personal');
    const personal = result.current.activeAccountId!;
    const draft = (person: string) => `openbook.commentDraft.${person}.local.p.b`;
    for (const person of [work, personal, 'guest']) localStorage.setItem(draft(person), '[{"t":"private"}]');

    act(() => result.current.signOut());
    await waitFor(() => expect(result.current.activeAccountId).toBe(work));
    expect([work, personal, 'guest'].map((person) => localStorage.getItem(draft(person)) !== null)).toEqual([true, false, false]);
  });

  it('signs out only after the windows with libraries from the web have closed', async () => {
    let closed!: (all: boolean) => void;
    const only = vi.fn(() => new Promise<boolean>((resolve) => { closed = resolve; }));
    const {result} = renderAccount({libraryWindows: {only}} as unknown as PlatformCapabilities);
    for (const leave of ['signOut', 'removeAccount'] as const) {
      await addAccount(result, 'tok-work');
      const id = result.current.activeAccountId!;
      for (const all of [false, true]) { // Somebody keeps one open, and then not.
        only.mockClear();
        act(() => result.current[leave](id));
        expect(only.mock.calls).toEqual([[null]]);
        await act(async () => { await new Promise((next) => setTimeout(next, 20)); });
        expect(localStorage.getItem(tokenKey(id))).toBe('tok-work');
        await act(async () => { closed(all); });
        expect(localStorage.getItem(tokenKey(id))).toBe(all ? null : 'tok-work');
      }
      await waitFor(() => expect(result.current.status).toBe('disconnected'));
    }
  });

  it('signing out the only account goes fully disconnected and clears identity (single-account back-compat)', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const id = result.current.activeAccountId!;

    act(() => result.current.signOut());
    await waitFor(() => expect(result.current.status).toBe('disconnected'));
    expect(result.current.connected).toBe(false);
    expect(result.current.token).toBeNull();
    expect(result.current.accounts).toHaveLength(0);
    expect(result.current.activeAccountId).toBeNull();
    expect(localStorage.getItem(tokenKey(id))).toBeNull();
    expect(getIdentityCredential().jws).toBeUndefined();
  });

  it('migrates a pre-OB-194 single account on mount, into the namespaced store', async () => {
    // Seed the legacy single-account record the old provider wrote.
    localStorage.setItem(
      'openbook.account',
      JSON.stringify({token: 'tok-work', connectedAt: 123, lastServerUpdatedAt: '2026-01-01T00:00:00.000Z'}),
    );

    const {result} = renderAccount();
    await waitFor(() => expect(result.current.status).toBe('connected'));

    expect(result.current.accounts).toHaveLength(1);
    const id = result.current.activeAccountId!;
    expect(result.current.token).toBe('tok-work');
    // Token moved into the namespaced secret store; the legacy key is gone.
    expect(localStorage.getItem(tokenKey(id))).toBe('tok-work');
    expect(localStorage.getItem('openbook.account')).toBeNull();
    // Identity for the migrated (now active) account is minted.
    expect(decodeIdentity(getIdentityCredential().jws!)?.claims.email).toBe('work@corp.example');
  });

  it('uses a platform-provided secret store (the desktop keychain pattern) over localStorage', async () => {
    const mem = new Map<string, string>();
    const secretStore: AccountSecretStore = {
      get: async (id) => mem.get(id) ?? null,
      set: async (id, token) => void mem.set(id, token),
      delete: async (id) => void mem.delete(id),
    };
    const {result} = renderAccount({account: {secretStore}});
    await addAccount(result, 'tok-work');
    const id = result.current.activeAccountId!;

    // The token went into the injected store, not the localStorage fallback.
    expect(mem.get(id)).toBe('tok-work');
    expect(localStorage.getItem(tokenKey(id))).toBeNull();
  });

  it('adding a 2nd account with an empty remote does NOT push the first account’s blob (no settings bleed)', async () => {
    // Account A's local state carries a distinctive workspace. The genuine first
    // sign-in seeds it to A's empty server blob — the legitimate seed path.
    localStorage.setItem(
      'openbook.workspaces',
      JSON.stringify([{id: 'ws-acme', icon: '🅰️', name: 'Acme Corp', serverUrl: null}]),
    );

    const {result} = renderAccount();
    await waitFor(() => expect(result.current.status).toBe('disconnected'));

    await addAccount(result, 'tok-work');
    // A's blob was seeded — to A, and only A — carrying the local workspace.
    expect(putsFor('tok-work').length).toBeGreaterThan(0);
    expect(JSON.stringify(putsFor('tok-work'))).toContain('Acme Corp');

    // Add a SECOND account whose server settings are empty. An empty remote must
    // NOT cause account A's blob to be uploaded under account B's token — neither
    // by the reconcile seed nor by the debounced switch-race push.
    await addAccount(result, 'tok-personal');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1300)); // let any (wrong) debounced push fire
    });

    expect(putsFor('tok-personal')).toHaveLength(0);
  });

  it('re-signing a dev/identity-less account reuses its slot instead of duplicating it', async () => {
    const {result} = renderAccount();
    await addAccount(result, NO_IDENTITY_TOKEN); // the issuer asserts no identity (501)
    const firstId = result.current.activeAccountId!;
    expect(result.current.accounts).toHaveLength(1);
    // No verified identity was minted — the app is a named guest.
    expect(getIdentityCredential().jws).toBeUndefined();

    await addAccount(result, NO_IDENTITY_TOKEN); // same dev account, signed in again
    // Deduped by account URL (no subject to key on) — one slot, not two.
    expect(result.current.accounts).toHaveLength(1);
    expect(result.current.activeAccountId).toBe(firstId);
  });

  it('removing the active account clears its identity even when the fallback can’t mint one', async () => {
    const {result} = renderAccount();
    // A fallback account with its own identity…
    await addAccount(result, 'tok-personal');
    const personalId = result.current.activeAccountId!;
    // …then the account we'll remove, which carries a verified identity.
    await addAccount(result, 'tok-work');
    const workId = result.current.activeAccountId!;
    expect(decodeIdentity(getIdentityCredential().jws!)?.claims.email).toBe('work@corp.example');

    // The fallback's next reconcile fails transiently, so activating it can't mint a
    // replacement identity. The removed (work) account's JWS must already be gone —
    // cleared up front in forgetAccount — not lingering for the round-trip.
    failSettingsGet.add('tok-personal');
    act(() => result.current.removeAccount(workId));

    await waitFor(() => expect(result.current.activeAccountId).toBe(personalId));
    await waitFor(() => expect(getIdentityCredential().jws).toBeUndefined());
  });
});

describe('AccountProvider — an account whose sign-in is refused', () => {
  /** Two accounts, the second one active, whose sign-in the service then refuses. */
  async function refusedBesideAnother(): Promise<{result: Hook; refused: string; other: string}> {
    const {result} = renderAccount();
    await addAccount(result, 'tok-personal');
    const other = result.current.activeAccountId!;
    await addAccount(result, 'tok-work');
    const refused = result.current.activeAccountId!;
    refuseSettings.add('tok-work');
    act(() => result.current.syncNow());
    await waitFor(() => expect(result.current.status).toBe('error'));
    return {result, refused, other};
  }

  it('stays the active account, asks for a new sign-in, and acts as nobody else', async () => {
    const {result, refused, other} = await refusedBesideAnother();
    expect(result.current.activeAccountId).toBe(refused);
    expect(result.current.accounts.map((a) => [a.id, a.needsSignIn])).toEqual([[other, false], [refused, true]]);
    expect(result.current.connected).toBe(false);
    expect(result.current.token).toBeNull();
    expect(result.current.identityExpired).toBe(true);
    expect(getIdentityCredential().jws).toBeUndefined();
    // Nothing went out as the other account.
    expect(readIndex().map((row) => row.id).sort()).toEqual([other, refused].sort());
  });

  it('is still there, still refused, after a restart', async () => {
    const {refused} = await refusedBesideAnother();
    cleanup();
    const {result} = renderAccount();
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.activeAccountId).toBe(refused);
    expect(result.current.accounts.find((a) => a.id === refused)?.needsSignIn).toBe(true);
    expect(getIdentityCredential().jws).toBeUndefined();
  });

  it('comes back to the same place after signing in again', async () => {
    const {result, refused} = await refusedBesideAnother();
    refuseSettings.clear();
    await addAccount(result, 'tok-work');
    expect(result.current.activeAccountId).toBe(refused);
    expect(result.current.accounts).toHaveLength(2);
    expect(result.current.accounts.every((a) => !a.needsSignIn)).toBe(true);
    expect(result.current.identityExpired).toBe(false);
  });

  it('keeps its mark when you switch to another account', async () => {
    const {result, refused, other} = await refusedBesideAnother();
    act(() => result.current.setActiveAccount(other));
    await waitFor(() => expect(result.current.status).toBe('connected'));
    expect(result.current.identityExpired).toBe(false);
    expect(result.current.accounts.find((a) => a.id === refused)).toMatchObject({needsSignIn: true, status: 'error'});
  });

  it('keeps comments you have not sent', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const draft = `openbook.commentDraft.${result.current.activeAccountId!}.local.p.b`;
    localStorage.setItem(draft, '[{"t":"private"}]');
    refuseSettings.add('tok-work');
    act(() => result.current.syncNow());
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(localStorage.getItem(draft)).not.toBeNull();
  });

  it('asks for a sign-in when the stored key is missing, instead of moving to another account', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-personal');
    const lost = result.current.activeAccountId!;
    await addAccount(result, 'tok-work');
    cleanup();
    localStorage.removeItem(tokenKey(lost));

    const again = renderAccount();
    await waitFor(() => expect(again.result.current.status).toBe('connected'));
    act(() => again.result.current.setActiveAccount(lost));
    await waitFor(() => expect(again.result.current.status).toBe('error'));
    expect(again.result.current.activeAccountId).toBe(lost);
    expect(again.result.current.accounts).toHaveLength(2);
    expect(getIdentityCredential().jws).toBeUndefined();
  });

  it('notices when the service refuses a background save', async () => {
    const {result} = renderHook(() => ({account: useAccount(), preferences: usePreferences()}), {wrapper: makeWrapper()});
    act(() => result.current.account.submitCode('tok-work'));
    await waitFor(() => expect(result.current.account.status).toBe('connected'));
    const id = result.current.account.activeAccountId;
    refuseSettings.add('tok-work');
    act(() => result.current.preferences.update({profile: {name: 'New name'}}));
    await waitFor(() => expect(result.current.account.accounts[0].needsSignIn).toBe(true), {timeout: 4000});
    expect(result.current.account.activeAccountId).toBe(id);
    expect(result.current.account.token).toBeNull();
  });

  it('leaves the account in use alone when a second sign-in is refused', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const jws = getIdentityCredential().jws;
    act(() => result.current.submitCode('tok-unknown'));
    await waitFor(() => expect(result.current.error).toBe('That sign-in was rejected. Please try again.'));
    expect(result.current.status).toBe('connected');
    expect(result.current.connected).toBe(true);
    expect(result.current.accounts).toHaveLength(1);
    expect(getIdentityCredential().jws).toBe(jws);
  });

  it('leaves an able account in use alone when a second sign-in is refused', async () => {
    const {result} = renderAccount();
    act(() => result.current.submitCode(fakeJws('tok-work')));
    await waitFor(() => expect(result.current.connected).toBe(true));
    act(() => result.current.submitCode('tok-unknown'));
    await waitFor(() => expect(result.current.error).toBe('That sign-in was rejected. Please try again.'));
    expect(result.current.connected).toBe(true);
    expect(getIdentityCredential().jws).toBeTruthy();
  });
});

describe('AccountProvider — only the key in use can refuse an account', () => {
  /** Two windows with the same account; the first signs in again and the service then
   *  drops the key the second one still has. */
  async function signedInAgainElsewhere(): Promise<{second: Hook; id: string}> {
    const first = renderAccount().result;
    await addAccount(first, 'tok-work');
    const second = renderAccount().result;
    await waitFor(() => expect(second.current.status).toBe('connected'));
    await addAccount(first, 'tok-work-new');
    refuseSettings.add('tok-work');
    return {second, id: first.current.activeAccountId!};
  }

  it('takes over the new key when another window has signed in again', async () => {
    const {second, id} = await signedInAgainElsewhere();
    act(() => second.current.syncNow());
    await waitFor(() => expect(second.current.token).toBe('tok-work-new'));
    await waitFor(() => expect(second.current.status).toBe('connected'));
    expect(second.current.accounts.map((a) => [a.id, a.needsSignIn])).toEqual([[id, false]]);
    expect(second.current.identityExpired).toBe(false);
  });

  it('refuses once the new key is rejected too', async () => {
    const {second} = await signedInAgainElsewhere();
    refuseSettings.add('tok-work-new');
    act(() => second.current.syncNow());
    await waitFor(() => expect(second.current.accounts[0].needsSignIn).toBe(true));
    expect(second.current.token).toBeNull();
  });

  it('takes over an able key that another window is renewing at the same moment', async () => {
    const {result} = renderAccount();
    act(() => result.current.submitCode(fakeJws('tok-work', {expiresInMs: 10_000, marker: 'old'})));
    await waitFor(() => expect(result.current.status).toBe('connected'));
    rejectAbleRefresh = true; // the key has been used by the other window
    act(() => result.current.syncNow());
    await waitFor(() => expect(ableRefreshRequests).toHaveLength(1));
    const renewed = fakeJws('tok-work', {marker: 'renewed elsewhere'});
    localStorage.setItem(tokenKey(result.current.activeAccountId!), renewed);
    await waitFor(() => expect(getIdentityCredential().jws).toBe(renewed), {timeout: 5_000});
    expect(result.current.status).toBe('connected');
    expect(result.current.accounts[0].needsSignIn).toBe(false);
  });

  it('ignores a late refusal of the old key after a new sign-in', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    let answer = (): void => undefined;
    holdSettings.set('tok-work', new Promise((resolve) => { answer = resolve; }));
    refuseSettings.add('tok-work');
    act(() => result.current.syncNow());
    await addAccount(result, 'tok-work-new');
    await act(async () => {
      answer();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(result.current.token).toBe('tok-work-new');
    expect(result.current.status).toBe('connected');
    expect(result.current.accounts.map((a) => a.needsSignIn)).toEqual([false]);
  });
});

describe('AccountProvider — answers that come too late', () => {
  type Named = Array<{name: string}>;
  const libraryOf = (name: string) => ({settings: {libraries: [{id: name, icon: '📚', name, serverUrl: `https://${name.toLowerCase()}.example`}]}, updatedAt: new Date().toISOString()});
  const both = (platform?: PlatformCapabilities) =>
    renderHook(() => ({account: useAccount(), library: useLibrary()}), {wrapper: makeWrapper(platform)});
  type Both = ReturnType<typeof both>['result'];
  const signInAs = async (result: Both, tok: string): Promise<string> => {
    act(() => result.current.account.submitCode(tok));
    await waitFor(() => expect(result.current.account.token).toBe(tok));
    await waitFor(() => expect(result.current.account.status).toBe('connected'));
    return result.current.account.activeAccountId!;
  };
  /** Makes the next answer to `tok` wait until the returned function is called. */
  const hold = (answers: Map<string, Promise<void>>, tok: string): (() => Promise<void>) => {
    let release = (): void => undefined;
    answers.set(tok, new Promise((resolve) => { release = resolve; }));
    return () => act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  };
  /** Signs in up to the point where the settings are here and the identity isn't. The
   *  service is asked for that one twice, first to learn who it is. */
  const signInHalfway = async (result: Both, tok: string): Promise<() => Promise<void>> => {
    const asked = identityMintUrls.length;
    const settings = hold(holdSettings, tok);
    act(() => result.current.account.submitCode(tok));
    await waitFor(() => expect(identityMintUrls).toHaveLength(asked + 1));
    await waitFor(() => expect(holdSettings.has(tok)).toBe(false));
    const mint = hold(holdIdentity, tok);
    await settings();
    await waitFor(() => expect(identityMintUrls).toHaveLength(asked + 2));
    return mint;
  };
  const identity = (): string | undefined => {
    const {jws} = getIdentityCredential();
    return jws ? decodeIdentity(jws)?.claims.sub : undefined;
  };
  const uses = (result: Both, tok: string, library: string): void => {
    expect(result.current.account.token).toBe(tok);
    expect(result.current.account.status).toBe('connected');
    expect(identity()).toBe(PERSONAS[tok].sub);
    expect((result.current.library.libraries as Named).map((lib) => lib.name)).toEqual(['My Library', library]);
    expect((result.current.account.syncedLibraries as Named).map((lib) => lib.name)).toContain(library);
  };

  beforeEach(() => {
    serverBlobs.set('tok-work', libraryOf('Work'));
    serverBlobs.set('tok-personal', libraryOf('Personal'));
  });

  it.each([
    ['works', () => undefined, 'work'],
    ['is refused', () => { revokeIdentityMint.add('tok-work'); }, undefined],
    ['finds the service down', () => { failIdentityMint.add('tok-work'); }, undefined],
    ['has no key left', () => { localStorage.removeItem(tokenKey(localStorage.getItem('openbook.accounts.active')!)); }, undefined],
  ])('says from the start that the stored account is being signed in, until that %s', async (_end, prepare, sub) => {
    const first = both();
    await signInAs(first.result, 'tok-work');
    first.unmount();
    setIdentityToken(null);
    prepare();
    const mint = hold(holdIdentity, 'tok-work');
    let asked = false; // by what is below the provider, before the provider's own effects
    const {result} = renderHook(() => {
      const account = useAccount();
      useEffect(() => { asked = isSigningIn(); }, []);
      return account;
    }, {wrapper: makeWrapper()});
    expect(asked).toBe(true);
    await mint();
    await waitFor(() => expect(result.current.status).not.toBe('syncing'));
    await waitFor(() => expect(isSigningIn()).toBe(false));
    expect(identity()).toBe(sub);
  });

  it('waits ten seconds for a sign-in that doesn’t answer, and still takes it afterwards', async () => {
    const first = both();
    await signInAs(first.result, 'tok-work');
    first.unmount();
    setIdentityToken(null);
    const mint = hold(holdIdentity, 'tok-work');
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    try {
      const {result} = both();
      await act(async () => vi.advanceTimersByTimeAsync(9_900));
      expect(isSigningIn()).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(isSigningIn()).toBe(false);
      expect(result.current.account.accounts).toHaveLength(1); // nobody is signed out
      expect(result.current.account.activeAccountId).toBe(result.current.account.accounts[0].id);
      vi.useRealTimers();
      await mint();
      await waitFor(() => expect(identity()).toBe(PERSONAS['tok-work'].sub));
      expect(result.current.account.activeAccountId).toBe(result.current.account.accounts[0].id);
    } finally { vi.useRealTimers(); }
  });

  it('nobody waits for a sign-in any more once the account is signed out', async () => {
    const first = both();
    await signInAs(first.result, 'tok-work');
    first.unmount();
    setIdentityToken(null);
    revokeIdentityMint.add('tok-work');
    const {result} = both();
    await waitFor(() => expect(isSigningIn()).toBe(false));
    expect(isSignInMissing()).toBe(true);
    act(() => result.current.account.signOut());
    await waitFor(() => expect(result.current.account.accounts).toHaveLength(0));
    expect(isSignInMissing()).toBe(false);
  });

  it('expects nobody where there is no account', async () => {
    both();
    await act(async () => undefined);
    expect(isSigningIn()).toBe(false);
  });

  it.each([['settings', holdSettings], ['identity', holdIdentity]] as const)(
    'leaves the account you went back to alone when the other one’s %s arrive late',
    async (_what, answers) => {
      const {result} = both();
      const work = await signInAs(result, 'tok-work');
      const personal = await signInAs(result, 'tok-personal');
      const answer = hold(answers, 'tok-work');
      act(() => result.current.account.setActiveAccount(work));
      await waitFor(() => expect(result.current.account.activeAccountId).toBe(work));
      act(() => result.current.account.setActiveAccount(personal));
      await waitFor(() => uses(result, 'tok-personal', 'Personal'));
      await answer();
      uses(result, 'tok-personal', 'Personal');

      // The next change uploads this account's own list, under its own key.
      const before = putsFor('tok-work').length;
      act(() => void result.current.library.addLibrary({name: 'Added', icon: '🆕', serverUrl: 'https://added.example'}));
      await waitFor(() => expect(JSON.stringify(putsFor('tok-personal'))).toContain('Added'), {timeout: 4_000});
      expect(JSON.stringify(putsFor('tok-personal'))).not.toContain('"Work"');
      expect(putsFor('tok-work')).toHaveLength(before);
    },
  );

  it('keeps a new sign-in when the account before it answers during it', async () => {
    const {result} = both();
    await signInAs(result, 'tok-work');
    const settings = hold(holdSettings, 'tok-work');
    act(() => result.current.account.syncNow());
    const mint = await signInHalfway(result, 'tok-personal');
    await settings();
    await mint();
    await waitFor(() => uses(result, 'tok-personal', 'Personal'));
  });

  it('follows the last choice while a sign-in finishes, and keeps the new account', async () => {
    const {result} = both();
    const work = await signInAs(result, 'tok-work');
    const mint = await signInHalfway(result, 'tok-personal');
    act(() => result.current.account.setActiveAccount(work));
    await waitFor(() => uses(result, 'tok-work', 'Work'));
    await mint();
    uses(result, 'tok-work', 'Work');
    expect(result.current.account.accounts.map((a) => a.email)).toEqual(['work@corp.example', 'me@home.example']);
  });

  it('uses the account chosen last when its key is read more slowly', async () => {
    const keys = new Map<string, string>();
    const slow = new Map<string, Promise<void>>();
    const secretStore: AccountSecretStore = {
      get: async (id) => { await slow.get(id); return keys.get(id) ?? null; },
      set: async (id, tok) => { keys.set(id, tok); },
      delete: async (id) => { keys.delete(id); },
    };
    const first = both({account: {secretStore}}).result;
    const work = await signInAs(first, 'tok-work');
    const personal = await signInAs(first, 'tok-personal');
    cleanup();
    const {result} = both({account: {secretStore}});
    await waitFor(() => uses(result, 'tok-personal', 'Personal'));
    const read = hold(slow, work);
    act(() => result.current.account.setActiveAccount(work));
    act(() => result.current.account.setActiveAccount(personal));
    await read();
    await waitFor(() => uses(result, 'tok-personal', 'Personal'));
  });

  describe('signing out while another account’s key is being stored', () => {
    /** Work is in use, Personal is signing in, and the key store waits for `store()`. */
    const halfStored = async () => {
      const keys = new Map<string, string>();
      const wait = {until: null as Promise<void> | null, full: false};
      const secretStore: AccountSecretStore = {
        get: async (id) => keys.get(id) ?? null,
        set: async (id, tok) => {
          await wait.until;
          if (wait.full) throw new Error('locked');
          keys.set(id, tok);
        },
        delete: async (id) => { keys.delete(id); },
      };
      const {result} = both({account: {secretStore}});
      const work = await signInAs(result, 'tok-work');
      let release = (): void => undefined;
      wait.until = new Promise((resolve) => { release = resolve; });
      const store = (): Promise<void> => act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      return {result, work, wait, store};
    };

    it('keeps the new account’s identity and its renewal', async () => {
      const {result, work, store} = await halfStored();
      const timers = vi.spyOn(globalThis, 'setTimeout');
      const stopped = vi.spyOn(globalThis, 'clearTimeout');
      act(() => result.current.account.submitCode('tok-personal'));
      await waitFor(() => expect(identity()).toBe(PERSONAS['tok-personal'].sub));
      act(() => result.current.account.signOut(work));
      await waitFor(() => expect(result.current.account.accounts).toHaveLength(0));
      await store();
      uses(result, 'tok-personal', 'Personal');
      const renewal = timers.mock.calls.map(([, delay]) => Number(delay) > 3_000_000).lastIndexOf(true);
      expect(renewal).toBeGreaterThanOrEqual(0);
      expect(stopped.mock.calls.flat()).not.toContain(timers.mock.results[renewal].value);
      timers.mockRestore();
      stopped.mockRestore();
    });

    it('stops using the old account’s identity before the new one’s is here', async () => {
      const {result, work, store} = await halfStored();
      const mint = await signInHalfway(result, 'tok-personal');
      expect(identity()).toBe(PERSONAS['tok-work'].sub);
      act(() => result.current.account.signOut(work));
      expect(identity()).toBeUndefined();
      await mint();
      await store();
      uses(result, 'tok-personal', 'Personal');
    });

    it('uses neither when the key can’t be stored', async () => {
      const {result, work, wait, store} = await halfStored();
      act(() => result.current.account.submitCode('tok-personal'));
      await waitFor(() => expect(identity()).toBe(PERSONAS['tok-personal'].sub));
      act(() => result.current.account.signOut(work));
      await waitFor(() => expect(result.current.account.accounts).toHaveLength(0));
      wait.full = true;
      await store();
      expect(result.current.account.token).toBeNull();
      expect(result.current.account.activeAccountId).toBeNull();
      expect(identity()).toBeUndefined();
    });
  });

  describe('using an account while its key is being deleted', () => {
    /** The store deletes the key only when `finish()` is called. */
    const slowToForget = async () => {
      const keys = new Map<string, string>();
      let release = (): void => undefined;
      const until = new Promise<void>((resolve) => { release = resolve; });
      const secretStore: AccountSecretStore = {
        get: async (id) => { await wait.reading; return keys.get(id) ?? null; },
        set: async (id, tok) => { keys.set(id, tok); },
        delete: async (id) => { await until; keys.delete(id); },
      };
      const wait = {reading: null as Promise<void> | null, store: secretStore};
      const {result} = both({account: {secretStore}});
      const work = await signInAs(result, 'tok-work');
      const finish = (): Promise<void> => act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      return {result, work, keys, wait, finish};
    };
    const nobody = (result: Both): void => {
      expect(identity()).toBeUndefined();
      expect(result.current.account).toMatchObject({activeAccountId: null, token: null, status: 'disconnected', accounts: []});
    };

    it('leaves nothing of it in use after switching to it', async () => {
      const {result, work, finish} = await slowToForget();
      await signInAs(result, 'tok-personal');
      act(() => result.current.account.removeAccount(work));
      act(() => result.current.account.setActiveAccount(work));
      await waitFor(() => uses(result, 'tok-work', 'Work'));
      await finish();
      await waitFor(() => uses(result, 'tok-personal', 'Personal'));
      expect(result.current.account.accounts.map((a) => a.email)).toEqual(['me@home.example']);
    });

    it.each([['in use', false], ['not in use', true]])('keeps a new sign-in to it, which waits for that (%s)', async (_words, other) => {
      serverBlobs.set('tok-work-new', libraryOf('Work'));
      const {result, work, keys, finish} = await slowToForget();
      if (other) await signInAs(result, 'tok-personal');
      act(() => result.current.account.removeAccount(work));
      act(() => result.current.account.submitCode('tok-work-new'));
      await waitFor(() => expect(identity()).toBe('work'));
      expect([...keys.values()]).not.toContain('tok-work-new'); // or it would be deleted too
      await finish();
      await waitFor(() => uses(result, 'tok-work-new', 'Work'));
      expect(result.current.account.accounts.map((a) => a.email)).toEqual([...(other ? ['me@home.example'] : []), 'work@corp.example']);
      expect([...keys.values()].sort()).toEqual([...(other ? ['tok-personal'] : []), 'tok-work-new']);
      expect(keys.get(result.current.account.activeAccountId!)).toBe('tok-work-new');
    });

    it('keeps a new able sign-in to it as well', async () => {
      const {result, finish, keys} = await slowToForget();
      const able = (marker: string): string => fakeJws('tok-personal', {marker});
      act(() => result.current.account.submitCode(able('one')));
      await waitFor(() => expect(result.current.account.accounts).toHaveLength(2));
      const id = result.current.account.activeAccountId!;
      act(() => result.current.account.removeAccount(id));
      act(() => result.current.account.submitCode(able('two')));
      await finish();
      await waitFor(() => expect(result.current.account).toMatchObject({activeAccountId: id, status: 'connected'}));
      expect(result.current.account.accounts).toHaveLength(2);
      expect(keys.get(id)).toBe(able('two'));
      expect(identity()).toBe('personal');
    });

    it('uses the next account without it, though “Sync now” came while that one’s key was read', async () => {
      const {result, work, keys, wait, finish} = await slowToForget();
      const personal = await signInAs(result, 'tok-personal');
      cleanup();
      const again = both({account: {secretStore: wait.store}}).result; // no key is in memory
      await waitFor(() => uses(again, 'tok-personal', 'Personal'));
      let read = (): void => undefined;
      wait.reading = new Promise<void>((resolve) => { read = resolve; });
      await finish();
      act(() => again.current.account.removeAccount(personal));
      await waitFor(() => expect(keys.has(personal)).toBe(false));
      act(() => again.current.account.syncNow());
      await waitFor(() => expect(identity()).toBe('personal'));
      failIdentityMint.add('tok-work');
      read();
      await waitFor(() => expect(again.current.account).toMatchObject({activeAccountId: work, token: 'tok-work'}));
      expect(identity()).toBeUndefined();
    });

    it('leaves nothing of it in use after “Sync now”', async () => {
      const {result, work, finish} = await slowToForget();
      act(() => result.current.account.removeAccount(work));
      act(() => result.current.account.syncNow());
      await waitFor(() => expect(identity()).toBe('work'));
      await finish();
      nobody(result);
    });

    it('doesn’t disturb another account that signed in meanwhile', async () => {
      const {result, work, finish} = await slowToForget();
      act(() => result.current.account.removeAccount(work));
      await signInAs(result, 'tok-personal');
      await finish();
      uses(result, 'tok-personal', 'Personal');
    });

    it('nor one that is still arriving, but stops using the old identity', async () => {
      const {result, work, finish} = await slowToForget();
      act(() => result.current.account.removeAccount(work));
      act(() => result.current.account.syncNow());
      await waitFor(() => expect(identity()).toBe('work'));
      const mint = await signInHalfway(result, 'tok-personal');
      await finish();
      expect(identity()).toBeUndefined();
      await mint();
      await waitFor(() => uses(result, 'tok-personal', 'Personal'));
    });
  });

  it('deletes the key of a removed account at the next start when that failed', async () => {
    const keys = new Map<string, string>();
    let locked = false;
    const open = <T,>(value: T): T => { if (locked) throw new Error('locked'); return value; };
    const secretStore: AccountSecretStore = {
      get: async (id) => open(keys.get(id) ?? null),
      set: async (id, tok) => { open(null); keys.set(id, tok); },
      delete: async (id) => { open(null); keys.delete(id); },
    };
    const NOTE = 'openbook.accounts.undeleted';
    const start = () => { cleanup(); return both({account: {secretStore}}).result; };
    let result = start();
    const work = await signInAs(result, 'tok-work');
    locked = true;
    act(() => result.current.account.removeAccount(work));
    await waitFor(() => expect(result.current.account.accounts).toEqual([]));
    result = start(); // still locked
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(keys.size).toBe(1);
    expect(JSON.parse(localStorage.getItem(NOTE)!)).toEqual({[work]: false});
    locked = false;
    result = start();
    await waitFor(() => expect(keys.size).toBe(0));
    await waitFor(() => expect(localStorage.getItem(NOTE)).toBeNull());
    expect(result.current.account).toMatchObject({accounts: [], status: 'disconnected'});
  });

  describe('while the key of a removed account is still stored', () => {
    const NOTE = 'openbook.accounts.undeleted';
    /** The account was removed, the app has quit, and its key is still there. */
    const leftBehind = async (able = false) => {
      const keys = new Map<string, string>();
      const on = {get: async (): Promise<void> => undefined, delete: async (): Promise<void> => undefined};
      const reads: string[] = [];
      const secretStore: AccountSecretStore = {
        get: async (id) => { reads.push(id); await on.get(); return keys.get(id) ?? null; },
        set: async (id, tok) => { keys.set(id, tok); },
        delete: async (id) => { await on.delete(); keys.delete(id); },
      };
      keys.set('gone', 'tok-old');
      localStorage.setItem(NOTE, JSON.stringify({gone: able}));
      return {keys, on, reads, open: () => both({account: {secretStore}}).result};
    };

    it('deletes it without reading it, unless a session has to be ended with it', async () => {
      const {keys, reads, open} = await leftBehind();
      open();
      await waitFor(() => expect(keys.size).toBe(0));
      expect(reads).toEqual([]);
    });

    it('leaves a new key alone that another window has stored meanwhile', async () => {
      const {keys, on, open} = await leftBehind(true);
      let read = (): void => undefined;
      on.get = () => new Promise((done) => { read = done; });
      open();
      // What signing in does in the other window.
      localStorage.removeItem(NOTE);
      keys.set('gone', 'tok-new');
      await act(async () => {
        read();
        await new Promise((done) => setTimeout(done, 50));
      });
      expect(keys.get('gone')).toBe('tok-new');
      expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'DELETE')).toEqual([]); // nor is its session ended
    });

    it('keeps it noted when it can’t be deleted, but not once a new sign-in has replaced it', async () => {
      const {on, open} = await leftBehind();
      on.delete = async () => { throw new Error('locked'); };
      open();
      await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
      expect(JSON.parse(localStorage.getItem(NOTE)!)).toEqual({gone: false});
      cleanup();
      let fail = (): void => undefined;
      on.delete = () => new Promise((_done, reject) => { fail = () => reject(new Error('locked')); });
      open();
      await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
      localStorage.removeItem(NOTE); // signed in again in another window
      await act(async () => { fail(); });
      expect(localStorage.getItem(NOTE)).toBeNull();
    });
  });

  it('leaves an account that another window signed in to again, and lists it there', async () => {
    const keys = new Map<string, string>();
    let read = (): void => undefined;
    let slow = false;
    const secretStore: AccountSecretStore = {
      get: async (id) => {
        if (slow) await new Promise<void>((done) => { read = done; });
        return keys.get(id) ?? null;
      },
      set: async (id, tok) => { keys.set(id, tok); },
      delete: async (id) => { keys.delete(id); },
    };
    const start = () => both({account: {secretStore}}).result;
    let result = start();
    act(() => result.current.account.submitCode(fakeJws('tok-personal', {marker: 'one'})));
    await waitFor(() => expect(result.current.account.status).toBe('connected'));
    const able = result.current.account.activeAccountId!;
    await signInAs(result, 'tok-work');
    cleanup();
    result = start(); // the key of the able account isn't in memory
    await waitFor(() => uses(result, 'tok-work', 'Work'));
    slow = true;
    act(() => result.current.account.removeAccount(able));
    // What signing in does in the other window.
    localStorage.removeItem('openbook.accounts.undeleted');
    keys.set(able, 'tok-new');
    await act(async () => {
      read();
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(result.current.account.accounts.map((a) => a.email)).toEqual(['work@corp.example']);
    expect(keys.get(able)).toBe('tok-new');
    expect(readIndex().map((row) => row.id)).toContain(able);
  });

  it('goes back to the account before when a new key can’t be stored', async () => {
    const keys = new Map<string, string>();
    let full = false;
    const secretStore: AccountSecretStore = {
      get: async (id) => keys.get(id) ?? null,
      set: async (id, tok) => { if (full) throw new Error('locked'); keys.set(id, tok); },
      delete: async (id) => { keys.delete(id); },
    };
    const {result} = both({account: {secretStore}});
    await signInAs(result, 'tok-work');
    full = true;
    act(() => result.current.account.submitCode('tok-personal'));
    await waitFor(() => expect(result.current.account.error).toBeTruthy());
    uses(result, 'tok-work', 'Work');
    expect(result.current.account.accounts).toHaveLength(1);
  });
});

describe('AccountProvider — signing out by name', () => {
  const emails = (result: Hook): Array<string | null> => result.current.accounts.map((a) => a.email);

  it('signs out the account the question named, not one that came into use meanwhile', async () => {
    const Accounts = makeWrapper();
    const {result} = renderHook(() => ({account: useAccount(), leave: useSignOut()}), {
      wrapper: ({children}: {children: React.ReactNode}) => <I18nProvider><Accounts><ConfirmProvider>{children}</ConfirmProvider></Accounts></I18nProvider>,
    });
    const signInAs = async (tok: string): Promise<void> => {
      act(() => result.current.account.submitCode(tok));
      await waitFor(() => expect(result.current.account.token).toBe(tok));
      await waitFor(() => expect(result.current.account.status).toBe('connected'));
    };
    await signInAs('tok-work');
    act(() => void result.current.leave!.run());
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('work@corp.example');
    await signInAs('tok-personal');
    fireEvent.click(screen.getByRole('button', {name: 'Sign out'}));
    await waitFor(() => expect(result.current.account.accounts).toHaveLength(1));
    expect(result.current.account.accounts[0].email).toBe('me@home.example');
    expect(result.current.account.token).toBe('tok-personal');
    expect(result.current.account.status).toBe('connected');
  });

  it('goes on with the next account that has a key, and keeps the others listed', async () => {
    PERSONAS['tok-third'] = {iss: 'https://account.book.pub', sub: 'third', name: 'Third', email: 'third@else.example'};
    try {
      const {result} = renderAccount();
      await addAccount(result, 'tok-work');
      const work = result.current.activeAccountId!;
      await addAccount(result, 'tok-third');
      await addAccount(result, 'tok-personal');
      const personal = result.current.activeAccountId!;
      cleanup();
      localStorage.removeItem(tokenKey(work));
      const {result: again} = renderAccount();
      await waitFor(() => expect(again.current.status).toBe('connected'));
      act(() => again.current.signOut(personal));
      await waitFor(() => expect(again.current.token).toBe('tok-third'));
      expect(again.current.accounts.map((a) => [a.email, a.needsSignIn])).toEqual(
        expect.arrayContaining([['work@corp.example', true], ['third@else.example', false]]),
      );
    } finally {
      delete PERSONAS['tok-third'];
    }
  });

  describe('in two windows', () => {
    /** Two windows with both accounts; `tok-personal` is in use in both. */
    async function twoWindows(): Promise<{one: Hook; two: Hook; work: string; personal: string}> {
      const one = renderAccount().result;
      await addAccount(one, 'tok-work');
      const work = one.current.activeAccountId!;
      await addAccount(one, 'tok-personal');
      const two = renderAccount().result;
      await waitFor(() => expect(two.current.status).toBe('connected'));
      return {one, two, work, personal: one.current.activeAccountId!};
    }

    it('an account removed in one does not come back from the other', async () => {
      const {one, two, work} = await twoWindows();
      act(() => one.current.removeAccount(work));
      await waitFor(() => expect(readIndex()).toHaveLength(1));
      act(() => two.current.syncNow());
      await waitFor(() => expect(emails(two)).toEqual(['me@home.example']));
      expect(readIndex().map((row) => row.email)).toEqual(['me@home.example']);
    });

    it('an account added in one stays when the other changes the list', async () => {
      const {one, two, work} = await twoWindows();
      PERSONAS['tok-third'] = {iss: 'https://account.book.pub', sub: 'third', name: 'Third', email: 'third@else.example'};
      try {
        await addAccount(one, 'tok-third');
        act(() => two.current.removeAccount(work));
        await waitFor(() => expect(readIndex().map((row) => row.email)).toEqual(['me@home.example', 'third@else.example']));
      } finally {
        delete PERSONAS['tok-third'];
      }
    });

    it('one that is in use elsewhere goes on there, but is gone after a restart', async () => {
      const {one, two, personal} = await twoWindows();
      act(() => one.current.signOut(personal));
      await waitFor(() => expect(one.current.token).toBe('tok-work'));
      act(() => two.current.syncNow());
      await waitFor(() => expect(two.current.status).toBe('connected'));
      expect(two.current.activeAccountId).toBe(personal);
      expect(emails(two)).toContain('me@home.example');
      expect(readIndex().map((row) => row.email)).toEqual(['work@corp.example']);

      localStorage.setItem('openbook.accounts.active', personal);
      cleanup();
      const {result} = renderAccount();
      await waitFor(() => expect(result.current.token).toBe('tok-work'));
      expect(emails(result)).toEqual(['work@corp.example']);
    });
  });
});

describe('AccountProvider — the person behind an account', () => {
  it('shows the name an earlier version stored, and never a server’s', () => {
    const row = {email: null, subject: 'https://account.book.pub#x', accountUrl: 'https://account.book.pub', connectedAt: 1, lastServerUpdatedAt: null, needsSignIn: true};
    localStorage.setItem('openbook.accounts', JSON.stringify([
      {...row, id: 'a', name: 'Ada Lovelace'}, {...row, id: 'b', name: 'account.book.pub'},
      {...row, id: 'c', name: 'Account'}, {...row, id: 'd', name: 'ada@example.com', email: 'ada@example.com'},
      {...row, id: 'e', name: 'Ada', personName: null},
    ]));
    const {result} = renderAccount();
    expect(result.current.accounts.map((a) => a.personName)).toEqual(['Ada Lovelace', null, null, null, null]);
  });

  it('keeps the name beside the address, also after a restart, and drops one that only repeats it', async () => {
    const first = renderAccount();
    await addAccount(first.result, 'tok-work');
    expect(first.result.current.accounts[0]).toMatchObject({personName: PERSONAS['tok-work'].name, email: PERSONAS['tok-work'].email});
    first.unmount();
    expect(readIndex()[0]).toMatchObject({personName: PERSONAS['tok-work'].name});

    const {name} = PERSONAS['tok-work'];
    PERSONAS['tok-work'].name = PERSONAS['tok-work'].email;
    try {
      const again = renderAccount();
      await waitFor(() => expect(again.result.current.accounts[0].personName).toBeNull());
    } finally {
      PERSONAS['tok-work'].name = name;
    }
  });
});

describe('AccountProvider — signing in again', () => {
  it('never lists the account twice when the service can\'t say who it is', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const id = result.current.activeAccountId;
    refuseSettings.add('tok-work');
    act(() => result.current.syncNow());
    await waitFor(() => expect(result.current.accounts[0].needsSignIn).toBe(true));

    failIdentityMint.add('tok-work-new');
    act(() => result.current.submitCode('tok-work-new'));
    await waitFor(() => expect(result.current.error).toBe('Can’t reach your OpenBook account. Check your connection.'));
    expect(result.current.status).toBe('error');
    expect(result.current.accounts.map((a) => [a.id, a.needsSignIn])).toEqual([[id, true]]);
    expect(readIndex()).toHaveLength(1);

    failIdentityMint.clear();
    await addAccount(result, 'tok-work-new');
    expect(result.current.accounts.map((a) => [a.id, a.needsSignIn])).toEqual([[id, false]]);
  });

  it('leaves the account in use alone when the service can\'t say who a second one is', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const jws = getIdentityCredential().jws;
    failIdentityMint.add('tok-personal');
    act(() => result.current.submitCode('tok-personal'));
    await waitFor(() => expect(result.current.error).toBe('Can’t reach your OpenBook account. Check your connection.'));
    expect(result.current.status).toBe('connected');
    expect(result.current.token).toBe('tok-work');
    expect(result.current.accounts).toHaveLength(1);
    expect(getIdentityCredential().jws).toBe(jws);
  });

  it('says that a refused able account can\'t be reached after a restart, and keeps trying', async () => {
    const id = 'bridge';
    localStorage.setItem('openbook.accounts', JSON.stringify([{
      id, name: 'Work User', email: 'work@corp.example', subject: subjectOf('tok-work'), accountUrl: PERSONAS['tok-work'].iss,
      connectedAt: 1, lastServerUpdatedAt: null, identityOnly: true, needsSignIn: true,
    }]));
    localStorage.setItem('openbook.accounts.active', id);
    localStorage.setItem(tokenKey(id), fakeJws('tok-work'));
    failAbleRefresh = true;
    const {result} = renderAccount();
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe('This account can’t be reached right now. OpenBook will keep trying.');
    expect(result.current.accounts[0].needsSignIn).toBe(true);
    expect(getIdentityCredential().jws).toBeUndefined();
  });

  describe('libraries added while the account was refused', () => {
    const SHARED = {id: 'shared', icon: '📚', name: 'Shared', serverUrl: 'https://shared.example'};
    const names = (list: Array<{name: string}>): string[] => list.map((lib) => lib.name);
    const both = () => renderHook(() => ({account: useAccount(), library: useLibrary()}), {wrapper: makeWrapper()});
    type Both = ReturnType<typeof both>['result'];
    const signInAs = async (result: Both, tok: string): Promise<void> => {
      act(() => result.current.account.submitCode(tok));
      await waitFor(() => expect(result.current.account.token).toBe(tok));
      await waitFor(() => expect(result.current.account.status).toBe('connected'));
    };
    const add = (result: Both, name: string): void =>
      act(() => void result.current.library.addLibrary({name, icon: '🆕', serverUrl: `https://${name.toLowerCase()}.example`}));
    const refuse = async (result: Both): Promise<void> => {
      refuseSettings.add('tok-work');
      act(() => result.current.account.syncNow());
      await waitFor(() => expect(result.current.account.accounts.some((a) => a.needsSignIn)).toBe(true));
    };
    beforeEach(() => {
      for (const tok of ['tok-work', 'tok-work-new']) {
        serverBlobs.set(tok, {settings: {libraries: [SHARED]}, updatedAt: new Date().toISOString()});
      }
    });

    it('are still here after signing in again, also after a restart, and reach the account', async () => {
      const {result} = both();
      await signInAs(result, 'tok-work');
      await refuse(result);
      add(result, 'Added');
      cleanup();
      const {result: again} = both();
      await waitFor(() => expect(again.current.account.status).toBe('error'));
      await signInAs(again, 'tok-work-new');
      expect(names(again.current.library.libraries)).toEqual(['My Library', 'Shared', 'Added']);
      expect(names(putsFor('tok-work-new').slice(-1)[0].settings.libraries as Array<{name: string}>)).toContain('Added');
      expect(localStorage.getItem('openbook.accounts')).not.toContain('unsentLibraries');
    });

    it('include the one whose save was the first to be refused', async () => {
      const {result} = both();
      await signInAs(result, 'tok-work');
      refuseSettings.add('tok-work');
      add(result, 'Added');
      await waitFor(() => expect(result.current.account.accounts[0].needsSignIn).toBe(true), {timeout: 4_000});
      await signInAs(result, 'tok-work-new');
      expect(names(result.current.library.libraries)).toContain('Added');
    });

    it('follow their own account when another one is used in between', async () => {
      serverBlobs.set('tok-personal', {settings: {libraries: [{...SHARED, id: 'home', name: 'Home', serverUrl: 'https://home.example'}]}, updatedAt: new Date().toISOString()});
      const {result} = both();
      await signInAs(result, 'tok-personal');
      const other = result.current.account.activeAccountId!;
      await signInAs(result, 'tok-work');
      const work = result.current.account.activeAccountId!;
      await refuse(result);
      add(result, 'Added');
      act(() => result.current.account.setActiveAccount(other));
      await waitFor(() => expect(result.current.account.token).toBe('tok-personal'));
      await waitFor(() => expect(result.current.account.status).toBe('connected'));
      expect(names(result.current.library.libraries)).toEqual(['My Library', 'Home']);
      act(() => result.current.account.setActiveAccount(work));
      await waitFor(() => expect(result.current.account.status).toBe('error'));
      await signInAs(result, 'tok-work-new');
      expect(names(result.current.library.libraries)).toEqual(['My Library', 'Shared', 'Added']);
      expect(putsFor('tok-personal').every((put) => !JSON.stringify(put).includes('Added'))).toBe(true);
    });

    it('stay with an account that never named itself, not with whoever signs in next', async () => {
      failIdentityMint.add('tok-work'); // so the entry has no name
      const {result} = both();
      await signInAs(result, 'tok-work');
      const unnamed = result.current.account.activeAccountId!;
      await refuse(result);
      add(result, 'Added');
      await signInAs(result, 'tok-personal');
      expect(result.current.account.accounts.map((a) => [a.id === unnamed, a.needsSignIn, a.email]))
        .toEqual([[true, true, null], [false, false, 'me@home.example']]);
      expect(JSON.stringify(putsFor('tok-personal'))).not.toContain('Added');
      const row = (JSON.parse(localStorage.getItem('openbook.accounts') ?? '[]') as Array<{id: string; unsentLibraries?: Array<{name: string}>}>)
        .find((candidate) => candidate.id === unnamed);
      expect(names(row?.unsentLibraries ?? [])).toEqual(['Added']);
    });

    it('survive a switch to an account whose key is missing', async () => {
      const {result} = both();
      await signInAs(result, 'tok-personal');
      const other = result.current.account.activeAccountId!;
      await signInAs(result, 'tok-work');
      cleanup();
      localStorage.removeItem(tokenKey(other));
      const {result: again} = both();
      await waitFor(() => expect(again.current.account.status).toBe('connected'));
      await refuse(again);
      add(again, 'Added');
      act(() => again.current.account.setActiveAccount(other));
      await waitFor(() => expect(again.current.account.activeAccountId).toBe(other));
      await signInAs(again, 'tok-work-new');
      expect(names(again.current.library.libraries)).toEqual(['My Library', 'Shared', 'Added']);
    });

    it('do not bring back a library that was removed on another device', async () => {
      const {result} = both();
      await signInAs(result, 'tok-work');
      await refuse(result);
      serverBlobs.set('tok-work-new', {settings: {libraries: [{...SHARED, id: 'n', name: 'Newer', serverUrl: 'https://newer.example'}]}, updatedAt: new Date().toISOString()});
      await signInAs(result, 'tok-work-new');
      expect(names(result.current.library.libraries)).toEqual(['My Library', 'Newer']);
    });
  });

  describe('a library that is connected while signed in', () => {
    const SHARED = {id: 'shared', icon: '📚', name: 'Shared', serverUrl: 'https://shared.example'};
    const RECIPES = {name: 'Recipes', icon: '🍲', serverUrl: 'https://recipes.example'};
    type Listed = {id: string; name: string; icon: string; serverUrl: string | null};
    /** Everything starts anew when another library is opened, as in the app. */
    const AppWrapper = ({children}: {children: React.ReactNode}) => {
      const open = useSyncExternalStore(onServerOverrideChange, getServerUrlOverride);
      const [Inner] = React.useState(() => makeWrapper());
      return <Inner key={open ?? 'local'}>{children}</Inner>;
    };
    const app = () => renderHook(() => ({account: useAccount(), library: useLibrary()}), {wrapper: AppWrapper}).result;
    type App = ReturnType<typeof app>;
    const settled = async (result: App): Promise<void> => {
      await waitFor(() => expect(result.current.account.token).toBe('tok-work'));
      await waitFor(() => expect(result.current.account.status).toBe('connected'));
    };
    const signIn = async (result: App): Promise<void> => {
      act(() => result.current.account.submitCode('tok-work'));
      await settled(result);
    };
    const connect = (result: App, library: typeof RECIPES): void => act(() => {
      result.current.library.addLibrary(library);
      setServerUrlOverride(library.serverUrl);
    });
    const open = (result: App, name: string): void =>
      act(() => result.current.library.selectLibrary(result.current.library.libraries.find((lib) => lib.name === name)!.id));
    const onServer = (): Listed[] => serverBlobs.get('tok-work')!.settings.libraries as Listed[];
    const elsewhere = (libraries: Listed[]): void =>
      void serverBlobs.set('tok-work', {settings: {libraries, librariesHeard: true}, updatedAt: new Date().toISOString()});
    const names = (list: Array<{name: string}>): string[] => list.map((lib) => lib.name);
    beforeEach(() => {
      keepSettings = true;
      elsewhere([{id: 'local', icon: '🏡', name: 'My Library', serverUrl: null}, SHARED]);
    });
    afterEach(() => setServerUrlOverride(null));

    it('keeps its name and icon, reaches the account, and is still there back home', async () => {
      const result = app();
      await signIn(result);
      connect(result, RECIPES);
      await settled(result);
      expect(result.current.library.library).toMatchObject(RECIPES);
      expect(onServer().find((lib) => lib.serverUrl === RECIPES.serverUrl)).toMatchObject(RECIPES);
      open(result, 'My Library');
      await settled(result);
      expect(names(result.current.library.libraries)).toEqual(['My Library', 'Shared', 'Recipes']);
    });

    it('reaches an account that has no list yet, without what was here before', async () => {
      serverBlobs.delete('tok-work');
      localStorage.setItem('openbook.libraries', JSON.stringify([{...SHARED, id: 'before', name: 'Before'}]));
      const result = app();
      act(() => result.current.account.submitCode('tok-personal'));
      await waitFor(() => expect(result.current.account.status).toBe('connected'));
      await signIn(result);
      connect(result, RECIPES);
      await settled(result);
      expect(names(onServer())).toEqual(['My Library', 'Recipes']);
    });

    it('is sent at the next start when the account could not be reached', async () => {
      const result = app();
      await signIn(result);
      failSettingsGet.add('tok-work');
      connect(result, RECIPES);
      await waitFor(() => expect(result.current.account.status).toBe('error'));
      expect(result.current.library.library).toMatchObject(RECIPES);
      failSettingsGet.clear();
      cleanup();
      const again = app();
      await settled(again);
      expect(names(onServer())).toEqual(['My Library', 'Shared', 'Recipes']);
    });

    it('stays off the list once another device removed it', async () => {
      const result = app();
      await signIn(result);
      connect(result, RECIPES);
      await settled(result);
      open(result, 'My Library');
      await settled(result);
      elsewhere(onServer().filter((lib) => lib.name !== 'Recipes'));
      settingsPuts = [];
      cleanup();
      const again = app();
      await settled(again);
      expect(names(again.current.library.libraries)).toEqual(['My Library', 'Shared']);
      expect(settingsPuts).toEqual([]);
    });

    it('does not bring back what was removed here just before', async () => {
      const result = app();
      await signIn(result);
      act(() => result.current.library.removeLibrary('shared'));
      connect(result, RECIPES);
      await settled(result);
      expect(names(result.current.library.libraries)).toEqual(['My Library', 'Recipes']);
      expect(names(onServer())).toEqual(['My Library', 'Recipes']);
    });

    it('takes nothing off the account when the list on this device was lost', async () => {
      const result = app();
      await signIn(result);
      cleanup();
      localStorage.removeItem('openbook.libraries');
      settingsPuts = [];
      failSettingsGet.add('tok-work'); // not even when the account answers only later
      const offline = app();
      await waitFor(() => expect(offline.current.account.status).toBe('error'));
      cleanup();
      failSettingsGet.clear();
      const again = app();
      await settled(again);
      expect(names(again.current.library.libraries)).toEqual(['My Library', 'Shared']);
      expect(settingsPuts).toEqual([]);
    });

    const LOCAL: Listed = {id: 'local', icon: '🏡', name: 'My Library', serverUrl: null};
    const sent = (check: () => void): Promise<void> => waitFor(check, {timeout: 4_000});
    /** Two windows of the same app: they share what is stored, not what they show. */
    const twoWindows = async (): Promise<[App, App]> => {
      const one = app();
      await signIn(one);
      const two = app();
      await settled(two);
      return [one, two];
    };
    /** Leaves in storage what a version with one list for the device would have. */
    const earlierVersion = (): void => {
      localStorage.removeItem('openbook.libraries.device');
      const row = ({id, name, email, subject, accountUrl, connectedAt, lastServerUpdatedAt}: Record<string, unknown>) => ({id, name, email, subject, accountUrl, connectedAt, lastServerUpdatedAt});
      localStorage.setItem('openbook.accounts', JSON.stringify((readIndex() as unknown as Array<Record<string, unknown>>).map(row)));
    };
    const restart = async (): Promise<App> => {
      cleanup();
      const again = app();
      await settled(again);
      return again;
    };

    it('stays when another window connects one, too', async () => {
      const [one, two] = await twoWindows();
      act(() => void one.current.library.addLibrary(RECIPES));
      await sent(() => expect(names(onServer())).toContain('Recipes'));
      connect(two, {name: 'Garden', icon: '🌱', serverUrl: 'https://garden.example'});
      await settled(two);
      const all = ['My Library', 'Shared', 'Recipes', 'Garden'];
      await sent(() => expect(names(onServer())).toEqual(all));
      expect(names((await restart()).current.library.libraries)).toEqual(all);
      expect(names(onServer())).toEqual(all);
    });

    it.each([['at once', false], ['once it is sent', true]])('stays when another window changes an icon and closes %s', async (_when, wait) => {
      const [one, two] = await twoWindows();
      act(() => void one.current.library.addLibrary(RECIPES));
      await sent(() => expect(names(onServer())).toContain('Recipes'));
      act(() => two.current.library.updateLibrary('shared', {icon: '🎈'}));
      if (wait) await sent(() => expect(onServer().find((lib) => lib.id === 'shared')?.icon).toBe('🎈'));
      const again = await restart();
      for (const list of [again.current.library.libraries, onServer()]) {
        expect(names(list)).toEqual(['My Library', 'Shared', 'Recipes']);
        expect(list.find((lib) => lib.id === 'shared')?.icon).toBe('🎈');
      }
    });

    it('stays away once another window removed it', async () => {
      const [one, two] = await twoWindows();
      act(() => one.current.library.removeLibrary('shared'));
      await sent(() => expect(names(onServer())).toEqual(['My Library']));
      act(() => two.current.library.updateLibrary('shared', {icon: '🎈'})); // still shown there
      act(() => void two.current.library.addLibrary(RECIPES));
      await sent(() => expect(names(onServer())).toEqual(['My Library', 'Recipes']));
      expect(names(two.current.library.libraries)).toEqual(['My Library', 'Recipes']);
      expect(names((await restart()).current.library.libraries)).toEqual(['My Library', 'Recipes']);
    });

    it('goes to no other account when two windows use different ones', async () => {
      serverBlobs.set('tok-personal', {settings: {libraries: [LOCAL, {...SHARED, id: 'home', name: 'Home', serverUrl: 'https://home.example'}]}, updatedAt: new Date().toISOString()});
      const [one, two] = await twoWindows();
      act(() => one.current.account.submitCode('tok-personal'));
      await waitFor(() => expect(one.current.account.token).toBe('tok-personal'));
      await waitFor(() => expect(one.current.account.status).toBe('connected'));
      act(() => void two.current.library.addLibrary(RECIPES)); // still in the first account there
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      act(() => two.current.account.syncNow());
      await settled(two);
      act(() => one.current.account.syncNow());
      await waitFor(() => expect(one.current.account.status).toBe('connected'));
      expect(names(onServer())).not.toContain('Home');
      expect(names(serverBlobs.get('tok-personal')!.settings.libraries as Listed[])).not.toContain('Shared');
      expect(names(serverBlobs.get('tok-personal')!.settings.libraries as Listed[])).toContain('Home');
    });

    it('is sent when it is open at the first start that keeps track', async () => {
      const result = app();
      await signIn(result);
      cleanup();
      earlierVersion();
      localStorage.setItem('openbook.libraries', JSON.stringify([LOCAL, SHARED, {...RECIPES, id: 'r'}, {...RECIPES, id: 'q', name: 'Old', serverUrl: 'https://old.example'}]));
      setServerUrlOverride(RECIPES.serverUrl);
      const again = app();
      await settled(again);
      open(again, 'My Library');
      await settled(again);
      // Nobody can tell whether Old was added here or removed elsewhere: it stays, but only here.
      expect(names(again.current.library.libraries)).toEqual(['My Library', 'Shared', 'Recipes', 'Old']);
      expect(names(onServer())).toEqual(['My Library', 'Shared', 'Recipes']);
      act(() => again.current.library.updateLibrary('q', {icon: '🎈'}));
      await sent(() => expect(names(onServer())).toEqual(['My Library', 'Shared', 'Recipes', 'Old']));
    });

    it('is not sent again by the next change when another device removed it while it is open', async () => {
      const result = app();
      await signIn(result);
      connect(result, RECIPES);
      await settled(result);
      elsewhere(onServer().filter((lib) => lib.name !== 'Recipes'));
      const again = await restart();
      expect(again.current.library.library).toMatchObject(RECIPES); // it is still the open one
      act(() => void again.current.library.addLibrary({name: 'New', serverUrl: 'https://new.example'}));
      await sent(() => expect(names(onServer())).toEqual(['My Library', 'Shared', 'New']));
      open(again, 'My Library');
      await settled(again);
      expect(names(again.current.library.libraries)).toEqual(['My Library', 'Shared', 'New']);
      connect(again, RECIPES); // but it can be added again
      await settled(again);
      expect(names(onServer())).toEqual(['My Library', 'Shared', 'New', 'Recipes']);
    });

    it('stays away when it was removed just before another account was chosen', async () => {
      const result = app();
      act(() => result.current.account.submitCode('tok-personal'));
      await waitFor(() => expect(result.current.account.status).toBe('connected'));
      const personal = result.current.account.activeAccountId!;
      await signIn(result);
      const work = result.current.account.activeAccountId!;
      act(() => result.current.library.removeLibrary('shared'));
      act(() => result.current.account.setActiveAccount(personal));
      await waitFor(() => expect(result.current.account.token).toBe('tok-personal'));
      await waitFor(() => expect(result.current.account.status).toBe('connected'));
      act(() => result.current.account.setActiveAccount(work));
      await settled(result);
      expect(names(result.current.library.libraries)).toEqual(['My Library']);
      expect(names(onServer())).toEqual(['My Library']);
    });

    it('keeps a new name given just before another library is opened', async () => {
      const result = app();
      await signIn(result);
      act(() => result.current.library.updateLibrary('shared', {name: 'Renamed'}));
      open(result, 'Renamed');
      await settled(result);
      expect(names(result.current.library.libraries)).toEqual(['My Library', 'Renamed']);
      expect(names(onServer())).toEqual(['My Library', 'Renamed']);
    });

    describe('with another account in each window', () => {
      const HOME = {id: 'home', icon: '🏠', name: 'Home', serverUrl: 'https://home.example'};
      const WORK = ['My Library', 'Shared'];
      const PERSONAL = ['My Library', 'Home'];
      const listOf = (tok: string): Listed[] => serverBlobs.get(tok)!.settings.libraries as Listed[];
      const work = (): string[] => names(listOf('tok-work'));
      const personal = (): string[] => names(listOf('tok-personal'));
      const stored = (): string[] => names((JSON.parse(localStorage.getItem('openbook.libraries')!) as Array<Listed & {onlyHere?: true}>).filter((lib) => !lib.onlyHere));
      const shown = (result: App): string[] => names(result.current.library.libraries);
      const quiet = async (): Promise<void> => {
        await act(() => vi.advanceTimersByTimeAsync(1_300));
        await act(() => vi.advanceTimersByTimeAsync(100)); // for what an answer sets off
      };
      beforeEach(() => void vi.useFakeTimers({shouldAdvanceTime: true}));
      afterEach(() => void vi.useRealTimers());
      const using = async (result: App, tok: string): Promise<void> => {
        await waitFor(() => expect(result.current.account.token).toBe(tok));
        await waitFor(() => expect(result.current.account.status).toBe('connected'));
      };
      const change: Record<string, (result: App) => void> = {
        add: (result) => act(() => void result.current.library.addLibrary(RECIPES)),
        connect: (result) => connect(result, RECIPES),
        remove: (result) => act(() => result.current.library.removeLibrary(result.current.library.libraries[1].id)),
        rename: (result) => act(() => result.current.library.updateLibrary(result.current.library.libraries[1].id, {name: 'Renamed'})),
        move: (result) => act(() => result.current.library.updateLibrary(result.current.library.libraries[1].id, {serverUrl: 'https://moved.example'})),
      };
      /** On the web the providers stay when another library is opened; in the app they start anew. */
      const windowOf = (stays: boolean): App =>
        stays ? renderHook(() => ({account: useAccount(), library: useLibrary()}), {wrapper: makeWrapper()}).result : app();
      /** Work in both windows, then Personal in the first one. */
      const apart = async (stays = false): Promise<[App, App]> => {
        serverBlobs.set('tok-personal', {settings: {libraries: [LOCAL, HOME]}, updatedAt: new Date().toISOString()});
        const one = windowOf(stays);
        await signIn(one);
        const two = windowOf(stays);
        await settled(two);
        act(() => one.current.account.submitCode('tok-personal'));
        await using(one, 'tok-personal');
        expect([shown(one), shown(two), stored()]).toEqual([PERSONAL, WORK, PERSONAL]);
        return [one, two];
      };

      it.each([
        ['add', false, [...WORK, 'Recipes']],
        ['add', true, [...WORK, 'Recipes']],
        ['connect', true, [...WORK, 'Recipes']],
        ['remove', false, ['My Library']],
        ['remove', true, ['My Library']],
        ['rename', false, ['My Library', 'Renamed']],
        ['move', false, WORK],
      ])('%s: reaches the account of its own window (stays: %s)', async (what, stays, after) => {
        const [one, two] = await apart(stays);
        change[what](two);
        expect(shown(two)).toEqual(after);
        await quiet();
        expect([work(), personal()]).toEqual([after, PERSONAL]);
        if (what === 'move') expect(listOf('tok-work')[1].serverUrl).toBe('https://moved.example');
        expect([shown(two), stored()]).toEqual([after, PERSONAL]);
        if (what !== 'connect') expect(shown(one)).toEqual(PERSONAL); // the test's windows open libraries together
        else expect(two.current.library.library).toMatchObject(RECIPES);
        cleanup();
        const again = app();
        await using(again, 'tok-personal');
        await quiet();
        expect([shown(again)[1], work(), personal()]).toEqual(['Home', after, PERSONAL]);
      }, 15_000);

      it('connect: reaches the account of its own window, though the next one starts with the other', async () => {
        const [, two] = await apart();
        change.connect(two);
        await using(two, 'tok-personal');
        await quiet();
        expect([work(), personal()]).toEqual([[...WORK, 'Recipes'], PERSONAL]);
        expect(two.current.library.library.serverUrl).toBe(RECIPES.serverUrl);
        expect(shown(two).slice(0, 2)).toEqual(PERSONAL);
      }, 15_000);

      it('connect: waits for its account when that can’t be reached', async () => {
        const [, two] = await apart();
        failSettingsGet.add('tok-work');
        change.connect(two);
        await using(two, 'tok-personal');
        await quiet();
        expect([work(), personal()]).toEqual([WORK, PERSONAL]);
        failSettingsGet.clear();
        act(() => two.current.account.setActiveAccount(readIndex().find((row) => row.email === 'work@corp.example')!.id));
        await settled(two);
        expect([work(), personal()]).toEqual([[...WORK, 'Recipes'], PERSONAL]);
      }, 15_000);

      it.each(['add', 'remove', 'rename'])('%s: in the window whose list is stored reaches only its account', async (what) => {
        const [one, two] = await apart();
        change[what](one);
        await quiet();
        const after = {add: [...PERSONAL, 'Recipes'], remove: ['My Library'], rename: ['My Library', 'Renamed']}[what];
        expect([work(), personal(), stored(), shown(one), shown(two)]).toEqual([WORK, after, after, after, WORK]);
      }, 15_000);

      it('several changes reach the account beside what another device did', async () => {
        const [, two] = await apart();
        elsewhere([...listOf('tok-work'), {...RECIPES, id: 'garden', name: 'Garden', serverUrl: 'https://garden.example'}]);
        change.add(two);
        change.rename(two);
        await quiet();
        expect([work(), personal()]).toEqual([['My Library', 'Renamed', 'Garden', 'Recipes'], PERSONAL]);
        expect(shown(two)).toEqual(work());
        act(() => two.current.library.removeLibrary(two.current.library.libraries.find((lib) => lib.name === 'Recipes')!.id));
        await quiet();
        expect([work(), personal(), stored()]).toEqual([['My Library', 'Renamed', 'Garden'], PERSONAL, PERSONAL]);
      }, 15_000);

      it('a window that syncs takes the stored list over, and the other keeps what it just did', async () => {
        const [one, two] = await apart();
        change.add(one);
        change.remove(two);
        act(() => two.current.account.syncNow());
        await settled(two);
        await quiet();
        expect([work(), personal()]).toEqual([['My Library'], [...PERSONAL, 'Recipes']]);
        expect([shown(one), shown(two), stored()]).toEqual([[...PERSONAL, 'Recipes'], ['My Library'], ['My Library']]);
      }, 15_000);

      it.each([false, true])('signed out in the first window (stays: %s)', async (stays) => {
        const one = windowOf(stays);
        await signIn(one);
        const two = windowOf(stays);
        await settled(two);
        act(() => one.current.account.signOut());
        await waitFor(() => expect(one.current.account.activeAccountId).toBeNull());
        change.remove(one); // from this device's list
        change.add(two); // to the account
        expect([shown(one), shown(two), stored()]).toEqual([['My Library'], [...WORK, 'Recipes'], ['My Library']]);
        await quiet();
        expect(work()).toEqual([...WORK, 'Recipes']);
        expect([shown(one), shown(two), stored()]).toEqual([['My Library'], [...WORK, 'Recipes'], ['My Library']]);
      }, 15_000);

      it('signed out in the first window: connecting in the second still reaches its account', async () => {
        const one = app();
        await signIn(one);
        const two = app();
        await settled(two);
        act(() => one.current.account.signOut());
        await waitFor(() => expect(one.current.account.activeAccountId).toBeNull());
        change.connect(two);
        await quiet();
        expect(work()).toEqual([...WORK, 'Recipes']);
        expect(two.current.account.activeAccountId).toBeNull();
      }, 15_000);

      it('signed out in the second window, while the first one signs in', async () => {
        const one = app();
        const two = app();
        await signIn(one);
        change.add(two);
        await quiet();
        expect([work(), stored(), shown(one), shown(two)]).toEqual([WORK, WORK, WORK, ['My Library', 'Recipes']]);
      }, 15_000);

      it('signing out in the second window leaves the first one’s account and list in use', async () => {
        const [one, two] = await apart();
        failSettingsGet.add('tok-personal');
        act(() => two.current.account.signOut());
        await waitFor(() => expect(two.current.account.accounts).toHaveLength(1));
        failSettingsGet.clear();
        change.add(one);
        await quiet();
        expect([work(), personal(), stored()]).toEqual([WORK, [...PERSONAL, 'Recipes'], [...PERSONAL, 'Recipes']]);
      }, 15_000);

      it('a change after moving to an account that can’t be reached takes nothing along', async () => {
        serverBlobs.set('tok-personal', {settings: {libraries: [LOCAL, HOME]}, updatedAt: new Date().toISOString()});
        const result = app();
        act(() => result.current.account.submitCode('tok-personal'));
        await using(result, 'tok-personal');
        const id = result.current.account.activeAccountId!;
        await signIn(result);
        failSettingsGet.add('tok-personal');
        act(() => result.current.account.setActiveAccount(id));
        await waitFor(() => expect(result.current.account.status).toBe('error'));
        change.add(result);
        const asked = (): number => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/settings')).length;
        const before = asked();
        for (let i = 0; i < 6; i++) await quiet();
        expect(asked() - before).toBe(1); // it waits for the next change
        failSettingsGet.clear();
        act(() => result.current.library.updateLibrary('local', {icon: '🎈'}));
        await quiet();
        await using(result, 'tok-personal');
        expect([work(), personal()]).toEqual([WORK, [...PERSONAL, 'Recipes']]);
      }, 15_000);

      it('keeps a new name given just before another account is chosen', async () => {
        const [one] = await apart();
        change.rename(one);
        act(() => one.current.account.setActiveAccount(readIndex().find((row) => row.email === 'work@corp.example')!.id));
        await settled(one);
        act(() => one.current.account.setActiveAccount(readIndex().find((row) => row.email !== 'work@corp.example')!.id));
        await using(one, 'tok-personal');
        expect([work(), personal()]).toEqual([WORK, ['My Library', 'Renamed']]);
      }, 15_000);
    });

    it.each([['name', {name: 'Kept'}], ['address', {serverUrl: 'https://kept.example'}]])('is sent once it gets a new %s, though it was listed only because it is open', async (_what, patch) => {
      const result = app();
      await signIn(result);
      act(() => setServerUrlOverride(RECIPES.serverUrl));
      await settled(result);
      expect(names(onServer())).toEqual(['My Library', 'Shared']);
      act(() => result.current.library.updateLibrary(result.current.library.library.id, patch));
      await sent(() => expect(onServer()).toEqual([LOCAL, SHARED, expect.objectContaining(patch)]));
    });

    it('goes to the account in use, not to the next one', async () => {
      const result = app();
      await signIn(result);
      failSettingsGet.add('tok-work');
      connect(result, RECIPES);
      await waitFor(() => expect(result.current.account.status).toBe('error'));
      act(() => result.current.account.submitCode('tok-personal'));
      await waitFor(() => expect(result.current.account.token).toBe('tok-personal'));
      await waitFor(() => expect(result.current.account.status).toBe('connected'));
      cleanup();
      const again = app();
      await waitFor(() => expect(again.current.account.status).toBe('connected'));
      expect(JSON.stringify(putsFor('tok-personal'))).not.toContain('Recipes');
      failSettingsGet.clear();
      const work = again.current.account.accounts.find((a) => a.email === 'work@corp.example')!.id;
      act(() => again.current.account.setActiveAccount(work));
      await settled(again);
      expect(names(onServer())).toEqual(['My Library', 'Shared', 'Recipes']);
    });
  });
});

describe('AccountProvider — waiting for a sign-in', () => {
  const opened = (): {platform: PlatformCapabilities; urls: string[]; answer: (token: string, state: string) => void} => {
    const urls: string[] = [];
    let callback: ((answer: {token: string; state: string}) => void) | undefined;
    return {
      urls,
      answer: (token, state) => callback?.({token, state}),
      platform: {account: {
        redirectUri: 'openbook://auth-callback',
        openSignIn: (url: string) => { urls.push(url); },
        onCallback: (cb: (answer: {token: string; state: string}) => void) => { callback = cb; return () => { callback = undefined; }; },
      }} as unknown as PlatformCapabilities,
    };
  };
  const stateOf = (url: string): string => new URL(url).searchParams.get('state')!;

  it('leaves the account in use as it is, and can be cancelled', async () => {
    const {platform, urls, answer} = opened();
    const {result} = renderAccount(platform);
    await addAccount(result, 'tok-work');
    act(() => result.current.addAccount());
    await waitFor(() => expect(urls).toHaveLength(1));
    expect(result.current.signInPending).toBe(true);
    expect(result.current.status).toBe('connected');
    expect(result.current.connected).toBe(true);

    act(() => result.current.cancel());
    expect(result.current.signInPending).toBe(false);
    expect(result.current.status).toBe('connected');
    // An answer that arrives afterwards is not used.
    act(() => answer('tok-personal', stateOf(urls[0])));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(result.current.accounts).toHaveLength(1);
  });

  it('stops after ten minutes, says so, and no longer accepts the answer', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {platform, urls, answer} = opened();
      const {result} = renderAccount(platform);
      act(() => result.current.signIn());
      await waitFor(() => expect(urls).toHaveLength(1));
      expect(result.current.status).toBe('connecting');
      act(() => { vi.advanceTimersByTime(9 * 60_000); });
      expect(result.current.signInPending).toBe(true);
      act(() => { vi.advanceTimersByTime(61_000); });
      expect(result.current.signInPending).toBe(false);
      expect(result.current.status).toBe('disconnected');
      expect(result.current.error).toMatch(/took too long/);
      act(() => answer('tok-work', stateOf(urls[0])));
      expect(result.current.accounts).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it('does not accept an answer after ten minutes even if the computer slept through the limit', async () => {
    const {platform, urls, answer} = opened();
    const {result} = renderAccount(platform);
    act(() => result.current.signIn());
    await waitFor(() => expect(urls).toHaveLength(1));
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000 + 1);
    act(() => answer('tok-work', stateOf(urls[0])));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(result.current.accounts).toHaveLength(0);
  });

  it('goes back to "sign in again" when a refused account’s new sign-in is cancelled', async () => {
    const {platform, urls} = opened();
    const {result} = renderAccount(platform);
    await addAccount(result, 'tok-work');
    refuseSettings.add('tok-work');
    act(() => result.current.syncNow());
    await waitFor(() => expect(result.current.status).toBe('error'));
    act(() => result.current.signIn());
    await waitFor(() => expect(urls).toHaveLength(1));
    act(() => result.current.cancel());
    expect(result.current.status).toBe('error');
    expect(result.current.accounts[0].needsSignIn).toBe(true);
  });

  it('does not open the browser when cancelled first', async () => {
    const {platform, urls} = opened();
    const {result} = renderAccount(platform);
    act(() => { result.current.signIn(); result.current.cancel(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(urls).toHaveLength(0);
  });
});

describe('AccountProvider — identity mint resilience', () => {
  it('an aud-rejected mint retries ONCE unscoped instead of demoting the owner to guest', async () => {
    // A forwarding audience is persisted (the tunnel was enabled at some point)…
    setForwardingAudience('demo-xyz.book.cloud');
    // …but the account runs NO audience allowlist, so it 400s every scoped mint —
    // the production default that silently nulled the identity and cascaded into
    // "no write access" 403s on the owner's own instance.
    rejectAudMints = true;

    const {result} = renderAccount();
    await addAccount(result, 'tok-work');

    // The identity SURVIVED: the fallback minted an unscoped token.
    const jws = getIdentityCredential().jws!;
    expect(decodeIdentity(jws)?.claims.email).toBe('work@corp.example');
    expect(decodeIdentity(jws)?.claims.aud).toBeUndefined();
    expect(result.current.identityIssuance).toBe('ok');

    // Exactly one retry, in the right order: scoped first, then unscoped.
    expect(identityMintUrls).toHaveLength(2);
    expect(identityMintUrls[0]).toContain('aud=');
    expect(identityMintUrls[1]).not.toContain('aud=');
  });

  it('a 501 issuer clears the identity and marks issuance unconfigured (terminal)', async () => {
    const {result} = renderAccount();
    await addAccount(result, NO_IDENTITY_TOKEN);

    expect(getIdentityCredential().jws).toBeUndefined();
    await waitFor(() => expect(result.current.identityIssuance).toBe('unconfigured'));
  });

  it('a transient mint failure keeps the previous identity token (no demotion)', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    const before = getIdentityCredential().jws!;

    failIdentityMint.add('tok-work');
    await act(async () => {
      await result.current.remintIdentity();
    });

    // The 503 took the transient path: the stored JWS is untouched (it's still well
    // within its window), the issuance verdict didn't flip on a blip, and no
    // spurious re-auth prompt was raised for a still-valid identity.
    expect(getIdentityCredential().jws).toBe(before);
    expect(result.current.identityIssuance).toBe('ok');
    expect(result.current.identityExpired).toBe(false);
  });

  it('a revoked device token surfaces a visible re-auth state and drops the dead JWS', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    expect(getIdentityCredential().jws).toBeTruthy();
    expect(result.current.identityExpired).toBe(false);

    // The device token is revoked server-side: the next refresh mint 401s. A
    // present-but-invalid assertion hard-401s content on the data server (blank
    // pages), so the provider must STOP presenting the dead JWS AND surface a
    // visible reconnect affordance — never a silent drop to anonymous.
    revokeIdentityMint.add('tok-work');
    await act(async () => {
      await result.current.remintIdentity();
    });

    await waitFor(() => expect(result.current.identityExpired).toBe(true));
    expect(getIdentityCredential().jws).toBeUndefined();
    // A revoked token is NOT the legitimate named-guest (501) mode.
    expect(result.current.identityIssuance).not.toBe('unconfigured');
  });

  it('nobody is awaited once the service stops issuing identities', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    revokeIdentityMint.add('tok-work');
    await act(async () => { await result.current.remintIdentity(); });
    expect(isAway()).toBe(true);
    const watch = vi.fn();
    const stop = watchPerson(watch);

    revokeIdentityMint.clear();
    stopIdentityMint.add('tok-work');
    await addAccount(result, 'tok-work');
    expect(result.current.accounts).toHaveLength(1);
    // Still the same person, so nothing typed is dropped.
    expect(watch.mock.calls).toEqual([[false]]);
    expect(isAway()).toBe(false);
    stop();
  });

  it('signing out clears a raised re-auth prompt (a deliberate exit is not a lapse)', async () => {
    const {result} = renderAccount();
    await addAccount(result, 'tok-work');
    revokeIdentityMint.add('tok-work');
    await act(async () => {
      await result.current.remintIdentity();
    });
    await waitFor(() => expect(result.current.identityExpired).toBe(true));
    // A lapse holds unsaved work for this person. Signing out lets it go.
    expect(isAway()).toBe(true);
    const watch = vi.fn();
    const stop = watchPerson(watch);

    act(() => result.current.signOut());
    expect(watch.mock.calls).toEqual([[true]]);
    expect(isAway()).toBe(false);
    stop();
    await waitFor(() => expect(result.current.status).toBe('disconnected'));
    expect(result.current.identityExpired).toBe(false);
  });
});

// ── LIB-6: the account-sync wire key rename `workspaces` → `libraries`. The client
//    DUAL-WRITES the library list under both keys and DUAL-READS `libraries ??
//    workspaces`, so it interoperates with an account server on either side of the
//    rename with no data loss. These exercise the three cross-version pairings. ───
describe('AccountProvider — LIB-6 library sync-key dual-read/write', () => {
  // Observe both the account status AND the adopted library list.
  const renderBoth = () =>
    renderHook(() => ({account: useAccount(), library: useLibrary()}), {wrapper: makeWrapper()});
  type BothHook = ReturnType<typeof renderBoth>['result'];
  const connect = async (result: BothHook, tok: string): Promise<void> => {
    act(() => result.current.account.submitCode(tok));
    await waitFor(() => expect(result.current.account.status).toBe('connected'));
    await waitFor(() => expect(result.current.account.token).toBe(tok));
  };
  const libNames = (result: BothHook): string[] => result.current.library.libraries.map((l) => l.name);

  it('new client ↔ new server: writes BOTH keys (dual-write), equal values', async () => {
    // A distinctive local library the genuine first sign-in seeds to the server.
    localStorage.setItem(
      'openbook.workspaces',
      JSON.stringify([{id: 'ws-acme', icon: '🅰️', name: 'Acme Corp', serverUrl: 'https://acme.example'}]),
    );
    const {result} = renderBoth();
    await waitFor(() => expect(result.current.account.status).toBe('disconnected'));
    await connect(result, 'tok-work');

    const pushed = putsFor('tok-work');
    expect(pushed.length).toBeGreaterThan(0);
    const {settings} = pushed[0];
    // The library list is written under BOTH wire keys…
    expect(Array.isArray(settings.libraries)).toBe(true);
    expect(Array.isArray(settings.workspaces)).toBe(true);
    // …carrying the same value, and containing the local library.
    expect(JSON.stringify(settings.libraries)).toContain('Acme Corp');
    expect(settings.workspaces).toEqual(settings.libraries);
  });

  it('new client ↔ OLD server: server holds only `workspaces` ⇒ client dual-reads it', async () => {
    // An old account server stored the blob under the legacy key only.
    serverBlobs.set('tok-work', {
      settings: {workspaces: [{id: 'ws-legacy', icon: '📼', name: 'Legacy Only', serverUrl: 'https://legacy.example'}]},
      updatedAt: new Date().toISOString(),
    });
    const {result} = renderBoth();
    await connect(result, 'tok-work');

    // The client adopted the legacy-keyed library list (fallback read succeeded).
    await waitFor(() => expect(libNames(result)).toContain('Legacy Only'));
  });

  it('new client prefers `libraries` when a server emits BOTH keys', async () => {
    // A new/mirroring server exposes both keys; the NEW key must win.
    serverBlobs.set('tok-work', {
      settings: {
        libraries: [{id: 'ws-new', icon: '📗', name: 'New Key Wins', serverUrl: 'https://new.example'}],
        workspaces: [{id: 'ws-old', icon: '📕', name: 'Old Key Loses', serverUrl: 'https://old.example'}],
      },
      updatedAt: new Date().toISOString(),
    });
    const {result} = renderBoth();
    await connect(result, 'tok-work');

    await waitFor(() => expect(libNames(result)).toContain('New Key Wins'));
    expect(libNames(result)).not.toContain('Old Key Loses');
  });

  it('old client ↔ new server: a legacy-only local push still round-trips (no data loss)', async () => {
    // Model the reverse direction: the mirrored blob a NEW server would serve back
    // after an old client wrote only `workspaces` still carries `libraries` too, so
    // this (new) client reads it. Proves the server-side mirror closes the loop.
    serverBlobs.set('tok-personal', {
      settings: {
        // What the account service stores after mirroring an old client's write.
        libraries: [{id: 'ws-x', icon: '🔁', name: 'Round Trips', serverUrl: 'https://x.example'}],
        workspaces: [{id: 'ws-x', icon: '🔁', name: 'Round Trips', serverUrl: 'https://x.example'}],
      },
      updatedAt: new Date().toISOString(),
    });
    const {result} = renderBoth();
    await connect(result, 'tok-personal');

    await waitFor(() => expect(libNames(result)).toContain('Round Trips'));
  });
});
