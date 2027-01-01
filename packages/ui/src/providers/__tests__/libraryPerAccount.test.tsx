import React, {useSyncExternalStore} from 'react';
import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {getServerUrlOverride, onServerOverrideChange, setIdentityToken, setServerUrlOverride} from '@book.dev/sdk';
import {AccountProvider, useAccount} from '../AccountProvider';
import {LibraryProvider, useLibrary, type Library} from '../LibraryProvider';
import {NOTHING_HERE, hear, unsentIn, writeDevice, type EarlierNotes, type LibraryRecord} from '../accountLibraries';
import {PreferencesProvider, usePreferences} from '../PreferencesProvider';
import {PlatformCapabilitiesProvider, type PlatformCapabilities} from '../PlatformCapabilitiesProvider';
import * as toasts from '@/components/ui/toast';

// Two windows, two accounts, and a server that can be slow or away. Whatever happens in
// between: a change reaches the account of the window it was made in, and no other.

type Who = 'work' | 'home';
const PEOPLE: Who[] = ['work', 'home'];
const LOCAL: Library = {id: 'local', icon: '🏡', name: 'My Library', serverUrl: null};
const lib = (name: string): Library => ({id: `id-${name}`, icon: '📚', name, serverUrl: `https://${name}.example`});
let server: Record<Who, {libraries: Library[]; updatedAt: string}>;
let clock = 0;
const away = new Set<Who>();
/** What the server answers to a save instead of storing it. */
const refusesSaves = new Map<Who, number>();
let asked: Array<[method: string, authorization: string | undefined]>;
/** Whatever else was saved with the libraries. */
let others: Record<Who, Record<string, unknown>>;
/** The web addresses of each person's own libraries, if the server tells. */
let ownSites: Partial<Record<Who, Array<{prefix: string; host: string; disabled?: boolean}>>> = {};
/** The account service answers, but doesn't say who it is. */
let nobodyNamed = false;
/** Requests wait here while the server of that account is slow. */
let slow: Map<Who, Array<() => void>>;
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
const b64u = (value: unknown): string => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const stamp = (): string => new Date(Date.UTC(2026, 0, 1) + ++clock * 1000).toISOString();
const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  const who = (init?.headers as Record<string, string> | undefined)?.authorization?.replace('Bearer tok-', '') as Who | undefined;
  if (url.includes('/api/settings')) asked.push([init?.method ?? 'GET', (init?.headers as Record<string, string> | undefined)?.authorization]);
  if (!who || !server[who]) return json(404, {});
  if (url.includes('/api/identity/token')) {
    if (nobodyNamed) return json(501, {});
    const claims = {iss: 'https://accounts.example', sub: who, email: `${who}@example.test`, exp: Math.floor(Date.now() / 1000) + 36_000};
    return json(200, {identity: `${b64u({alg: 'EdDSA'})}.${b64u(claims)}.sig`, expiresAt: new Date(claims.exp * 1000).toISOString()});
  }
  if (url.endsWith('/api/sites') && ownSites[who]) return json(200, {sites: ownSites[who]});
  if (!url.includes('/api/settings')) return json(404, {});
  const line = slow.get(who);
  if (line) await new Promise<void>((go) => void line.push(go));
  if (away.has(who)) return json(503, {});
  if (init?.method === 'PUT') {
    const refusal = refusesSaves.get(who);
    if (refusal) return json(refusal, {});
    const {libraries, ...rest} = (JSON.parse(String(init.body)) as {settings: {libraries: Library[]}}).settings;
    others[who] = rest;
    server[who] = {libraries, updatedAt: stamp()};
    return json(200, {updatedAt: server[who].updatedAt});
  }
  return json(200, {settings: {...others[who], libraries: server[who].libraries}, updatedAt: server[who].updatedAt});
};

/** Where the keys are, if storing or deleting one takes this long. Null: where the app puts them. */
let slowKeys: number | null = null;
const keyOf = (id: string): string => `openbook.account.token.${id}`;
const slowly = (): Promise<unknown> => new Promise((done) => void setTimeout(done, slowKeys ?? 0));
const secretStore = {
  get: async (id: string) => localStorage.getItem(keyOf(id)),
  set: async (id: string, key: string) => { await slowly(); localStorage.setItem(keyOf(id), key); },
  delete: async (id: string) => { await slowly(); localStorage.removeItem(keyOf(id)); },
};
const Providers = ({children}: {children: React.ReactNode}) => (
  <PlatformCapabilitiesProvider value={slowKeys === null ? {} : {account: {secretStore}} as unknown as PlatformCapabilities}>
    <PreferencesProvider><LibraryProvider><AccountProvider>{children}</AccountProvider></LibraryProvider></PreferencesProvider>
  </PlatformCapabilitiesProvider>
);
/** On the desktop everything starts anew when another library is opened. */
const Anew = ({children}: {children: React.ReactNode}) =>
  <Providers key={useSyncExternalStore(onServerOverrideChange, getServerUrlOverride) ?? 'local'}>{children}</Providers>;
const openWindow = (stays: boolean) =>
  renderHook(() => ({account: useAccount(), library: useLibrary(), preferences: usePreferences()}), {wrapper: stays ? Providers : Anew});
type Win = ReturnType<typeof openWindow>;

const pass = (ms: number): Promise<unknown> => act(() => vi.advanceTimersByTimeAsync(ms));
const whoIn = ({result}: Win): Who | null =>
  (result.current.account.accounts.find((row) => row.id === result.current.account.activeAccountId)?.email?.split('@')[0] ?? null) as Who | null;
const shown = ({result}: Win): string[] => result.current.library.libraries.filter((entry) => !entry.onlyOpen).map((entry) => entry.name);
const onServer = (who: Who): string[] => server[who].libraries.map((entry) => entry.name);
const signIn = async (win: Win, who: Who): Promise<void> => {
  act(() => win.result.current.account.submitCode(`tok-${who}`));
  await pass(50);
};
const moveTo = (win: Win, who: Who): void => {
  const row = win.result.current.account.accounts.find((one) => one.email === `${who}@example.test`)!;
  act(() => win.result.current.account.setActiveAccount(row.id));
};
const release = async (): Promise<void> => {
  const waiting = [...slow.values()].flat();
  slow.clear();
  away.clear();
  waiting.forEach((go) => go());
  await pass(50);
};
const idOf = (win: Win, name: string): string => win.result.current.library.libraries.find((entry) => entry.name === name)!.id;
const openAddress = (url: string | null): void => act(() => setServerUrlOverride(url));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  server = {work: {libraries: [LOCAL, lib('w1'), lib('w2')], updatedAt: stamp()}, home: {libraries: [LOCAL, lib('h1'), lib('h2')], updatedAt: stamp()}};
  slow = new Map();
  away.clear();
  nobodyNamed = false;
  slowKeys = null;
  refusesSaves.clear();
  ownSites = {};
  asked = [];
  others = {work: {librariesHeard: true}, home: {librariesHeard: true}};
  vi.stubGlobal('fetch', vi.fn(answer));
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(100);
  setServerUrlOverride(null);
  setIdentityToken(null);
  vi.unstubAllGlobals();
  writeDevice(NOTHING_HERE); // one page keeps in memory what it couldn't store
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

/** More of them say more: 12 for every run, thousands by hand. */
const WALKS = 12;

describe.each([['on the web, where the providers stay', true], ['on the desktop, where they start anew', false]])('a library list for each account, %s', (_where, stays) => {
  /** What the first window is in the middle of, while the second one is in Work. */
  const first: Record<string, (one: Win) => Promise<void> | void> = {
    'is in Work, too': () => undefined,
    'is in Home': async (one) => { moveTo(one, 'home'); await pass(50); },
    'moves to Home, slowly': (one) => { slow.set('home', []); moveTo(one, 'home'); },
    'could not load Home': async (one) => { away.add('home'); moveTo(one, 'home'); await pass(50); },
    'moves back to Work, slowly': async (one) => { moveTo(one, 'home'); await pass(50); slow.set('work', []); moveTo(one, 'work'); },
    'could not load Work': async (one) => { moveTo(one, 'home'); await pass(50); away.add('work'); moveTo(one, 'work'); await pass(50); away.clear(); },
    'signs in to Work again, slowly': (one) => { slow.set('work', []); act(() => one.result.current.account.submitCode('tok-work')); },
    'signed out of Work, with Home left': async (one) => { act(() => one.result.current.account.signOut()); await pass(50); },
    'signed out of both': async (one) => { for (let i = 0; i < 2; i++) { act(() => one.result.current.account.signOut()); await pass(50); } },
  };
  /** What is done in the second one meanwhile, and what Work's list is then. */
  const second: Record<string, [(two: Win) => void, string[]]> = {
    adds: [(two) => act(() => void two.result.current.library.addLibrary({name: 'new', serverUrl: 'https://new.example'})), ['My Library', 'w1', 'w2', 'new']],
    removes: [(two) => act(() => two.result.current.library.removeLibrary(idOf(two, 'w1'))), ['My Library', 'w2']],
    renames: [(two) => act(() => two.result.current.library.updateLibrary(idOf(two, 'w1'), {name: 'renamed'})), ['My Library', 'renamed', 'w2']],
    'changes a setting': [(two) => act(() => two.result.current.preferences.update({profile: {displayName: 'Mira'}})), ['My Library', 'w1', 'w2']],
    connects: [(two) => act(() => {
      two.result.current.library.addLibrary({name: 'new', serverUrl: 'https://new.example'});
      setServerUrlOverride('https://new.example');
    }), ['My Library', 'w1', 'w2', 'new']],
  };

  it.each(Object.keys(first).flatMap((state) => Object.keys(second).map((what) => [state, what])))('the first window %s, the second %s', async (state, what) => {
    const one = openWindow(stays);
    await signIn(one, 'home');
    await signIn(one, 'work');
    const two = openWindow(stays);
    await pass(50);
    expect([whoIn(one), whoIn(two)]).toEqual(['work', 'work']);
    await first[state](one);
    const [change, expected] = second[what];
    change(two);
    if (whoIn(two) === 'work') expect(shown(two)).toEqual(expected);
    await pass(1_400);
    await release();
    await pass(1_400);
    expect(onServer('home')).toEqual(['My Library', 'h1', 'h2']);
    expect(onServer('work')).toEqual(expected);
    for (const win of [one, two]) {
      const who = whoIn(win);
      if (who) expect(shown(win).filter((name) => (who === 'work' ? name.startsWith('h') : name !== 'My Library' && !name.startsWith('h')))).toEqual([]);
    }
    // Whoever comes back finds the same, and another change takes nothing off.
    cleanup();
    openAddress(null);
    const again = openWindow(stays);
    await pass(50);
    for (const who of PEOPLE) {
      await signIn(again, who);
      await pass(50);
      expect(shown(again)).toEqual(who === 'work' ? expected : ['My Library', 'h1', 'h2']);
      act(() => again.result.current.library.updateLibrary(idOf(again, 'My Library'), {icon: '🎈'}));
      await pass(1_400);
      expect(onServer(who)).toEqual(who === 'work' ? expected : ['My Library', 'h1', 'h2']);
    }
  });

  it('stays visible after the last sign-out, but goes to no other account', async () => {
    const one = openWindow(stays);
    act(() => void one.result.current.library.addLibrary({name: 'before', serverUrl: 'https://before.example'}));
    await signIn(one, 'work'); // the device's own go to whoever signs in
    await pass(1_400);
    expect(onServer('work')).toEqual(['My Library', 'w1', 'w2', 'before']);
    act(() => one.result.current.account.signOut());
    await pass(50);
    expect(shown(one)).toEqual(['My Library', 'w1', 'w2', 'before']);

    act(() => void one.result.current.library.addLibrary({name: 'own', serverUrl: 'https://own.example'}));
    act(() => one.result.current.library.removeLibrary(idOf(one, 'w2'))); // from this device only
    expect(shown(one)).toEqual(['My Library', 'w1', 'before', 'own']);
    await signIn(one, 'home');
    await pass(1_400);
    expect([shown(one), onServer('home')]).toEqual([['My Library', 'h1', 'h2', 'own'], ['My Library', 'h1', 'h2', 'own']]);
    expect(onServer('work')).toEqual(['My Library', 'w1', 'w2', 'before']);

    act(() => one.result.current.account.signOut());
    await pass(50);
    expect(shown(one)).toEqual(['My Library', 'w1', 'before', 'h1', 'h2', 'own']);
    await signIn(one, 'work');
    await pass(1_400);
    expect([shown(one), onServer('work')]).toEqual([['My Library', 'w1', 'w2', 'before'], ['My Library', 'w1', 'w2', 'before']]);
    expect(onServer('home')).toEqual(['My Library', 'h1', 'h2', 'own']);
  });

  it('gets what it hadn’t sent when it was signed out, once it comes back', async () => {
    const one = openWindow(stays);
    await signIn(one, 'work');
    away.add('work');
    second.adds[0](one);
    second.removes[0](one);
    await pass(1_400);
    act(() => one.result.current.account.signOut());
    await pass(50);
    away.clear();
    await signIn(one, 'home');
    await pass(1_400);
    expect([onServer('work'), onServer('home')]).toEqual([['My Library', 'w1', 'w2'], ['My Library', 'h1', 'h2']]);
    await signIn(one, 'work');
    expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w2', 'new'], ['My Library', 'w2', 'new']]);
  });

  it('shows its own last list when it can’t be reached', async () => {
    const one = openWindow(stays);
    await signIn(one, 'home');
    await signIn(one, 'work');
    away.add('home');
    moveTo(one, 'home');
    expect(shown(one)).toEqual(['My Library', 'h1', 'h2']);
    second.adds[0](one);
    await pass(1_400);
    away.clear();
    act(() => one.result.current.account.syncNow());
    await pass(50);
    expect([onServer('home'), onServer('work')]).toEqual([['My Library', 'h1', 'h2', 'new'], ['My Library', 'w1', 'w2']]);
  });

  it('lists nothing as the account’s that was removed here, also while the account can’t be reached', async () => {
    const win = openWindow(true);
    await signIn(win, 'work');
    const fromAccount = ({result}: Win): string[] => result.current.account.syncedLibraries.filter((entry) => entry.serverUrl !== null).map((entry) => entry.name);
    expect(fromAccount(win)).toEqual(['w1', 'w2']);
    away.add('work');
    act(() => win.result.current.library.removeLibrary(idOf(win, 'w1')));
    expect(fromAccount(win)).toEqual(['w2']);
    await pass(5_000);
    expect(fromAccount(win)).toEqual(['w2']);
    win.unmount();
    const later = openWindow(true);
    await pass(5_000);
    expect(fromAccount(later)).toEqual(['w2']);
    expect(onServer('work')).toContain('w1');
    // Added again before that: it is a new one, which the account doesn't have yet.
    act(() => void later.result.current.library.addLibrary({name: 'again', serverUrl: lib('w2').serverUrl}));
    act(() => void later.result.current.library.addLibrary({name: 'w1 again', serverUrl: lib('w1').serverUrl}));
    away.clear();
    act(() => later.result.current.account.syncNow());
    await pass(5_000);
    expect(onServer('work').sort()).toEqual(['My Library', 'again', 'w1 again']);
    expect(fromAccount(later).sort()).toEqual(['again', 'w1 again']);
  });

  it('shows the open library where nobody added it, and forgets it once another one is open', async () => {
    const one = openWindow(stays);
    await signIn(one, 'work');
    openAddress('https://open.example');
    await pass(1_400);
    expect(one.result.current.library.library).toMatchObject({name: 'open.example', onlyOpen: true});
    act(() => one.result.current.account.signOut());
    await pass(50);
    expect(one.result.current.library.library).toMatchObject({name: 'open.example', onlyOpen: true});
    await signIn(one, 'home');
    openAddress(null);
    await pass(1_400);
    expect(shown(one)).toEqual(['My Library', 'h1', 'h2']);
    expect(one.result.current.library.libraries).toHaveLength(3);
    expect([onServer('work'), onServer('home')]).toEqual([['My Library', 'w1', 'w2'], ['My Library', 'h1', 'h2']]);
  });

  // In small steps: what is drawn in between is what could set off the next save.
  const inSteps = async (ms: number): Promise<void> => { for (let left = ms; left > 0; left -= 300) await pass(300); };
  const count = (method: string): number => asked.filter(([one]) => one === method).length;

  it.each([['too large', 413], ['broken', 500], ['refused', 401]])('is sent once if the save is answered with “%s”', async (_what, status) => {
    const one = openWindow(stays);
    others.work = {librariesHeard: true, preferences: {profile: {displayName: 'Mira'}}};
    await signIn(one, 'work');
    await inSteps(3_000);
    asked = [];
    refusesSaves.set('work', status);
    second.adds[0](one);
    await inSteps(10 * 60_000);
    expect([count('GET'), count('PUT')]).toEqual([1, 1]);
    expect(one.result.current.account.status).toBe('error');
    expect(shown(one)).toEqual(['My Library', 'w1', 'w2', 'new']);
    // Once it is stored again, everything arrives.
    refusesSaves.clear();
    if (status === 401) await signIn(one, 'work');
    else second.renames[0](one);
    await inSteps(3_000);
    expect(onServer('work')).toEqual(status === 401 ? ['My Library', 'w1', 'w2', 'new'] : ['My Library', 'renamed', 'w2', 'new']);
    expect(one.result.current.account.status).toBe('connected');
  });

  it('waits longer after each save that failed, whatever sets off the next one', async () => {
    const one = openWindow(stays);
    await signIn(one, 'work');
    await inSteps(3_000);
    asked = [];
    refusesSaves.set('work', 500);
    const change = (icon: string): void => act(() => one.result.current.library.updateLibrary(idOf(one, 'My Library'), {icon}));
    const during = async (ms: number): Promise<number> => {
      const before = count('PUT');
      for (let left = ms, i = 0; left > 0; left -= 3_000) { change(`${++i}`); await inSteps(3_000); }
      return count('PUT') - before;
    };
    expect(await during(60_000)).toBeLessThanOrEqual(5);
    await during(10 * 60_000);
    expect(await during(10 * 60_000)).toBeLessThanOrEqual(3);
    refusesSaves.clear();
    vi.setSystemTime(Date.now() - 24 * 60 * 60_000); // the clock was ahead
    change('🎈');
    await inSteps(5 * 60_000);
    expect(server.work.libraries[0].icon).toBe('🎈');
    change('🎉'); // and the next one goes at once again
    await inSteps(3_000);
    expect(server.work.libraries[0].icon).toBe('🎉');
  });

  it('keeps what wasn’t sent when somebody signs out twice at once', async () => {
    let answers: Array<() => void> | null = null;
    const later = <T,>(get: () => T): Promise<T> => new Promise((resolve) => { if (answers) answers.push(() => resolve(get())); else resolve(get()); });
    const key = (id: string): string => `openbook.account.token.${id}`;
    const secretStore = {
      get: (id: string) => later(() => localStorage.getItem(key(id))),
      set: (id: string, value: string) => later(() => localStorage.setItem(key(id), value)),
      delete: (id: string) => later(() => localStorage.removeItem(key(id))),
    };
    const wrapper = ({children}: {children: React.ReactNode}) => (
      <PlatformCapabilitiesProvider value={{account: {secretStore}} as never}>
        <PreferencesProvider><LibraryProvider><AccountProvider>{children}</AccountProvider></LibraryProvider></PreferencesProvider>
      </PlatformCapabilitiesProvider>
    );
    const one: Win = renderHook(() => ({account: useAccount(), library: useLibrary(), preferences: usePreferences()}), {wrapper});
    await signIn(one, 'work');
    second.adds[0](one);
    answers = [];
    const id = one.result.current.account.activeAccountId!;
    act(() => one.result.current.account.signOut(id));
    await pass(10);
    act(() => one.result.current.account.signOut(id));
    await pass(10);
    for (const go of answers) { go(); await pass(10); }
    answers = null;
    await pass(50);
    expect([whoIn(one), shown(one)]).toEqual([null, ['My Library', 'w1', 'w2', 'new']]);
    await signIn(one, 'work');
    await inSteps(3_000);
    expect(onServer('work')).toEqual(['My Library', 'w1', 'w2', 'new']);
  });

  it('sends the sign-in of an account without a list on a server nowhere', async () => {
    const [one, two] = [openWindow(stays), openWindow(stays)];
    const able = `${b64u({alg: 'EdDSA'})}.${b64u({iss: 'https://able.example', sub: 'able', email: 'able@example.test', exp: Math.floor(Date.now() / 1000) + 36_000})}.sig`;
    act(() => two.result.current.account.submitCode(able));
    await pass(50);
    second.adds[0](two);
    await signIn(one, 'work');
    openAddress('https://new.example');
    await inSteps(3_000);
    cleanup();
    await inSteps(3_000);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.map(([, authorization]) => authorization).filter((sent) => sent !== 'Bearer tok-work')).toEqual([]);
  });

  describe('where the storage has something else', () => {
    const rows = (change: (row: Record<string, unknown>) => void) => (): void => {
      const list = JSON.parse(localStorage.getItem('openbook.accounts')!) as Array<Record<string, unknown>>;
      list.forEach(change);
      localStorage.setItem('openbook.accounts', JSON.stringify(list));
    };
    const device = (value: unknown) => (): void => localStorage.setItem('openbook.libraries.device', JSON.stringify(value));
    it.each<[string, () => void]>([
      ['no JSON', () => ['openbook.libraries', 'openbook.libraries.device'].forEach((key) => localStorage.setItem(key, '{nope'))],
      ['no entries in the list', () => localStorage.setItem('openbook.libraries', JSON.stringify([LOCAL, null, 7, {id: 3}]))],
      ['no list in an account', rows((row) => { row.libraries = {}; row.heardLibraries = 'x'; row.sendingLibraries = 5; row.newLibraries = []; })],
      ['no entries in an account', rows((row) => { for (const name of ['libraries', 'heardLibraries', 'sendingLibraries', 'unsentLibraries', 'sentLibraryIds']) row[name] = [null]; row.newLibraries = {x: null}; })],
      ['no lists on the device', device({own: 1, former: 2})],
      ['nothing in a former account', device({own: [null], former: {x: null, y: {}, z: {shown: [null], libraries: [null]}}})],
    ])('starts all the same: %s', async (_what, damage) => {
      const before = openWindow(stays);
      await signIn(before, 'home');
      await signIn(before, 'work');
      await inSteps(1_500);
      cleanup();
      damage();
      const one = openWindow(stays);
      await inSteps(3_000);
      expect([whoIn(one), shown(one), onServer('work')]).toEqual(['work', ['My Library', 'w1', 'w2'], ['My Library', 'w1', 'w2']]);
      for (let i = 0; i < 2; i++) { act(() => one.result.current.account.signOut()); await pass(50); }
      expect(shown(one)).toEqual(['My Library', 'h1', 'h2']);
    });
  });

  describe('where nothing more can be stored', () => {
    const fill = (): void => {
      const store = localStorage;
      const setItem = (key: string, value: string): void => {
        if (key.startsWith('openbook.libraries') || key === 'openbook.accounts') throw new DOMException('full', 'QuotaExceededError');
        store.setItem(key, value);
      };
      vi.stubGlobal('localStorage', new Proxy(store, {get: (_, name) => {
        const value = name === 'setItem' ? setItem : Reflect.get(store, name) as unknown;
        return typeof value === 'function' ? (value.bind(store) as unknown) : value;
      }}));
    };
    it('a change still goes to the account', async () => {
      const one = openWindow(stays);
      await signIn(one, 'work');
      fill();
      second.adds[0](one);
      second.removes[0](one);
      expect(shown(one)).toEqual(['My Library', 'w2', 'new']);
      await inSteps(3_000);
      expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w2', 'new'], ['My Library', 'w2', 'new']]);
    });
    it('a change that no account gets isn’t made, and the person hears of it', async () => {
      const one = openWindow(stays);
      const toast = vi.spyOn(toasts, 'showToast').mockReturnValue(0);
      second.adds[0](one);
      fill();
      const before = [shown(one), localStorage.getItem('openbook.libraries.device'), localStorage.getItem('openbook.libraries')];
      expect(() => act(() => one.result.current.library.removeLibrary(idOf(one, 'new')))).toThrow();
      expect(() => act(() => void one.result.current.library.addLibrary({name: 'more', serverUrl: 'https://more.example'}))).toThrow();
      expect([shown(one), localStorage.getItem('openbook.libraries.device'), localStorage.getItem('openbook.libraries')]).toEqual(before);
      await pass(50);
      expect(toast).toHaveBeenCalledTimes(2);
      vi.unstubAllGlobals();
      vi.stubGlobal('fetch', vi.fn(answer));
      toast.mockRestore();
      await signIn(one, 'work');
      await inSteps(3_000);
      expect(onServer('work')).toEqual(['My Library', 'w1', 'w2', 'new']);
    });
  });

  describe('with an earlier version on another device', () => {
    /** That one sends its list as it last saw it, with one of its own. */
    const saves = (libraries: Library[]): void => {
      others.work = {};
      server.work = {libraries, updatedAt: stamp()};
    };
    it('keeps a library that was added since that one looked', async () => {
      const one = openWindow(stays);
      await signIn(one, 'work');
      const seen = server.work.libraries;
      second.adds[0](one);
      await inSteps(3_000);
      saves([...seen, lib('theirs')]);
      act(() => one.result.current.account.syncNow());
      await inSteps(3_000);
      expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w1', 'w2', 'theirs', 'new'], ['My Library', 'w1', 'w2', 'theirs', 'new']]);
      // Removed by a version that heard the list first, it is gone.
      server.work = {libraries: [...seen], updatedAt: stamp()};
      act(() => one.result.current.account.syncNow());
      await inSteps(3_000);
      expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w1', 'w2'], ['My Library', 'w1', 'w2']]);
    });
    it('lets it remove one that has been there for long', async () => {
      const one = openWindow(stays);
      await signIn(one, 'work');
      second.adds[0](one);
      await inSteps(3_000);
      saves(server.work.libraries.filter(({name}) => name !== 'w1'));
      act(() => one.result.current.account.syncNow());
      await inSteps(3_000);
      expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w2', 'new'], ['My Library', 'w2', 'new']]);
      vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60_000);
      saves(server.work.libraries.filter(({name}) => name !== 'new'));
      act(() => one.result.current.account.syncNow());
      await inSteps(3_000);
      expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w2'], ['My Library', 'w2']]);
    });
  });

  it('counts a library as new only until its clock is set back', () => {
    const [seen, both, at] = [[LOCAL], [LOCAL, lib('new')], Date.parse('2027-01-01')];
    const ahead = hear({libraries: seen, heardLibraries: seen}, both, stamp(), at + 60 * 60_000);
    expect(hear(ahead, seen, stamp(), at + 2 * 60 * 60_000, true).libraries).toEqual(both);
    expect(hear(ahead, seen, stamp(), at, true).libraries).toEqual(seen);
  });

  it('is not kept as an older one by a window that signs out after another one has', async () => {
    const one = openWindow(stays);
    await signIn(one, 'work');
    await signIn(one, 'home');
    away.add('home');
    second.adds[0](one);
    const two = openWindow(stays);
    await pass(50);
    away.clear();
    const id = one.result.current.account.activeAccountId!;
    act(() => one.result.current.library.removeLibrary(idOf(one, 'new')));
    act(() => one.result.current.account.signOut(id));
    await pass(50);
    expect(shown(two)).toContain('new'); // it hasn't heard of either
    act(() => two.result.current.account.signOut(id));
    await inSteps(20_000);
    await signIn(one, 'home');
    await inSteps(3_000);
    expect([onServer('home'), shown(one)]).toEqual([['My Library', 'h1', 'h2'], ['My Library', 'h1', 'h2']]);
  });

  it('is one list for two windows that each signed the same person in', async () => {
    const [one, two] = [openWindow(stays), openWindow(stays)];
    await signIn(one, 'home');
    second.adds[0](two);
    act(() => one.result.current.library.removeLibrary(idOf(one, 'h1')));
    await signIn(two, 'home'); // it didn't know that the first one had
    expect(shown(two)).toEqual(['My Library', 'h2', 'new']);
    act(() => one.result.current.library.updateLibrary(idOf(one, 'h2'), {name: 'renamed'}));
    act(() => one.result.current.account.signOut());
    await pass(50);
    act(() => two.result.current.account.syncNow());
    await pass(1_400);
    expect([onServer('home'), shown(two)]).toEqual([['My Library', 'renamed', 'new'], ['My Library', 'renamed', 'new']]);
    expect(onServer('work')).toEqual(['My Library', 'w1', 'w2']);
  });

  describe('while the key of an account is still being deleted', () => {
    const meanwhile: Record<string, (one: Win) => Promise<Win> | Win> = {
      'another window starts': (one) => { openWindow(stays); return one; },
      'another library is opened': (one) => { openAddress('https://h1.example'); return one; },
      'the app quits': async (one) => {
        slowKeys = 60 * 60_000; // this one never gets to it
        one.unmount();
        await pass(50);
        slowKeys = 200;
        return openWindow(stays);
      },
    };
    const signsOut = async (what: string, who: Who, leave: 'signOut' | 'removeAccount', others: boolean): Promise<Win> => {
      const one = openWindow(stays);
      if (others) await signIn(one, who === 'work' ? 'home' : 'work');
      await signIn(one, who);
      await pass(1_400);
      slowKeys = what === 'the app quits' ? 60 * 60_000 : 200;
      one.rerender();
      second.adds[0](one);
      second.removes[0](one);
      const id = one.result.current.account.activeAccountId!;
      act(() => one.result.current.account[leave](id));
      await pass(50);
      expect(localStorage.getItem(keyOf(id))).toBe(`tok-${who}`);
      const next = await meanwhile[what](one);
      await inSteps(3_000);
      expect(localStorage.getItem(keyOf(id))).toBeNull();
      return next;
    };
    it.each(Object.keys(meanwhile))('what it hasn’t sent waits for it if %s', async (what) => {
      const one = await signsOut(what, 'work', 'signOut', true);
      expect([whoIn(one), shown(one)]).toEqual(['home', ['My Library', 'h1', 'h2']]);
      expect(onServer('work')).toEqual(['My Library', 'w1', 'w2']);
      await signIn(one, 'work');
      await inSteps(3_000);
      expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w2', 'new'], ['My Library', 'w2', 'new']]);
      expect(onServer('home')).toEqual(['My Library', 'h1', 'h2']);
    });
    it.each(Object.keys(meanwhile))('nothing of one that was removed stays if %s', async (what) => {
      await signsOut(what, 'work', 'removeAccount', true);
      expect(localStorage.getItem('openbook.libraries.device')).not.toContain('new');
    });
  });

  it('gets the device’s own if the window that signs in is gone before it is done, and another one goes on', async () => {
    const [one, two] = [openWindow(stays), openWindow(stays)];
    await signIn(one, 'home');
    second.adds[0](two);
    slowKeys = 200;
    two.rerender();
    await signIn(two, 'home');
    two.unmount();
    await pass(200);
    expect(JSON.parse(localStorage.getItem('openbook.accounts')!)).toHaveLength(2);
    act(() => one.result.current.account.syncNow());
    await inSteps(3_000);
    expect([onServer('home'), shown(one)]).toEqual([['My Library', 'h1', 'h2', 'new'], ['My Library', 'h1', 'h2', 'new']]);
  });

  it('takes in what waited for the person once it is known who that is', async () => {
    const one = openWindow(stays);
    await signIn(one, 'home');
    away.add('home');
    second.adds[0](one);
    act(() => one.result.current.account.signOut());
    await pass(50);
    away.clear();
    nobodyNamed = true;
    await signIn(one, 'home');
    await pass(1_400);
    expect(onServer('home')).toEqual(['My Library', 'h1', 'h2']);
    nobodyNamed = false;
    act(() => one.result.current.account.syncNow());
    await pass(50);
    await pass(1_400);
    expect([onServer('home'), shown(one)]).toEqual([['My Library', 'h1', 'h2', 'new'], ['My Library', 'h1', 'h2', 'new']]);
  });

  it('starts an account without a server with the device’s own, and nothing of another account', async () => {
    const one = openWindow(stays);
    act(() => void one.result.current.library.addLibrary({name: 'own', serverUrl: 'https://own.example'}));
    const able = `${b64u({alg: 'EdDSA'})}.${b64u({iss: 'https://able.example', sub: 'able', email: 'able@example.test', exp: Math.floor(Date.now() / 1000) + 36_000})}.sig`;
    const signInToAble = async (): Promise<void> => { act(() => one.result.current.account.submitCode(able)); await pass(50); };
    await signInToAble();
    expect([whoIn(one), shown(one)]).toEqual(['able', ['My Library', 'own']]);
    second.adds[0](one);
    act(() => one.result.current.library.removeLibrary(idOf(one, 'own')));
    await signIn(one, 'work');
    await pass(1_400);
    expect([shown(one), onServer('work')]).toEqual([['My Library', 'w1', 'w2'], ['My Library', 'w1', 'w2']]);
    await signInToAble();
    expect(shown(one)).toEqual(['My Library', 'new']);
    act(() => one.result.current.account.signOut());
    await pass(50);
    expect([whoIn(one), shown(one)]).toEqual(['work', ['My Library', 'w1', 'w2']]);
    act(() => one.result.current.account.signOut());
    await pass(50);
    await signInToAble();
    expect(shown(one)).toEqual(['My Library', 'new']);
  });

  describe('after an update from a version with one list for the device', () => {
    /** Leaves in storage what that version would have, with `list` for whoever is in use. */
    const earlier = (list: Library[], notes: Partial<Record<Who, object>> = {}, inUse: Who | null = 'work'): void => {
      cleanup();
      const rows = (JSON.parse(localStorage.getItem('openbook.accounts')!) as Array<Record<string, unknown>>).map(({id, name, email, subject, accountUrl, connectedAt, lastServerUpdatedAt}) =>
        ({id, name, email, subject, accountUrl, connectedAt, lastServerUpdatedAt, ...notes[String(email).split('@')[0] as Who]}));
      localStorage.removeItem('openbook.libraries.device');
      localStorage.setItem('openbook.accounts', JSON.stringify(rows));
      localStorage.setItem('openbook.libraries', JSON.stringify(list));
      const row = rows.find(({email}) => email === `${inUse}@example.test`);
      if (row) localStorage.setItem('openbook.accounts.active', String(row.id));
      else localStorage.removeItem('openbook.accounts.active');
    };
    const ONLY_HERE = lib('kept');
    const both = async (): Promise<void> => {
      const before = openWindow(stays);
      await signIn(before, 'home');
      await signIn(before, 'work');
    };

    it('gives the list to the account in use, and sends what it doesn’t know only once that is changed', async () => {
      await both();
      earlier([LOCAL, lib('w1'), lib('w2'), ONLY_HERE]);
      const one = openWindow(stays);
      await pass(1_400);
      expect([shown(one), onServer('work')]).toEqual([['My Library', 'w1', 'w2', 'kept'], ['My Library', 'w1', 'w2']]);
      moveTo(one, 'home');
      await pass(1_400);
      expect([shown(one), onServer('home')]).toEqual([['My Library', 'h1', 'h2'], ['My Library', 'h1', 'h2']]);
      moveTo(one, 'work');
      await pass(1_400);
      act(() => one.result.current.library.updateLibrary(idOf(one, 'kept'), {name: 'chosen'}));
      await pass(1_400);
      expect([onServer('work'), onServer('home')]).toEqual([['My Library', 'w1', 'w2', 'chosen'], ['My Library', 'h1', 'h2']]);
    });

    it('sends what that version noted as not sent yet, each to its own account', async () => {
      await both();
      earlier([LOCAL, lib('w2'), lib('new')], {work: {sentLibraryIds: ['local', 'id-w1', 'id-w2']}, home: {unsentLibraries: [lib('waiting')]}});
      const one = openWindow(stays);
      await pass(1_400);
      expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w2', 'new'], ['My Library', 'w2', 'new']]);
      expect(onServer('home')).toEqual(['My Library', 'h1', 'h2']);
      moveTo(one, 'home');
      await pass(1_400);
      expect([onServer('home'), shown(one)]).toEqual([['My Library', 'h1', 'h2', 'waiting'], ['My Library', 'h1', 'h2', 'waiting']]);
      expect(onServer('work')).toEqual(['My Library', 'w2', 'new']);
    });

    it('keeps the list on the device and sends nothing if nobody can tell whose it is', async () => {
      await both();
      earlier([LOCAL, lib('w1'), ONLY_HERE], {}, null);
      const one = openWindow(stays);
      await pass(1_400);
      for (const who of PEOPLE) {
        moveTo(one, who);
        await pass(1_400);
        act(() => one.result.current.library.updateLibrary(idOf(one, 'My Library'), {icon: '🎈'}));
        await pass(1_400);
        expect([onServer(who), shown(one)]).toEqual(who === 'work' ? [['My Library', 'w1', 'w2'], ['My Library', 'w1', 'w2']] : [['My Library', 'h1', 'h2'], ['My Library', 'h1', 'h2']]);
      }
      for (let i = 0; i < 2; i++) { act(() => one.result.current.account.signOut()); await pass(50); }
      expect(shown(one)).toContain('kept');
    });

    it('keeps the list of a device where nobody is signed in, and gives it to who signs in', async () => {
      localStorage.setItem('openbook.libraries', JSON.stringify([LOCAL, ONLY_HERE]));
      const one = openWindow(stays);
      expect(shown(one)).toEqual(['My Library', 'kept']);
      await signIn(one, 'work');
      await pass(1_400);
      expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w1', 'w2', 'kept'], ['My Library', 'w1', 'w2', 'kept']]);
    });

    it('gives the list of an account that was signed out to no other one', async () => {
      await both();
      earlier([LOCAL, lib('w1'), lib('kept')], {}, null);
      localStorage.setItem('openbook.accounts', '[]');
      const one = openWindow(stays);
      await pass(50);
      expect(shown(one)).toEqual(['My Library', 'w1', 'kept']);
      await signIn(one, 'home');
      await pass(1_400);
      expect([onServer('home'), shown(one)]).toEqual([['My Library', 'h1', 'h2'], ['My Library', 'h1', 'h2']]);
      await signIn(one, 'work'); // it has w1, so that one is found
      act(() => one.result.current.library.removeLibrary(idOf(one, 'w1')));
      await pass(1_400);
      for (let i = 0; i < 2; i++) { act(() => one.result.current.account.signOut()); await pass(50); }
      expect(shown(one)).not.toContain('w1');
      act(() => one.result.current.library.updateLibrary(idOf(one, 'kept'), {name: 'chosen'}));
      expect(shown(one)).toContain('chosen');
      await signIn(one, 'home'); // now it is the device's own
      await pass(1_400);
      expect([onServer('home'), onServer('work')]).toEqual([['My Library', 'h1', 'h2', 'chosen'], ['My Library', 'w2']]);
    });

    it('goes on where that version ran in between', async () => {
      const before = openWindow(stays);
      await signIn(before, 'work');
      away.add('work');
      second.adds[0](before);
      act(() => void before.result.current.library.addLibrary({name: 'later', serverUrl: 'https://later.example'}));
      await pass(1_400);
      cleanup();
      away.clear();
      // It sent both, then removed one, and was refused before it could send another.
      server.work = {libraries: [LOCAL, lib('w1'), lib('w2'), {...lib('new'), id: 'new-id'}], updatedAt: stamp()};
      const [row] = JSON.parse(localStorage.getItem('openbook.accounts')!) as Array<{libraries: Library[]; unsentLibraries?: Library[]}>;
      server.work.libraries[3] = row.libraries.find(({name}) => name === 'new')!;
      localStorage.setItem('openbook.accounts', JSON.stringify([{...row, unsentLibraries: undefined, sentLibraryIds: server.work.libraries.map(({id}) => id)}]));
      localStorage.setItem('openbook.libraries', JSON.stringify([...server.work.libraries, lib('last')]));
      const one = openWindow(stays);
      await pass(50);
      await pass(1_400);
      expect([onServer('work'), shown(one)]).toEqual([['My Library', 'w1', 'w2', 'new', 'last'], ['My Library', 'w1', 'w2', 'new', 'last']]);
    });

    it('leaves that version the list of the account in use, and what isn’t sent yet', async () => {
      const kept = (): string[] => (JSON.parse(localStorage.getItem('openbook.libraries')!) as Library[]).map((entry) => entry.name);
      const unsent = (who: Who): string[] | undefined => (JSON.parse(localStorage.getItem('openbook.accounts')!) as Array<{email: string; unsentLibraries?: Library[]}>)
        .find(({email}) => email.startsWith(who))?.unsentLibraries?.map((entry) => entry.name);
      const one = openWindow(stays);
      await signIn(one, 'home');
      const two = openWindow(stays);
      await pass(50);
      await signIn(one, 'work');
      expect(kept()).toEqual(['My Library', 'w1', 'w2']);
      away.add('home').add('work');
      act(() => void two.result.current.library.addLibrary({name: 'home-new', serverUrl: 'https://home-new.example'}));
      expect(kept()).toEqual(['My Library', 'w1', 'w2']); // that is another account's
      second.adds[0](one);
      await pass(1_400);
      expect([kept(), unsent('work'), unsent('home')]).toEqual([['My Library', 'w1', 'w2', 'new'], ['new'], ['home-new']]);
      moveTo(one, 'home');
      await pass(50);
      expect(kept()).toEqual(['My Library', 'h1', 'h2', 'home-new']);
      await release();
      act(() => one.result.current.account.syncNow());
      await pass(1_400);
      expect([onServer('home'), unsent('home')]).toEqual([['My Library', 'h1', 'h2', 'home-new'], undefined]);
      for (let i = 0; i < 2; i++) { act(() => one.result.current.account.signOut()); await pass(1_400); }
      expect(kept()).toEqual(shown(one));
    });
  });

  it.each(Array.from({length: WALKS}, (_, i) => i + 1))('any order of events, no. %i', async (seed) => {
    let state = seed * 7919 + (stays ? 1 : 0);
    const pick = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 4294967296) * n); };
    const want: Record<Who, Map<string, string>> = {work: new Map(), home: new Map()}; // address → name
    for (const who of PEOPLE) for (const entry of server[who].libraries) if (entry.serverUrl) want[who].set(entry.serverUrl, entry.name);
    const own = new Map<string, string>();
    const windows = [openWindow(stays), openWindow(stays)];
    await signIn(windows[0], 'home');
    const log: string[] = [];
    /** Whoever signs in where nobody was gets the device's own, also if the window that asked is gone. */
    const asked = [new Set<Who>(), new Set<Who>()];
    const alone = new Set<Who>(); // of those, the ones where nobody was meanwhile
    const settle = (): void => {
      windows.forEach((each, i) => { if (!whoIn(each)) asked[i].forEach((who) => alone.add(who)); });
      const rows = JSON.parse(localStorage.getItem('openbook.accounts') ?? '[]') as Array<{id: string} & LibraryRecord & EarlierNotes>;
      for (const {id, ...row} of rows) {
        const {libraries} = row;
        expect(row.unsentLibraries ?? [], 'what isn’t sent is noted for earlier versions').toEqual(unsentIn(row).added);
        const who = localStorage.getItem(`openbook.account.token.${id}`)?.replace('tok-', '') as Who;
        for (const [url, title] of own) if (alone.has(who) && libraries?.some((entry) => entry.serverUrl === url)) { want[who].set(url, title); own.delete(url); }
      }
      for (const each of windows) {
        const now = whoIn(each);
        if (now) expect(shown(each).filter((title) => title !== 'My Library' && title[0] !== now[0] && !title.startsWith('own')), log.join(', ')).toEqual([]);
      }
    };
    for (let step = 0; step < 14; step++) {
      const nr = pick(2);
      const win = windows[nr];
      const {account, library} = win.result.current;
      const me = whoIn(win);
      const mine = me ? want[me] : own;
      const entries = library.libraries.filter((entry) => entry.serverUrl && !entry.onlyOpen && mine.has(entry.serverUrl) && entry.id !== library.library.id);
      const entry = entries.length > 0 ? entries[pick(entries.length)] : undefined;
      const events: Array<[string, () => void]> = [
        ['add', () => { const name = `${me ?? 'own'}-${step}`; library.addLibrary({name, serverUrl: `https://${name}.example`}); mine.set(`https://${name}.example`, name); }],
        ['wait', () => undefined],
        ['sync', () => account.syncNow()],
        ['slow', () => { const who = PEOPLE[pick(2)]; if (!slow.has(who)) slow.set(who, []); }],
        ['away', () => void away.add(PEOPLE[pick(2)])],
        ['open', () => { const to = library.libraries[pick(library.libraries.length)]; library.selectLibrary(to.id); }],
        ['sign out', () => account.signOut()],
        ['sign in', () => { const who = PEOPLE[pick(2)]; account.submitCode(`tok-${who}`); log.push(who); asked[nr].add(who); if (!me) alone.add(who); }],
        ...account.accounts.filter((row) => row.id !== account.activeAccountId && row.email).map((row): [string, () => void] => [`move to ${row.email}`, () => account.setActiveAccount(row.id)]),
        ...(entry ? [
          ['remove', () => { library.removeLibrary(entry.id); mine.delete(entry.serverUrl!); }],
          ['rename', () => { library.updateLibrary(entry.id, {name: `${entry.name}!`}); mine.set(entry.serverUrl!, `${entry.name}!`); }],
        ] as Array<[string, () => void]> : []),
      ];
      const [name, run] = events[pick(events.length)];
      log.push(`${nr + 1} (${me}): ${name}${entry && /remove|rename/.test(name) ? ` ${entry.name}` : ''}`);
      act(run);
      await pass([0, 50, 400, 1_400][pick(4)]);
      settle();
      if (pick(3) > 0) continue;
      log.push('answers');
      await release();
      settle();
    }
    await release();
    await pass(1_400);
    settle();
    cleanup();
    openAddress(null);
    const last = openWindow(stays);
    await pass(1_400);
    // Each account that is here gets its turn, also one whose sign-in ended in a closed window.
    for (const {id} of last.result.current.account.accounts) {
      act(() => last.result.current.account.setActiveAccount(id));
      await pass(1_400);
    }
    for (const who of [...PEOPLE, ...PEOPLE]) {
      settle();
      if (whoIn(last) === null) for (const [url, title] of own) { want[who].set(url, title); own.delete(url); }
      await signIn(last, who);
      await pass(1_400);
    }
    for (const who of PEOPLE) {
      const got = Object.fromEntries(server[who].libraries.filter((entry) => entry.serverUrl).map((entry) => [entry.serverUrl, entry.name]));
      expect(got, `${who}: ${log.join(', ')}`).toEqual(Object.fromEntries(want[who]));
    }
  });
});

describe.each([['on the web', true], ['on the desktop', false]])('the person’s own libraries with a web address, %s', (_where, stays) => {
  const site = (prefix: string) => ({prefix, host: `${prefix}.book.cloud`});

  it('are on the list of that person, on each device, and of nobody else', async () => {
    ownSites = {work: [site('recipes'), {...site('old'), disabled: true}], home: []};
    const win = openWindow(stays);
    await signIn(win, 'work');
    await pass(3_000);
    expect(shown(win)).toEqual(['My Library', 'w1', 'w2', 'recipes.book.cloud']);
    expect(onServer('work')).toEqual(shown(win));
    await signIn(win, 'home');
    await pass(3_000);
    expect([shown(win), onServer('home')]).toEqual([['My Library', 'h1', 'h2'], ['My Library', 'h1', 'h2']]);
  });

  it('stay removed, also on a device that never had them', async () => {
    ownSites = {work: [site('recipes')]};
    const win = openWindow(stays);
    await signIn(win, 'work');
    await pass(3_000);
    act(() => void win.result.current.library.removeLibrary(idOf(win, 'recipes.book.cloud')));
    await pass(3_000);
    act(() => win.result.current.account.syncNow());
    await pass(3_000);
    expect([shown(win), onServer('work')]).toEqual([['My Library', 'w1', 'w2'], ['My Library', 'w1', 'w2']]);
    cleanup();
    localStorage.clear();
    writeDevice(NOTHING_HERE);
    const other = openWindow(stays);
    await signIn(other, 'work');
    await pass(3_000);
    expect(shown(other)).toEqual(['My Library', 'w1', 'w2']);
  });

  /** With the address removed here, and that known to the account. */
  const withoutRecipes = async (): Promise<Win> => {
    ownSites = {work: [site('recipes')]};
    const win = openWindow(stays);
    await signIn(win, 'work');
    await pass(3_000);
    act(() => void win.result.current.library.removeLibrary(idOf(win, 'recipes.book.cloud')));
    await pass(3_000);
    return win;
  };
  const staysAway = async (win: Win): Promise<void> => {
    for (let i = 0; i < 2; i++) {
      act(() => win.result.current.account.syncNow());
      await pass(3_000);
    }
    expect([shown(win), onServer('work')].flat()).not.toContain('recipes.book.cloud');
    expect(server.work.libraries.flatMap((entry) => entry.ownAddresses ?? [])).toEqual(['recipes']);
  };

  it('stay removed when the entry of this device is removed, too', async () => {
    const win = await withoutRecipes();
    openAddress('https://w1.example');
    await pass(3_000);
    act(() => void win.result.current.library.removeLibrary('local'));
    await pass(3_000);
    await staysAway(win);
  });

  it('stay removed when a version that doesn’t know of them has edited that entry', async () => {
    const win = await withoutRecipes();
    server.work = {libraries: server.work.libraries.map((entry) => (entry.serverUrl === null ? {...LOCAL, name: 'Renamed'} : entry)), updatedAt: stamp()};
    await staysAway(win);
    expect(onServer('work')).toContain('Renamed');
  });

  it('stay removed when an earlier version saves the list it had before', async () => {
    const win = await withoutRecipes();
    server.work = {libraries: [LOCAL, lib('w1'), lib('w2')], updatedAt: stamp()};
    others.work = {};
    await staysAway(win);
  });

  it('are added when the service says so, and the list is there before', async () => {
    let say: () => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/api/sites')) return answer(input, init);
      await new Promise<void>((done) => { say = done; });
      return json(200, {sites: [site('recipes')]});
    }));
    const win = openWindow(stays);
    await signIn(win, 'work');
    expect([shown(win), win.result.current.account.status]).toEqual([['My Library', 'w1', 'w2'], 'connected']);
    say();
    await pass(50);
    expect([shown(win), onServer('work')].map((list) => list[list.length - 1])).toEqual(['recipes.book.cloud', 'recipes.book.cloud']);
  });

  it('come with Undo only for the person who removed them', async () => {
    const win = openWindow(stays);
    await signIn(win, 'home');
    await signIn(win, 'work');
    await pass(3_000);
    let removed: ReturnType<ReturnType<typeof useLibrary>['removeLibrary']>;
    act(() => { removed = win.result.current.library.removeLibrary(idOf(win, 'w1')); });
    await pass(3_000);
    moveTo(win, 'home');
    await pass(3_000);
    act(() => win.result.current.library.restoreLibrary(removed!));
    expect(shown(win)).toEqual(['My Library', 'h1', 'h2']);
    moveTo(win, 'work');
    await pass(3_000);
    act(() => win.result.current.library.restoreLibrary(removed!));
    await pass(3_000);
    expect([shown(win), onServer('work')]).toEqual([['My Library', 'w1', 'w2'], ['My Library', 'w1', 'w2']]);
  });
});
