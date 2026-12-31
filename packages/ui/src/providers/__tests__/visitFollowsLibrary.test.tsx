import React from 'react';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {decodeIdentity, getServerUrlOverride, HttpDataClient, identityFor, onServerOverrideChange, setIdentityToken, setServerUrlOverride} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {AccountProvider, HudProvider, I18nProvider, LibraryProvider, PlatformCapabilitiesProvider, PreferencesProvider, useAccount, useLibrary} from '@/providers';
import SignInHere from '@/components/account/SignInHere';
import WaitingForSignIn from '@/components/WaitingForSignIn';

// The real providers, as the web app and the desktop app put them together. Stand-ins: the
// account service and the libraries' servers.
vi.mock('@/providers', async (original) => ({...await original<object>(), useNavigation: () => ({loading: false, error: null, retryInitialLoad: vi.fn()})}));
vi.mock('@/lib/libraryClosed', () => ({useLibraryClosed: () => ({refusal: null})}));

const [A, B] = ['https://a.example', 'https://b.example'];
const b64 = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
/** The servers that want an access token. */
let locked: Set<string>;
/** Which servers were sent whose sign-in. */
let sent: string[];
let keys: Map<string, string>;
/** The account service names this server in its sign-ins. */
let named: string | null;
/** Answers about a server wait for this. */
let late: Map<string, Promise<void>>;
let account: ReturnType<typeof useAccount>;
let library: ReturnType<typeof useLibrary>;

const server = async (input: string, init?: RequestInit) => {
  const {origin} = new URL(input);
  const jws = new Headers(init?.headers).get('X-OpenBook-Identity');
  if (jws) sent.push(`${origin} ${String(decodeIdentity(jws)?.claims.sub)}`);
  return locked.has(origin)
    ? new Response('{"error":"unauthorized"}', {status: 401, statusText: 'Unauthorized'})
    : new Response('{"you":{"verifiedVia":"guest"}}');
};
function useOpen() {
  const [open, setOpen] = React.useState<{client: HttpDataClient; key: string} | null>(null);
  React.useEffect(() => {
    const build = () => {
      const url = getServerUrlOverride()!;
      setOpen({client: new HttpDataClient(url, undefined, {...identityFor(url), fetchImpl: server}), key: url});
    };
    build();
    return onServerOverrideChange(build);
  }, []);
  return open;
}
const Seen = () => {
  account = useAccount();
  library = useLibrary();
  return <><WaitingForSignIn /><SignInHere /></>;
};
const platform = {account: {secretStore: {
  get: async (id: string) => keys.get(id) ?? null,
  set: async (id: string, key: string) => void keys.set(id, key),
  delete: async (id: string) => void keys.delete(id),
}}} as never;
const Around = ({children}: React.PropsWithChildren) => (
  <I18nProvider><PreferencesProvider><PlatformCapabilitiesProvider value={platform}>{children}</PlatformCapabilitiesProvider></PreferencesProvider></I18nProvider>
);
const Accounts = ({children}: React.PropsWithChildren) => <LibraryProvider><AccountProvider><HudProvider>{children}</HudProvider></AccountProvider></LibraryProvider>;
const Page = () => {
  const open = useOpen();
  return open && <DataProvider key={open.key} client={open.client}><Seen /></DataProvider>;
};
const Web = () => <Around><Accounts><Page /></Accounts></Around>;
const Desktop = () => {
  const open = useOpen();
  return <Around>{open && <DataProvider key={open.key} client={open.client}><Accounts><Seen /></Accounts></DataProvider>}</Around>;
};

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 120)); });
const goTo = async (url: string) => {
  await act(async () => setServerUrlOverride(url));
  await settle();
};
const dialog = () => screen.queryByRole('dialog')?.textContent ?? null;
const press = async (name: string) => {
  fireEvent.click(screen.getAllByRole('button', {name}).pop()!);
  await settle();
};
const answers = () => Object.values(JSON.parse(localStorage.getItem('openbook.signInServers') ?? '{}') as object);

beforeEach(() => {
  localStorage.clear();
  [locked, sent, keys, named, late] = [new Set(), [], new Map(), null, new Map()];
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const {pathname, searchParams} = new URL(String(input), 'http://app.example');
    if (pathname === '/api/settings') return new Response('{"settings":{},"updatedAt":null}');
    if (pathname !== '/api/identity/token') return new Response('{}', {status: 404});
    const aud = searchParams.get('aud');
    await late.get(aud ?? '');
    if (aud && aud !== named) return new Response('{}', {status: 400});
    const claims = {iss: 'https://id.example', sub: 'mira', name: 'Mira', email: 'mira@example.com', exp: Math.floor(Date.now() / 1000) + 900, ...(aud && {aud})};
    return new Response(JSON.stringify({identity: `${b64({alg: 'EdDSA'})}.${b64(claims)}.sig`, expiresAt: new Date(claims.exp * 1000).toISOString()}));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setIdentityToken(null);
  setServerUrlOverride(null);
  identityFor(null);
});

describe.each([['web app, where the accounts stay', Web], ['desktop app, where they start anew', Desktop]])('another library opens in the %s', (_where, App) => {
  beforeEach(async () => {
    setServerUrlOverride(A);
    render(<App />);
    await settle();
    act(() => account.submitCode('mira-1'));
    await waitFor(() => expect(account.token).toBe('mira-1'));
    await settle();
    expect(dialog()).toContain('a.example');
  });

  it('and what is said about an access token is about that one', async () => {
    locked.add(B);
    await press('Not now');
    act(() => account.askVisit()); // the question about the first one is on screen
    await goTo(B);
    expect(dialog()).toContain('This library needs its access token');
    expect(dialog()).toContain('b.example');
    expect(document.body.textContent).not.toContain('a.example');
  });

  it('and wanting to sign in is about that one, so that a “Not now” stays', async () => {
    await press('Not now');
    await goTo(B);
    expect(dialog()).toContain('b.example');
    await press('Not now');
    await press('Sign in');
    expect(dialog()).toContain('b.example');
    await press('Sign in');
    expect(answers()).toEqual([{[A]: false, [B]: true}]);
    await goTo(A);
    expect(dialog()).toBeNull();
    expect(sent.filter((one) => one.startsWith(A))).toEqual([]);
  });

  it('and it asks there too after a yes at the first one, at once', async () => {
    await press('Sign in');
    await goTo(B);
    expect(dialog()).toContain('b.example');
    expect(sent.filter((one) => one.startsWith(B))).toEqual([]);
    await goTo(A); // and there it is used again
    expect(dialog()).toBeNull();
    await act(async () => { await new HttpDataClient(A, undefined, {...identityFor(A), fetchImpl: server}).getInstanceInfo(); });
    expect(sent[sent.length - 1]).toBe(`${A} mira`);
  });

  it('and a sign-in made out to it is used at once', async () => {
    named = 'b.example';
    await goTo(B);
    expect(dialog()).toBeNull();
    expect(account.visit).toBeNull();
    await act(async () => { await new HttpDataClient(B, undefined, {...identityFor(B), fetchImpl: server}).getInstanceInfo(); });
    expect(sent[sent.length - 1]).toBe(`${B} mira`);
  });

  it('and a late answer about the first one changes nothing', async () => {
    let end = {answer: () => undefined as void, fail: () => undefined as void};
    const hold = () => late.set('a.example', new Promise((answer, fail) => { end = {answer, fail: () => fail(new TypeError('fetch failed'))}; }));
    for (const how of ['answer', 'fail'] as const) {
      await goTo(A);
      hold();
      void account.remintIdentity();
      await goTo(B);
      end[how]();
      await settle();
      expect(account, how).toMatchObject({visit: {server: B}, identityExpired: false});
      expect(dialog(), how).toContain('b.example');
      late.clear();
    }
  });

  it('and the first one is out of it at once, before anybody answers about the other', async () => {
    late.set('b.example', new Promise(() => undefined));
    await goTo(B);
    expect(account.visit).toBeNull();
    expect(dialog()).toBeNull();
  });

  it('and an answer that was meant for the first one no longer counts', async () => {
    const asked = account.visit!;
    act(() => {
      identityFor(B); // open for identities, and not on screen yet
      account.answerVisit(asked, true);
    });
    expect(answers()).toEqual([]);
  });

  it('and the list goes along, also when nobody selected it there', async () => {
    await act(async () => {
      library.addLibrary({name: 'Second', serverUrl: B});
      setServerUrlOverride(B);
    });
    await settle();
    expect(library.library).toMatchObject({name: 'Second', serverUrl: B});
    await goTo('https://unlisted.example');
    expect(library.library.serverUrl).toBe('https://unlisted.example');
  });

  it('and the note about an access token comes back only when the person asks, not with every renewal', async () => {
    locked.add(B);
    await goTo(B);
    expect(dialog()).toContain('access token');
    await press('Not now');
    await act(async () => { await account.remintIdentity(); });
    await settle();
    expect(dialog()).toBeNull();
    await press('Sign in');
    expect(dialog()).toContain('access token');
  });
});
