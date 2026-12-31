import React from 'react';
import {describe, it, expect, beforeEach, afterEach, vi} from 'vitest';
import {renderHook, act, waitFor, cleanup} from '@testing-library/react';

// The signed-out-flip resume lifecycle (P1-6) is the unit under test: arm on a
// signed-out flip, auto-complete THE attempt that armed it (exactly one claim,
// via the single launch-effect dial), and drop the intent when the attempt is
// cancelled/failed or times out — so a later unrelated sign-in never trips an
// unconsented, irreversible claim.

// Shared mutable account state + spies, hoisted so the vi.mock factories can close
// over them (vi.mock is hoisted above imports).
const h = vi.hoisted(() => ({
  account: {
    connected: false,
    token: null as string | null,
    accountUrl: 'https://account.example',
    status: 'disconnected' as string,
    signInPending: false,
    activeAccountId: null as string | null,
    accounts: [] as Array<{id: string; email: string; subject: string; accountUrl: string; needsSignIn: boolean; identityOnly: boolean}>,
    // Mirror the real AccountProvider.signIn(): it synchronously moves status to
    // 'connecting' (same React batch as the flip), so the resume guard never sees a
    // terminal 'disconnected' while the attempt is genuinely in flight.
    signIn: vi.fn(() => {
      h.account.status = 'connecting';
    }),
    identityHere: {ask: async () => null, kept: () => null, remint: vi.fn(async () => null), made: 0},
    onLeave: (listener: (id: string, removed: boolean) => void) => {
      h.leaving.add(listener);
      return () => void h.leaving.delete(listener);
    },
  },
  leaving: new Set<(id: string, removed: boolean) => void>(),
  claimSpy: vi.fn(async () => ({status: 'claimed'}) as {status: 'claimed'}),
  bindSpy: vi.fn(async () => ({status: 'bound'}) as {status: 'bound'}),
  unbindSpy: vi.fn(async () => ({status: 'relaxed'}) as {status: 'relaxed'}),
  reconcileSpy: vi.fn(),
  clientCtor: vi.fn(),
  clientStart: vi.fn(),
  clientStop: vi.fn(),
  /** The account default; the load effect reads this once online. */
  readVisibility: vi.fn(async (): Promise<string> => 'restricted'),
  setVisibility: vi.fn<(to: string) => Promise<unknown>>(async () => undefined),
  clientCallbacks: {} as {localFetchImpl?: (input: string, init?: RequestInit) => Promise<Response>; onStatus?: (s: string) => void; onDialError?: (error: unknown) => void; onHost?: (host: string) => void},
  showToastSpy: vi.fn(),
  setHud: vi.fn(),
  data: {setInstancePolicy: vi.fn(), getInstanceInfo: vi.fn()},
  /** The library's own switch for its web address, as the server keeps it. */
  library: {off: false, signIn: false, turn: 0, writes: [] as boolean[], fails: 0},
  platform: {} as object, // one object, as the app gives it
  localFetch: vi.fn(async (_input: string, init?: RequestInit) => {
    if (h.library.fails > 0) {
      h.library.fails -= 1;
      throw new Error('ipc connect failed');
    }
    if (init?.method === 'PUT') {
      const {webAddressOff, webAddressSignIn, webAddressSignInTurn} = JSON.parse(String(init.body)) as {webAddressOff?: boolean; webAddressSignIn?: boolean; webAddressSignInTurn?: string};
      if (webAddressSignIn === false && h.library.signIn && webAddressSignInTurn !== `${h.library.turn}`) return new Response('{}', {status: 409});
      if (webAddressSignIn) h.library.turn += 1;
      h.library.signIn = webAddressSignIn ?? h.library.signIn;
      if (webAddressOff !== undefined) h.library.writes.push(h.library.off = webAddressOff);
    }
    return new Response(JSON.stringify({webAddressOff: h.library.off, webAddressSignIn: h.library.signIn, ...(h.library.signIn && {webAddressSignInTurn: `${h.library.turn}`}), ownerSubject: null, claimed: false}));
  }),
}));

Object.assign(h, {platform: {forwarding: {keyStore: {load: async () => null}, localFetch: h.localFetch}}});

vi.mock('../AccountProvider', () => ({useAccount: () => h.account}));
vi.mock('../PlatformCapabilitiesProvider', () => ({
  usePlatformCapabilities: () => h.platform,
}));
vi.mock('@/data/DataProvider', () => ({
  useData: () => h.data,
}));
vi.mock('../forwardingAudience', () => ({
  ensureClaimedForForwarding: h.claimSpy,
  reconcileForwardingAudience: h.reconcileSpy,
}));
vi.mock('@book.dev/sdk', () => ({
  API: {instance: '/api/instance'},
  setForwardingAudience: vi.fn(),
  CLIENT_HEADER: 'X-OpenBook-Client',
  getIdentityCredential: () => ({jws: null, guestName: null}),
  onIdentityChange: () => () => undefined,
  ForwardingApiError: class extends Error {
    constructor(
      public readonly path: string,
      public readonly status: number,
    ) {
      super(`${path} → ${status}`);
    }
  },
  SiteReattachError: class extends Error {
    readonly retryable: boolean;
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
      this.retryable = code === 'unreachable';
    }
  },
  ForwardingClient: class {
    onStatus?: (s: string) => void;
    constructor(opts: {onStatus?: (s: string) => void; onDialError?: (error: unknown) => void; onHost?: (host: string) => void}) {
      this.onStatus = opts.onStatus;
      h.clientCallbacks = opts;
      h.clientCtor();
    }
    async start() {
      return h.clientStart(this.onStatus);
    }
    async getSiteVisibility() {
      return h.readVisibility();
    }
    setSiteVisibility(v: string) {
      return h.setVisibility(v);
    }
    stop() {
      h.clientStop();
    }
  },
}));
vi.mock('@/components/ui/toast', () => ({showToast: h.showToastSpy}));
vi.mock('@/lib/pageActions', () => ({setShareLinkOrigin: vi.fn()}));
vi.mock('../HudProvider', () => ({useHud: () => ({setHud: h.setHud})}));

import {ForwardingApiError, SiteReattachError} from '@book.dev/sdk';
import {list as listErrors} from '@/lib/errorLog';
import {classifyForwardingError, ForwardingProvider, useForwarding} from '../ForwardingProvider';

const signedIn = (id: string) => ({id, email: `${id}@example.com`, subject: `issuer#${id}`, accountUrl: 'https://account.example', needsSignIn: false, identityOnly: false});
beforeEach(() => { h.account.accounts = ['a1', 'a2'].map(signedIn); });

const wrapper = ({children}: {children: React.ReactNode}) => <ForwardingProvider>{children}</ForwardingProvider>;

describe('classifyForwardingError', () => {
  it.each([
    [new Error('ipc connect failed: Connection refused'), 'ipc'],
    [new ForwardingApiError('/api/sites', 401), 'auth'],
    [new Error('keychain item is locked'), 'auth'],
    [new SiteReattachError('unreachable', 'account unavailable'), 'network'],
    [new SiteReattachError('wrong-account', 'this saved address belongs to a different account — switch to that account, or reset the saved address to publish a new one here'), 'auth'],
    [new ForwardingApiError('/api/sites/attach-ticket', 503), 'network'],
    [new TypeError('fetch failed'), 'network'],
    [new SiteReattachError('rejected', 'reattach was refused (/api/sites/reattach → 401 (bad signature)) — your address is kept'), 'unknown'],
  ] as const)('classifies %s as %s', (error, expected) => {
    expect(classifyForwardingError(error)).toBe(expected);
  });
});

/** Flip the fake account to a connected/signed-in state. */
function signIn(token = 'tok', status = 'connected'): void {
  h.account.activeAccountId ??= 'a1';
  h.account.connected = true;
  h.account.token = token;
  h.account.status = status;
}

beforeEach(() => {
  localStorage.clear();
  h.library.off = false;
  h.library.signIn = false;
  h.library.writes = [];
  h.library.fails = 0;
  h.account.connected = false;
  h.account.token = null;
  h.account.signInPending = false;
  h.account.activeAccountId = null;
  h.account.status = 'disconnected';
  h.account.signIn.mockClear();
  h.claimSpy.mockClear();
  h.bindSpy.mockClear();
  h.unbindSpy.mockReset();
  h.unbindSpy.mockResolvedValue({status: 'relaxed'});
  h.reconcileSpy.mockReset();
  h.reconcileSpy.mockImplementation(async (host, state) => {
    if (state.hasPendingUnbind()) {
      const outcome = await h.unbindSpy() as {status: 'relaxed'} | {status: 'held'; code: 'unbindHeld'; reason: string};
      if (outcome.status === 'held') return outcome;
      state.clearPendingUnbind();
      if (!state.isEnabled()) return outcome;
    }
    if (host && state.isEnabled()) return h.bindSpy();
    return {status: 'idle'};
  });
  h.clientCtor.mockClear();
  h.clientStart.mockReset();
  h.clientStart.mockImplementation(async (onStatus?: (s: string) => void) => {
    onStatus?.('online');
    return {host: 'abc.book.cloud'};
  });
  h.clientStop.mockClear();
  h.clientCallbacks = {};
  h.showToastSpy.mockClear();
  h.setHud.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ForwardingProvider — signed-out flip resume (P1-6)', () => {
  it('arms the resume intent and does not claim until sign-in completes', async () => {
    const {result} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => {
      await result.current.enable();
    });

    // The flip started sign-in and armed the intent — but claimed nothing yet.
    expect(h.account.signIn).toHaveBeenCalledTimes(1);
    expect(result.current.signInPending).toBe(true);
    expect(h.claimSpy).not.toHaveBeenCalled();
  });

  it('asks after signing in whether what was agreed to still holds', async () => {
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});
    const stillSo = vi.fn(async () => false);
    await act(async () => result.current.enable(undefined, stillSo));
    expect(stillSo).not.toHaveBeenCalled();
    await act(async () => {
      signIn();
      rerender();
    });
    expect(stillSo).toHaveBeenCalledTimes(1);
    expect(result.current.enabled).toBe(false);
    expect(h.claimSpy).not.toHaveBeenCalled();
    stillSo.mockResolvedValue(true);
    await act(async () => result.current.enable(undefined, stillSo));
    expect(stillSo).toHaveBeenCalledTimes(2);
    expect(result.current.enabled).toBe(true);
  });

  it('auto-completes THE attempt exactly once (single dial, one claim) and toasts', async () => {
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => {
      await result.current.enable();
    });
    expect(result.current.signInPending).toBe(true);

    // The user finishes signing in; the provider should resume on its own.
    await act(async () => {
      signIn();
      rerender();
    });

    await waitFor(() => expect(h.claimSpy).toHaveBeenCalledTimes(1));
    // Exactly one ForwardingClient opened — the launch effect is the sole dial point,
    // so disable() can always stop it, and the startingRef guard blocks a double.
    expect(h.clientCtor).toHaveBeenCalledTimes(1);
    expect(result.current.signInPending).toBe(false);
    await waitFor(() =>
      expect(h.showToastSpy).toHaveBeenCalledWith(expect.objectContaining({message: expect.stringContaining('abc.book.cloud')})),
    );
  });

  it('clears the intent when the sign-in attempt fails, and never claims on a later connect', async () => {
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => {
      await result.current.enable();
    });
    expect(result.current.signInPending).toBe(true);

    // The attempt errors out (still not connected) — the intent must drop.
    await act(async () => {
      h.account.status = 'error';
      rerender();
    });
    await waitFor(() => expect(result.current.signInPending).toBe(false));

    // A LATER, unrelated sign-in connects — it must NOT resume the abandoned flip.
    await act(async () => {
      signIn();
      rerender();
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(h.claimSpy).not.toHaveBeenCalled();
    expect(h.clientCtor).not.toHaveBeenCalled();
  });

  it('keeps the intent while the sign-in waits, also when the account could not be reached before', async () => {
    h.account.token = 'old-key';
    h.account.status = 'error'; // not connected: the service was unreachable
    h.account.signIn.mockImplementationOnce(() => {
      h.account.signInPending = true; // the status stays as it is
    });
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});
    await act(async () => {
      await result.current.enable();
      rerender();
    });
    expect(result.current.signInPending).toBe(true);
    await act(async () => {
      h.account.signInPending = false;
      signIn();
      rerender();
    });
    await waitFor(() => expect(h.clientCtor).toHaveBeenCalledTimes(1));
    expect(result.current.enabled).toBe(true);
  });

  it('drops the intent when that sign-in ends without an account', async () => {
    h.account.token = 'old-key';
    h.account.status = 'error';
    h.account.signIn.mockImplementationOnce(() => {
      h.account.signInPending = true;
    });
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});
    await act(async () => {
      await result.current.enable();
      rerender();
    });
    await act(async () => {
      h.account.signInPending = false;
      rerender();
    });
    expect(result.current.signInPending).toBe(false);
    expect(h.claimSpy).not.toHaveBeenCalled();
  });

  it('reopens the connection with the new key of the same account, and only then', async () => {
    signIn();
    h.account.activeAccountId = 'a1';
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});
    await act(async () => {
      await result.current.enable();
    });
    await waitFor(() => expect(h.clientCtor).toHaveBeenCalledTimes(1));
    await act(async () => {
      h.account.activeAccountId = 'a2';
      h.account.token = 'another account';
      rerender();
    });
    expect(h.clientStop).not.toHaveBeenCalled();
    await act(async () => {
      h.account.activeAccountId = 'a1';
      h.account.token = 'new-key';
      rerender();
    });
    await waitFor(() => expect(h.clientCtor).toHaveBeenCalledTimes(2));
    expect(h.clientStop).toHaveBeenCalledTimes(1);
  });

  it('clears the intent after the TTL backstop (popup-abandon: status stuck connecting)', async () => {
    vi.useFakeTimers();
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => {
      await result.current.enable();
    });
    expect(result.current.signInPending).toBe(true);

    // Sign-in never completes; status sticks at 'connecting'.
    act(() => {
      h.account.status = 'connecting';
      rerender();
    });
    act(() => {
      vi.advanceTimersByTime(3 * 60 * 1000 + 1);
    });
    expect(result.current.signInPending).toBe(false);
    expect(h.claimSpy).not.toHaveBeenCalled();
  });

  it('claims exactly once on a direct signed-in flip (double-start guard)', async () => {
    signIn(); // already connected before the flip
    const {result} = renderHook(() => useForwarding(), {wrapper});

    // enable() records intent and the launch effect owns the sole dial, while the
    // startingRef guard still protects effect re-entry during the async claim.
    await act(async () => {
      await result.current.enable();
    });

    await waitFor(() => expect(h.claimSpy).toHaveBeenCalledTimes(1));
    expect(h.clientCtor).toHaveBeenCalledTimes(1);
    expect(result.current.signInPending).toBe(false);
  });
});

describe('ForwardingProvider — who the address lets in', () => {
  const online = async () => {
    signIn();
    const view = renderHook(() => useForwarding(), {wrapper});
    await act(async () => { await view.result.current.enable(); });
    await waitFor(() => expect(view.result.current.publishedHost).toBe('abc.book.cloud'));
    return view;
  };

  it('reports the setting once it is read', async () => {
    const {result} = await online();
    await waitFor(() => expect(result.current.siteVisibility).toBe('restricted'));
    expect(result.current.siteVisibilityUnread).toBe(false);
  });

  it('says that it couldn’t be read, until it is set', async () => {
    h.readVisibility.mockRejectedValueOnce(new Error('unavailable'));
    const {result} = await online();
    await waitFor(() => expect(result.current.siteVisibilityUnread).toBe(true));
    expect(result.current.siteVisibility).toBeNull();
    h.readVisibility.mockResolvedValue('public');
    await act(async () => { expect(await result.current.setSiteVisibility('public')).toBe('public'); });
    expect(result.current.siteVisibilityUnread).toBe(false);
    expect(result.current.siteVisibility).toBe('public');
  });

  it('believes what the account says after a change, not that it was asked for one', async () => {
    h.readVisibility.mockResolvedValue('published');
    const {result} = await online();
    await waitFor(() => expect(result.current.siteVisibility).toBe('published'));
    // The request says it worked, and it didn't.
    await act(async () => { expect(await result.current.setSiteVisibility('public')).toBe('published'); });
    expect(result.current.siteVisibility).toBe('published');
    // The answer got lost, and it did work.
    h.setVisibility.mockRejectedValueOnce(new Error('away'));
    h.readVisibility.mockResolvedValue('public');
    await act(async () => { expect(await result.current.setSiteVisibility('public')).toBe('public'); });
    expect(result.current.siteVisibility).toBe('public');
    // Nobody can tell.
    h.readVisibility.mockRejectedValue(new Error('away'));
    await act(async () => { expect(await result.current.setSiteVisibility('published')).toBeUndefined(); });
    expect(result.current.siteVisibilityUnread).toBe(true);
    expect(result.current.siteVisibilityBusy).toBe(false);
  });

  it('counts only the last of several reads, for whoever asked', async () => {
    h.readVisibility.mockResolvedValue('published');
    const {result} = await online();
    await waitFor(() => expect(result.current.siteVisibility).toBe('published'));
    let late: (to: string) => void = () => {};
    h.readVisibility.mockReturnValueOnce(new Promise<string>((done) => {late = done;}) as never).mockResolvedValueOnce('restricted');
    await act(async () => {
      const first = result.current.readSiteVisibility!();
      expect(await result.current.readSiteVisibility!()).toBe('restricted');
      late('published');
      expect(await first).toBe('restricted');
    });
    expect(result.current.siteVisibility).toBe('restricted');
    expect(result.current.siteVisibilityUnread).toBe(false);
  });

  it('says what a change did also when something else reads at the same moment', async () => {
    h.readVisibility.mockResolvedValue('published');
    const {result} = await online();
    await waitFor(() => expect(result.current.siteVisibility).toBe('published'));
    h.readVisibility.mockClear();
    let answer: (to: string) => void = () => {};
    h.readVisibility.mockReturnValueOnce(new Promise<string>((done) => {answer = done;}) as never).mockResolvedValue('restricted');
    await act(async () => {
      const change = result.current.setSiteVisibility('restricted');
      await vi.waitFor(() => expect(h.readVisibility).toHaveBeenCalledTimes(1));
      const other = result.current.readSiteVisibility!();
      answer('restricted');
      expect(await change).toBe('restricted');
      expect(await other).toBe('restricted');
    });
  });
});

describe('ForwardingProvider — everyone signs in at the web address', () => {
  /** The account's service, which can be away. */
  const service = {scope: 'published', away: false};
  /** What was asked of whom, with what each had at that moment. */
  let order: string[] = [];
  const libraryAnswers = h.localFetch.getMockImplementation()!;
  const reach = () => { if (service.away) throw new Error('away'); };
  beforeEach(() => {
    Object.assign(service, {scope: 'published', away: false});
    order = [];
    h.readVisibility.mockReset().mockImplementation(async () => { reach(); return service.scope; });
    h.setVisibility.mockReset().mockImplementation(async (to) => {
      order.push(`service ${to}, library ${h.library.signIn ? 'signs in' : 'open'}`);
      reach();
      service.scope = to;
    });
  });
  afterEach(() => {
    h.localFetch.mockImplementation(libraryAnswers);
    h.readVisibility.mockReset().mockImplementation(async () => 'restricted');
    h.setVisibility.mockReset().mockImplementation(async () => undefined);
  });
  const online = async (is: string) => {
    signIn();
    const view = renderHook(() => useForwarding(), {wrapper});
    await act(async () => { await view.result.current.enable(); });
    await waitFor(() => expect(view.result.current.siteVisibility).toBe(is));
    return view;
  };
  const change = async (view: Awaited<ReturnType<typeof online>>, to: 'restricted' | 'published') => {
    let now: string | undefined;
    await act(async () => { now = await view.result.current.setSiteVisibility(to); });
    return now;
  };

  it('closes the library first, and opens it last', async () => {
    const view = await online('published');
    expect(h.library.signIn).toBe(false);
    expect(await change(view, 'restricted')).toBe('restricted');
    expect(h.library.signIn).toBe(true);
    expect(await change(view, 'published')).toBe('published');
    expect(h.library.signIn).toBe(false);
    expect(order).toEqual(['service restricted, library signs in', 'service published, library signs in']);
  });

  it('holds for visitors as soon as it is said, behind a service that answers from a copy up to two minutes old', async () => {
    // It passes people on by what it last read, and never says how old that is.
    let now = 0;
    let copy = {scope: 'published', until: 120_000};
    const visitorGetsIn = () => {
      if (now >= copy.until) copy = {scope: service.scope, until: now + 120_000};
      return copy.scope === 'published' && !h.library.signIn;
    };
    const view = await online('published');
    expect(visitorGetsIn()).toBe(true);
    expect(await change(view, 'restricted')).toBe('restricted');
    for (now of [0, 60_000, 119_999, 120_000, 240_000]) expect([now, visitorGetsIn()]).toEqual([now, false]);
    // Opening is the other way round: nobody gets in before it is said.
    expect(visitorGetsIn()).toBe(false);
    await change(view, 'published');
    now = 360_000;
    expect(visitorGetsIn()).toBe(true);
  });

  it('keeps the library closed if the service can’t be reached, and takes that for closed', async () => {
    const view = await online('published');
    service.away = true;
    expect(await change(view, 'restricted')).toBe('restricted');
    expect(h.library.signIn).toBe(true);
    expect([view.result.current.siteVisibilityUnread, view.result.current.siteVisibilityBehind]).toEqual([false, 'unread']);
    // Nor does it open while nobody can tell whether the service does.
    expect(await change(view, 'published')).toBe('restricted');
    expect(h.library.signIn).toBe(true);
    // The service never heard of it. That opens nothing.
    service.away = false;
    await act(async () => { expect(await view.result.current.readSiteVisibility!()).toBe('restricted'); });
    expect([service.scope, h.library.signIn]).toEqual(['published', true]);
    expect(view.result.current.siteVisibilityBehind).toBe('open');
    expect(await change(view, 'restricted')).toBe('restricted');
    expect([service.scope, view.result.current.siteVisibilityBehind]).toEqual(['restricted', null]);
  });

  describe('in two windows', () => {
    const PUBLISH = 'published';
    /** The first window opens, and what it asks of `where` hangs until the second has closed. */
    const race = async (hang: (until: Promise<void>) => void, was = 'restricted') => {
      service.scope = was;
      const [first, second] = [await online(was), await online(was)];
      let go!: () => void;
      hang(new Promise<void>((resolve) => {go = resolve;}));
      let opening!: Promise<string | undefined>;
      await act(async () => {
        opening = first.result.current.setSiteVisibility(PUBLISH);
        await new Promise((r) => setTimeout(r));
      });
      expect(await change(second, 'restricted')).toBe(was);
      await act(async () => {
        go();
        expect(await opening).toBe(was);
      });
      expect([service.scope, h.library.signIn]).toEqual([was, true]);
      expect([first, second].map((one) => [one.result.current.siteVisibility, one.result.current.siteVisibilityBehind])).toEqual([[was, null], [was, null]]);
    };

    it.each(['restricted', 'members'])('drops an older “open” whose request reaches the service, set to %s, only after the newer “close”', (was) => race((until) => {
      const set = h.setVisibility.getMockImplementation()!;
      h.setVisibility.mockImplementation(async (to) => {
        if (to === PUBLISH) await until;
        return set(to);
      });
    }, was));

    it('drops one that reaches the library only then', () => race((until) => {
      const answers = h.localFetch.getMockImplementation()!;
      h.localFetch.mockImplementation(async (input, init) => {
        if (String(init?.body).includes('"webAddressSignIn":false')) await until;
        return answers(input, init);
      });
    }));

    it('drops one that can’t tell whether the service opened', () => race((until) => {
      const set = h.setVisibility.getMockImplementation()!;
      h.setVisibility.mockImplementation(async (to) => {
        if (to === PUBLISH) {
          await until;
          h.readVisibility.mockImplementationOnce(async () => {throw new Error('away');});
        }
        return set(to);
      });
    }));
  });

  it('says what holds, but not what opening would do, while the service doesn’t answer', async () => {
    service.scope = 'members';
    const view = await online('members');
    service.away = true;
    const read = (toOpen?: boolean) => act(async () => view.result.current.readSiteVisibility!(toOpen));
    expect(await read()).toBe('restricted');
    expect(await read(true)).toBeUndefined();
    expect([view.result.current.siteVisibility, view.result.current.siteVisibilityBehind]).toEqual(['restricted', 'unread']);
    // Trying again leaves an address alone that lets fewer people through.
    service.away = false;
    expect(await change(view, 'restricted')).toBe('members');
    expect(await read(true)).toBe('members');
    expect(service.scope).toBe('members');
    expect(view.result.current.siteVisibilityBehind).toBeNull();
  });

  it('doesn’t open the library when the service says that it stays closed', async () => {
    service.scope = 'restricted';
    const view = await online('restricted');
    h.setVisibility.mockImplementation(async () => undefined); // says yes, and does nothing
    expect(await change(view, 'published')).toBe('restricted');
    expect(h.library.signIn).toBe(true);
  });

  it('leaves an address alone that lets fewer people through', async () => {
    service.scope = 'members';
    const view = await online('members');
    expect(await change(view, 'restricted')).toBe('members');
    expect([order, h.library.signIn]).toEqual([[], true]);
  });

  it.each(['restricted', 'members', 'authenticated'])('brings a library in line that is behind an address set to %s', async (scope) => {
    service.scope = scope;
    const view = await online(scope);
    expect(h.library.signIn).toBe(true);
    expect(view.result.current.siteVisibilityUnread).toBe(false);
  });

  it('doesn’t call it closed while the library doesn’t say so', async () => {
    const view = await online('published');
    const answers = h.localFetch.getMockImplementation()!;
    // An older one takes the change, and does nothing.
    h.localFetch.mockImplementation(async () => new Response(JSON.stringify({webAddressOff: false})));
    expect(await change(view, 'restricted')).toBeUndefined();
    expect(view.result.current.siteVisibilityUnread).toBe(true);
    expect(service.scope).toBe('restricted'); // the service was still told
    // One that doesn't answer.
    h.localFetch.mockImplementation(async () => { throw new Error('ipc connect failed'); });
    await act(async () => { expect(await view.result.current.readSiteVisibility!()).toBeUndefined(); });
    service.scope = 'published';
    await act(async () => { expect(await view.result.current.readSiteVisibility!()).toBeUndefined(); });
    h.localFetch.mockImplementation(answers);
    await act(async () => { expect(await view.result.current.readSiteVisibility!()).toBe('published'); });
  });
});

describe('ForwardingProvider — retrying launch failures (TUN-1)', () => {
  it('retries a retryable failure after 2s and reaches online without another enable', async () => {
    vi.useFakeTimers();
    signIn();
    h.clientStart
      .mockRejectedValueOnce(new SiteReattachError('unreachable', 'account temporarily unavailable'))
      .mockImplementationOnce(async (onStatus?: (s: string) => void) => {
        onStatus?.('online');
        return {host: 'abc.book.cloud'};
      });
    const {result} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => result.current.enable());
    expect(result.current.status).toBe('offline');
    expect(result.current.retryPending).toBe(true);
    expect(h.clientStart).toHaveBeenCalledTimes(1);

    await act(async () => vi.advanceTimersByTimeAsync(1_999));
    expect(h.clientStart).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));

    expect(h.clientStart).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('online');
    expect(result.current.error).toBeNull();
    expect(listErrors()[0]).toMatchObject({subsystem: 'forwarding', code: 'unreachable'});
  });

  it('doubles launch backoff and caps every later delay at five minutes', async () => {
    vi.useFakeTimers();
    signIn();
    h.clientStart.mockRejectedValue(new ForwardingApiError('/api/sites/attach-ticket', 503));
    const {result} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => result.current.enable());
    const delays = [2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 300_000, 300_000];
    for (const [index, delay] of delays.entries()) {
      await act(async () => vi.advanceTimersByTimeAsync(delay - 1));
      expect(h.clientStart).toHaveBeenCalledTimes(index + 1);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(h.clientStart).toHaveBeenCalledTimes(index + 2);
    }
  });

  it('leaves a non-retryable refusal terminal', async () => {
    vi.useFakeTimers();
    signIn();
    h.clientStart.mockRejectedValue(new SiteReattachError('wrong-account', 'use the account that owns this address'));
    const {result} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => result.current.enable());
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60 * 1000));

    expect(h.clientStart).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('offline');
    expect(result.current.error).toContain('owns this address');
    expect(result.current.retryPending).toBe(false);
  });

  it('does not arm a retry for a plain Error classified by its network string', async () => {
    vi.useFakeTimers();
    signIn();
    h.clientStart.mockRejectedValue(new Error('network connection reset'));
    const {result} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => result.current.enable());
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60 * 1000));

    expect(h.clientStart).toHaveBeenCalledTimes(1);
    expect(result.current.errorClass).toBe('network');
    expect(result.current.retryPending).toBe(false);
  });

  it('disable cancels a pending launch retry', async () => {
    vi.useFakeTimers();
    signIn();
    h.clientStart.mockRejectedValue(new TypeError('fetch failed'));
    const {result} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => result.current.enable());
    await act(async () => {
      result.current.disable();
      await Promise.resolve();
    });
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60 * 1000));

    expect(h.clientStart).toHaveBeenCalledTimes(1);
    expect(result.current.enabled).toBe(false);
  });
});

describe('ForwardingProvider — stalled dial diagnostics (TUN-3)', () => {
  it('debounces a 403 stall toast, exposes its code, logs it, and clears the error on recovery', async () => {
    signIn();
    h.clientStart.mockImplementationOnce(async (onStatus?: (s: string) => void) => {
      onStatus?.('connecting');
      return {host: 'abc.book.cloud'};
    });
    const {result} = renderHook(() => useForwarding(), {wrapper});
    await act(async () => result.current.enable());
    const forbidden = new ForwardingApiError('/api/sites/attach-ticket', 403);

    act(() => {
      h.clientCallbacks.onDialError?.(forbidden);
      h.clientCallbacks.onStatus?.('reconnecting');
    });
    expect(result.current.error).toBeNull();
    expect(h.showToastSpy).not.toHaveBeenCalled(); // one transient blip stays quiet

    act(() => {
      h.clientCallbacks.onDialError?.(forbidden);
      h.clientCallbacks.onStatus?.('stalled');
    });
    expect(result.current.status).toBe('stalled');
    expect(result.current.retryPending).toBe(true);
    expect(result.current.error).toContain('403');
    expect(h.showToastSpy).toHaveBeenCalledTimes(1);
    const toast = h.showToastSpy.mock.calls[0][0];
    expect(toast).toMatchObject({
      message: 'The web address can’t reconnect. Nobody can open your library there right now.',
      actionLabel: 'Open Access',
      durationMs: 15_000,
    });
    expect(toast.message).not.toContain('403');
    expect(listErrors()[0]).toMatchObject({subsystem: 'forwarding', code: '403'});

    act(() => toast.onAction?.());
    const openSettings = h.setHud.mock.calls[0][0];
    const draft = {settings: {open: false, tab: 'general', section: 'stale'}};
    openSettings(draft);
    expect(draft.settings).toEqual({open: true, tab: 'access', section: null});

    act(() => {
      h.clientCallbacks.onDialError?.(forbidden);
      h.clientCallbacks.onStatus?.('stalled');
    });
    expect(h.showToastSpy).toHaveBeenCalledTimes(1); // no toast storm within one outage

    act(() => h.clientCallbacks.onStatus?.('online'));
    expect(result.current.status).toBe('online');
    expect(result.current.error).toBeNull();
  });
});

describe('ForwardingProvider — claim refusal intent (TUN-4)', () => {
  it('keeps persisted enable intent and auto-attaches when a boot-time refusal clears', async () => {
    vi.useFakeTimers();
    localStorage.setItem('openbook.forwarding.enabled', '1');
    signIn();
    h.claimSpy.mockResolvedValueOnce({
      status: 'refused',
      code: 'unverified',
      reason: 'identity is not ready yet',
    } as never);
    const {result} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(h.claimSpy).toHaveBeenCalledTimes(1);
    expect(h.clientCtor).not.toHaveBeenCalled();
    expect(result.current.enabled).toBe(true);
    expect(localStorage.getItem('openbook.forwarding.enabled')).toBe('1');
    expect(result.current.claimRefusal).toBe('unverified');

    // The account/instance becomes claim-ready before the scheduled retry; the
    // mock's normal `claimed` result now succeeds without another user action.
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(h.claimSpy).toHaveBeenCalledTimes(2);
    expect(h.clientCtor).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('online');
    expect(result.current.claimRefusal).toBeNull();
    expect(localStorage.getItem('openbook.forwarding.enabled')).toBe('1');
  });

  it('clears a boot refusal across sign-out so signing back in can attach', async () => {
    vi.useFakeTimers();
    localStorage.setItem('openbook.forwarding.enabled', '1');
    signIn();
    h.claimSpy.mockResolvedValueOnce({
      status: 'refused',
      code: 'unverified',
      reason: 'identity is not ready yet',
    } as never);
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(result.current.claimRefusal).toBe('unverified');
    expect(h.clientCtor).not.toHaveBeenCalled();

    await act(async () => {
      h.account.connected = false;
      h.account.token = null;
      h.account.status = 'disconnected';
      rerender();
    });
    expect(result.current.claimRefusal).toBeNull();

    await act(async () => {
      signIn('fresh-token');
      rerender();
    });
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(h.clientCtor).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('online');
  });
});

describe('ForwardingProvider — durable unpublish (IPC-3)', () => {
  const pendingKey = 'openbook.forwarding.pendingUnbind:https%3A%2F%2Faccount.example';

  it('persists a held detach, retries on reconnect, and clears the notice and intent', async () => {
    signIn();
    h.unbindSpy
      .mockResolvedValueOnce({status: 'held', code: 'unbindHeld', reason: 'ipc unavailable'} as never)
      .mockResolvedValueOnce({status: 'relaxed'});
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});

    act(() => result.current.disable());
    await waitFor(() => expect(result.current.audienceNotice?.code).toBe('unbindHeld'));
    expect(result.current.enabled).toBe(false);
    expect(localStorage.getItem(pendingKey)).not.toBeNull();

    await act(async () => {
      h.account.connected = false;
      h.account.token = null;
      rerender();
    });
    await act(async () => {
      signIn('recovered-token');
      rerender();
    });
    await waitFor(() => expect(localStorage.getItem(pendingKey)).toBeNull());
    expect(result.current.audienceNotice).toBeNull();
    expect(h.unbindSpy).toHaveBeenCalledTimes(2);
  });

  it('re-enable cancels a pending detach and proceeds to bind', async () => {
    localStorage.setItem(pendingKey, 'abc.book.cloud');
    const foreignPendingKey = 'openbook.forwarding.pendingUnbind:https%3A%2F%2Fforeign.example';
    localStorage.setItem(foreignPendingKey, '1');
    const {result, rerender} = renderHook(() => useForwarding(), {wrapper});

    await act(async () => result.current.enable());
    await act(async () => {
      signIn();
      rerender();
    });
    await waitFor(() => expect(h.clientStart).toHaveBeenCalled());
    act(() => h.clientCallbacks.onHost?.('abc.book.cloud'));
    await waitFor(() => expect(h.reconcileSpy).toHaveBeenCalledWith('abc.book.cloud', expect.anything(), expect.anything()));
    expect(h.bindSpy).toHaveBeenCalled();
    expect(localStorage.getItem(pendingKey)).toBeNull();
    expect(localStorage.getItem(foreignPendingKey)).toBeNull();
    expect(h.unbindSpy).not.toHaveBeenCalled();
    expect(result.current.enabled).toBe(true);
  });
});

describe('ForwardingProvider — signing out takes the library off the web', () => {
  const online = async (onStatus?: (s: string) => void) => {
    onStatus?.('online');
    return {host: 'abc.book.cloud'};
  };
  /** The app with account `a1` signed in and its library on the web. */
  async function shared() {
    h.clientStart.mockImplementation(online);
    h.account.activeAccountId = 'a1';
    signIn('key-a1');
    const view = renderHook(() => useForwarding(), {wrapper});
    await act(async () => view.result.current.enable());
    await waitFor(() => expect(view.result.current.publishedHost).toBe('abc.book.cloud'));
    h.clientStop.mockClear();
    h.clientCtor.mockClear();
    return view;
  }
  type View = Awaited<ReturnType<typeof shared>>;
  /** What the account provider does when `id` leaves; `next` is the account used after it. */
  const leave = (view: View, id: string, removed = false, next: string | null = null) => act(async () => {
    for (const listener of h.leaving) listener(id, removed);
    view.rerender(); // it counts as signed in until its key is deleted
    await new Promise<void>((done) => queueMicrotask(done));
    h.account.accounts = h.account.accounts.filter((account) => account.id !== id);
    h.account.activeAccountId = next;
    h.account.token = next && `key-${next}`;
    h.account.connected = next !== null;
    h.account.status = next ? 'connected' : 'disconnected';
    view.rerender();
  });
  const use = (view: View, id: string) => act(async () => {
    if (!h.account.accounts.some((account) => account.id === id)) h.account.accounts = [...h.account.accounts, signedIn(id)];
    h.account.activeAccountId = id;
    signIn(`key-${id}`);
    view.rerender();
  });

  it('closes the connection in the same step, and turns the library’s own switch off', async () => {
    const view = await shared();
    expect(view.result.current.leavesWeb?.('a1')).toBe(true);
    act(() => {
      for (const listener of h.leaving) listener('a1', false);
      expect(h.clientStop).toHaveBeenCalledTimes(1); // nothing is waited for first
    });
    await leave(view, 'a1');
    await waitFor(() => expect(h.library.off).toBe(true));
    expect(view.result.current).toMatchObject({
      enabled: true, publishedHost: null, waitsFor: {reason: 'signIn', account: 'a1@example.com', id: null},
    });
    expect(h.clientCtor).not.toHaveBeenCalled();
  });

  it('never goes on under the account used next, and comes back with the one that left', async () => {
    const view = await shared();
    await leave(view, 'a1', false, 'a2');
    await waitFor(() => expect(h.library.off).toBe(true));
    expect(view.result.current).toMatchObject({enabled: true, status: 'offline', waitsFor: {reason: 'signIn', account: 'a1@example.com'}});
    expect(h.clientCtor).not.toHaveBeenCalled();

    await use(view, 'a1');
    await waitFor(() => expect(view.result.current.publishedHost).toBe('abc.book.cloud'));
    expect(h.library.off).toBe(false);
    expect(h.clientCtor).toHaveBeenCalledTimes(1);
    expect(h.showToastSpy).toHaveBeenCalledTimes(1);
  });

  it('also when the app was closed in between', async () => {
    const view = await shared();
    await leave(view, 'a1');
    await waitFor(() => expect(h.library.off).toBe(true));
    view.unmount();
    const again = renderHook(() => useForwarding(), {wrapper});
    expect(again.result.current).toMatchObject({enabled: true, waitsFor: {account: 'a1@example.com'}});
    await use(again as View, 'a1');
    await waitFor(() => expect(h.library.off).toBe(false));
    expect(again.result.current.enabled).toBe(true);
  });

  it('goes by the account of the address, not by the one in use', async () => {
    const view = await shared();
    await use(view, 'a2');
    expect(view.result.current.leavesWeb?.('a2')).toBe(false);
    await leave(view, 'a2', false, 'a1');
    expect(h.clientStop).not.toHaveBeenCalled();
    await use(view, 'a2');
    await leave(view, 'a1', false, 'a2');
    expect(h.clientStop).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(h.library.off).toBe(true));
  });

  it('holds while the connection is still being set up', async () => {
    h.clientStart.mockImplementation(online);
    h.account.activeAccountId = 'a1';
    signIn('key-a1');
    let claimed!: () => void;
    h.claimSpy.mockImplementationOnce(() => new Promise((resolve) => { claimed = () => resolve({status: 'claimed'}); }));
    const view = renderHook(() => useForwarding(), {wrapper});
    await act(async () => view.result.current.enable());
    await leave(view, 'a1');
    await act(async () => claimed());
    await waitFor(() => expect(h.library.off).toBe(true));
    expect(h.clientCtor).not.toHaveBeenCalled();
  });

  it('tries the library’s switch again until it holds', async () => {
    const view = await shared();
    vi.useFakeTimers();
    h.library.fails = 2;
    await leave(view, 'a1');
    expect(h.library.off).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(6_000));
    expect(h.library.off).toBe(true);
  });

  it.each([500, 503])('comes back once the library answers its switch again (%i)', async (status) => {
    const view = await shared();
    await leave(view, 'a1');
    await waitFor(() => expect(h.library.off).toBe(true));
    vi.useFakeTimers();
    h.localFetch.mockImplementationOnce(async () => new Response('{}', {status}));
    await use(view, 'a1');
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(h.library.off).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(h.library.off).toBe(false);
    expect(view.result.current).toMatchObject({publishedHost: 'abc.book.cloud', error: null});
  });

  it('comes back when the account was signed in again before anybody saw it gone', async () => {
    const view = await shared();
    await act(async () => { for (const listener of h.leaving) listener('a1', false); });
    await waitFor(() => expect(h.library.off).toBe(true));
    view.rerender();
    expect(h.clientCtor).not.toHaveBeenCalled(); // still the old key
    await act(async () => { h.account.token = 'key-new'; view.rerender(); });
    await waitFor(() => expect(view.result.current.publishedHost).toBe('abc.book.cloud'));
    expect(h.library.off).toBe(false);
  });

  it('ends up on when it is turned off and on in one go', async () => {
    const view = await shared();
    await act(async () => {
      view.result.current.disable();
      await view.result.current.enable();
    });
    await waitFor(() => expect(view.result.current.publishedHost).toBe('abc.book.cloud'));
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(h.library.off).toBe(false);
    expect(h.clientCtor).toHaveBeenCalledTimes(1);
  });

  it('stays off after the switch was turned off while signed out', async () => {
    const view = await shared();
    await leave(view, 'a1');
    act(() => view.result.current.disable());
    expect(view.result.current).toMatchObject({enabled: false, waitsFor: null});
    await use(view, 'a1');
    expect(h.clientCtor).not.toHaveBeenCalled();
  });

  it('keeps no name of an account that was removed', async () => {
    const view = await shared();
    await leave(view, 'a1', true);
    expect(view.result.current.waitsFor).toEqual({reason: 'signIn', account: null, id: null});
    expect(JSON.stringify({...localStorage})).not.toContain('a1@example.com');
  });

  it('ends with a stop in another window, whether this one heard of it or not', async () => {
    await shared();
    const {localFetchImpl} = h.clientCallbacks;
    expect((await localFetchImpl!('/api/pages')).status).toBe(200);
    h.localFetch.mockClear();
    // Turned off there, and on again for another account, before this window noticed.
    localStorage.setItem('openbook.forwarding.stopped', 'elsewhere');
    await act(async () => { expect((await localFetchImpl!('/api/pages')).status).toBe(503); });
    expect(h.localFetch.mock.calls.map(([path]) => path)).not.toContain('/api/pages');
    expect(h.clientStop).toHaveBeenCalledTimes(1);
    // It is on again there, so this window starts anew.
    await waitFor(() => expect(h.clientCtor).toHaveBeenCalledTimes(1));
  });

  it('hears of a stop in another window, and doesn’t undo it with the key it still has', async () => {
    const view = await shared();
    localStorage.setItem('openbook.forwarding.signedOut', 'a1');
    act(() => void window.dispatchEvent(new StorageEvent('storage', {key: 'openbook.forwarding.stopped', newValue: 'elsewhere'})));
    expect(h.clientStop).toHaveBeenCalledTimes(1);
    expect(view.result.current).toMatchObject({enabled: true, status: 'offline', waitsFor: {reason: 'signIn'}});
    await act(async () => view.result.current.enable()); // "try again" isn't a sign-in either
    expect(h.clientCtor).not.toHaveBeenCalled();
    // Signed in again over there: this window can go on too.
    localStorage.removeItem('openbook.forwarding.signedOut');
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', {key: 'openbook.forwarding.signedOut'})));
    await waitFor(() => expect(view.result.current.publishedHost).toBe('abc.book.cloud'));
  });

  it('does not start again what another window turned off', async () => {
    vi.useFakeTimers();
    h.account.activeAccountId = 'a1';
    signIn('key-a1');
    h.clientStart.mockRejectedValue(new TypeError('fetch failed'));
    const view = renderHook(() => useForwarding(), {wrapper});
    await act(async () => view.result.current.enable());
    expect(h.clientStart).toHaveBeenCalledTimes(1);
    localStorage.setItem('openbook.forwarding.enabled', '0');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(h.clientStart).toHaveBeenCalledTimes(1);
    expect(view.result.current.enabled).toBe(false);
  });
});
