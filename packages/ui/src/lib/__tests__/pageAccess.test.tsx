import type {PropsWithChildren} from 'react';
import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {markNetworkViewOnly, setIdentityToken, type DataClient, type InstanceInfo, type MyPageAccess} from '@book.dev/sdk';
import {PlatformCapabilitiesProvider} from '@/providers/PlatformCapabilitiesProvider';
import {personLeft, signInStarts} from '../person';
import {refusedPageWrite, usePageAccess, type WriteAccess} from '../useCanWrite';

let client: DataClient;
vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/data/DataProvider', () => ({useOptionalData: () => client}));

const jws = (sub: string) => `${btoa('{"alg":"EdDSA"}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`;
const signIn = (sub: string) => setIdentityToken(jws(sub));
const signOut = () => { setIdentityToken(null); personLeft(); };
type Role = 'owner' | 'admin' | 'viewer' | null;
const info = (role: Role, sub: string | null = 'somebody'): InstanceInfo => ({
  ownerSubject: 'i#owner', claimed: true, guestAccess: 'read', youRole: role,
  you: sub ? {verifiedVia: 'jws', subject: `i#${sub}`} : {verifiedVia: 'guest'},
}) as unknown as InstanceInfo;

/** A server whose answers about pages come when the test says so. */
function server(library: InstanceInfo | Error, connectionBaseUrl = 'https://books.example') {
  const asked: Array<{page: string; again: boolean; answer: (value: MyPageAccess | null) => Promise<void>; fail: (message: string) => Promise<void>}> = [];
  let changed: (() => void) | undefined;
  const own = {
    asked, connectionBaseUrl, library,
    getInstanceInfo: async () => { if (own.library instanceof Error) throw own.library; return own.library; },
    getMyPageAccess: (page: string, {again = false} = {}) => new Promise<MyPageAccess | null>((resolve, reject) => asked.push({
      page, again, answer: (value) => act(async () => resolve(value)), fail: (message) => act(async () => reject(new Error(message))),
    })),
    subscribeAccess: (listener: () => void) => { changed = listener; return () => { changed = undefined; }; },
    accessChanges: () => act(async () => changed?.()),
    heard: () => changed !== undefined,
  };
  return own as typeof own & DataClient;
}

async function open(page: string | null = 'page', serverControls = false) {
  const seen: WriteAccess[] = [];
  const wrapper = ({children}: PropsWithChildren) => <PlatformCapabilitiesProvider value={serverControls ? {serverControls: {}} as never : {}}>{children}</PlatformCapabilitiesProvider>;
  const view = renderHook(({id}) => {
    const {access, confirmed} = usePageAccess(id);
    if (seen[seen.length - 1] !== access) seen.push(access);
    return {access, confirmed};
  }, {wrapper, initialProps: {id: page}});
  await act(async () => {});
  return {seen, now: () => view.result.current.access, confirmed: () => view.result.current.confirmed, close: view.unmount, go: (id: string) => act(async () => view.rerender({id}))};
}

beforeEach(() => signOut());
afterEach(() => { cleanup(); signOut(); vi.useRealTimers(); });

describe('who may change a page', () => {
  it('is what the server says of this page, not what somebody is in the library', async () => {
    signIn('stranger');
    for (const [role, edit] of [[null, false], [null, true], ['viewer', false], ['viewer', true]] as const) {
      const mine = server(info(role)); client = mine;
      const page = await open();
      await mine.asked[0].answer({edit});
      // It was never offered first and taken away then.
      expect(page.seen, `${role} ${edit}`).toEqual(['waiting', edit ? 'yes' : 'no']);
      page.close();
    }
  });

  it('doesn’t make those wait who may change every page', async () => {
    signIn('owner');
    for (const role of ['owner', 'admin'] as const) {
      const mine = server(info(role)); client = mine;
      const page = await open();
      expect(page.now()).toBe('yes');
      expect(page.confirmed()).toBe(false);
      await mine.asked[0].answer({edit: true});
      expect(page.seen).toEqual(['waiting', 'yes']);
      expect(page.confirmed()).toBe(true);
      page.close();
    }
  });

  it('doesn’t include the owner where the server keeps a page itself', async () => {
    signIn('owner');
    const mine = server(info('owner')); client = mine;
    const page = await open();
    await mine.asked[0].answer({edit: false});
    expect(page.now()).toBe('no');
  });

  it('is asked for each page, and the one from an earlier visit counts until then', async () => {
    signIn('stranger');
    const mine = server(info(null)); client = mine;
    const page = await open('a');
    await mine.asked[0].answer({edit: true});
    await page.go('b');
    expect(page.now()).toBe('waiting');
    await mine.asked[1].answer({edit: false});
    page.seen.length = 0;
    await page.go('a');
    expect(page.seen).toEqual(['yes']);
    expect(mine.asked.map((one) => [one.page, one.again])).toEqual([['a', false], ['b', false], ['a', false]]);
    await mine.asked[2].answer({edit: false});
    expect(page.now()).toBe('no');
    signIn('other');
    await page.go('b');
    await page.go('a');
    expect(page.now()).toBe('waiting'); // that was about somebody else
  });

  it('is nobody for a page that can’t be opened', async () => {
    signIn('stranger');
    const mine = server(info(null)); client = mine;
    const page = await open();
    await mine.asked[0].answer(null);
    expect(page.now()).toBe('no');
  });
});

describe('libraries without that answer', () => {
  it('a library without an owner that lets everybody write', async () => {
    const mine = server({...info(null, null), ownerSubject: null, claimed: false, guestAccess: 'write'}); client = mine;
    expect((await open()).now()).toBe('yes');
  });

  it('the library kept on this device, which is always its user’s', async () => {
    for (const [url, app] of [[undefined, false], ['', true]] as const) {
      const mine = server(new Error('offline')); client = Object.assign(mine, {connectionBaseUrl: url});
      const page = await open('page', app);
      expect(page.seen).toEqual(['yes']);
      page.close();
    }
  });

  it('one that is viewed over the network', async () => {
    signIn('owner');
    const mine = server(info('owner')); client = mine;
    const page = await open();
    await act(async () => markNetworkViewOnly(client));
    expect(page.now()).toBe('no');
    expect(page.confirmed()).toBe(false);
  });

  it('a client that can’t ask goes by the library', async () => {
    signIn('reader');
    client = {connectionBaseUrl: 'https://x', getInstanceInfo: async () => info('viewer')} as unknown as DataClient;
    expect((await open()).seen).toEqual(['waiting', 'no']);
  });
});

describe('while a page is open', () => {
  it('a change of access counts at once, both ways', async () => {
    signIn('stranger');
    const mine = server(info(null)); client = mine;
    const page = await open();
    await mine.asked[0].answer({edit: false});
    await mine.accessChanges();
    await mine.asked[1].answer({edit: true});
    expect(page.now()).toBe('yes');
    await mine.accessChanges();
    expect(page.now()).toBe('yes'); // until there is an answer
    await mine.asked[2].answer({edit: false});
    expect(page.now()).toBe('no');
    page.close();
    expect(mine.heard()).toBe(false);
  });

  it('coming back to the window asks again, but not every time', async () => {
    vi.useFakeTimers();
    signIn('stranger');
    const mine = server(info(null)); client = mine;
    await open();
    await mine.asked[0].answer({edit: true});
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(mine.asked).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
    expect(mine.asked).toHaveLength(2);
    expect(mine.asked[1].again).toBe(true);
  });

  it('a refused save ends it, whatever the server said before', async () => {
    signIn('stranger');
    const mine = server(info(null)); client = mine;
    const page = await open();
    await mine.asked[0].answer({edit: true});
    await act(async () => refusedPageWrite(client, 'page', 'i#somebody-else')); // about who was here before
    expect(page.now()).toBe('yes');
    await act(async () => refusedPageWrite(client, 'page', 'i#stranger'));
    expect(page.now()).toBe('no');
    expect(mine.asked).toHaveLength(1); // or it would go back and forth
    await mine.accessChanges();
    await mine.asked[1].answer({edit: true});
    expect(page.now()).toBe('yes');
  });

  it('follows who is signed in', async () => {
    const mine = server(info(null, null)); client = mine;
    const page = await open();
    await mine.asked[0].answer({edit: false});
    expect(page.now()).toBe('no');
    mine.library = info(null, 'friend');
    await act(async () => signIn('friend'));
    await mine.asked[1].answer({edit: true});
    expect(page.now()).toBe('yes');
    await act(async () => setIdentityToken(null)); // away for a moment
    expect(page.now()).toBe('yes');
    mine.library = info(null, null);
    await act(async () => signOut());
    expect(page.now()).not.toBe('yes');
    await mine.asked[mine.asked.length - 1].answer({edit: false});
    expect(page.now()).toBe('no');
  });

  it('a page opened while the sign-in is renewed goes by who they are, not by what a visitor may do', async () => {
    signIn('owner');
    const mine = server(info('owner')); client = mine;
    const page = await open('a');
    await mine.asked[0].answer({edit: true});
    await act(async () => setIdentityToken(null));
    page.seen.length = 0;
    await page.go('b');
    await page.go('a');
    expect(page.seen).toEqual(['yes']);
    expect(mine.asked).toHaveLength(1); // the server would answer about a visitor
    await act(async () => signIn('owner'));
    expect(mine.asked.map((one) => one.page)).toEqual(['a', 'a']);
    await mine.asked[1].answer({edit: true});
    mine.library = info(null, null);
    await act(async () => signOut());
    expect(page.now()).not.toBe('yes');
  });

  it('somebody with one page keeps it while their sign-in is renewed, and others don’t open up', async () => {
    signIn('friend');
    const mine = server(info(null, 'friend')); client = mine;
    const page = await open('a');
    await mine.asked[0].answer({edit: true});
    await page.go('b');
    await mine.asked[1].answer({edit: false});
    await act(async () => setIdentityToken(null));
    expect(page.now()).toBe('no');
    await page.go('a');
    expect(page.now()).toBe('yes');
    await page.go('c');
    expect(page.now()).toBe('waiting');
    expect(mine.asked).toHaveLength(2);
  });

  it.each([
    ['somebody else signed in', () => signIn('bo'), info('viewer', 'bo')],
    ['a sign-out', () => signOut(), info(null, null)],
  ])('a page opened again after %s doesn’t start with what was said to the person before', async (_, change, library) => {
    for (const role of [null, 'owner'] as const) {
      signIn('ann');
      const mine = server(info(role, 'ann')); client = mine;
      const before = await open();
      await mine.asked[0].answer({edit: true});
      expect([before.now(), before.confirmed()]).toEqual(['yes', true]);
      before.close();
      mine.library = library;
      await act(async () => change());
      const page = await open();
      expect(page.confirmed()).toBe(false);
      await mine.asked[1].answer({edit: false});
      expect(page.seen).toEqual(['waiting', 'no']); // every value it had, not only the last
      page.close();
      await act(async () => signOut());
    }
  });

  it('what everybody may do still counts for whoever signs in while the page is closed', async () => {
    const mine = server(info(null, null)); client = mine;
    const before = await open();
    await mine.asked[0].answer({edit: true});
    before.close();
    await act(async () => signIn('bo'));
    const page = await open();
    expect(page.seen).toEqual(['yes']);
  });

  it('a refusal doesn’t hide that access came back at the same time', async () => {
    signIn('stranger');
    const mine = server(info(null)); client = mine;
    const page = await open();
    await mine.asked[0].answer({edit: true});
    await mine.accessChanges();
    await act(async () => refusedPageWrite(client, 'page', 'i#stranger'));
    await mine.asked[1].answer({edit: true}); // from before the refusal
    expect(page.now()).toBe('no');
    await mine.asked[2].answer({edit: true});
    expect(page.now()).toBe('yes');
  });

  it('says nothing against somebody whose sign-in is on its way', async () => {
    const ready = signInStarts();
    const mine = server(info(null, null)); client = mine;
    const page = await open();
    await mine.asked[0].answer({edit: false});
    expect(page.now()).toBe('waiting');
    await act(async () => { signIn('friend'); ready(); });
    await mine.asked[1].answer({edit: true});
    expect(page.seen).toEqual(['waiting', 'yes']);
  });
});

describe('without an answer', () => {
  it('waits and asks again, and doesn’t offer editing', async () => {
    vi.useFakeTimers();
    signIn('stranger');
    const mine = server(info(null)); client = mine;
    const page = await open();
    await mine.asked[0].fail('Failed to fetch');
    expect(page.now()).toBe('waiting');
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    await mine.asked[1].answer({edit: true});
    expect(page.seen).toEqual(['waiting', 'yes']);
  });

  it('keeps the one it had when the server goes away', async () => {
    signIn('stranger');
    const mine = server(info(null)); client = mine;
    const page = await open();
    await mine.asked[0].answer({edit: true});
    await mine.accessChanges();
    await mine.asked[1].fail('Failed to fetch');
    expect(page.seen).toEqual(['waiting', 'yes']);
  });

  it('can’t be edited where nobody gets in without a sign-in', async () => {
    const mine = server(new Error('OpenBook request failed (401 Unauthorized)')); client = mine;
    const page = await open();
    await mine.asked[0].fail('OpenBook request failed (401 Unauthorized)');
    expect(page.now()).toBe('no');
  });
});
