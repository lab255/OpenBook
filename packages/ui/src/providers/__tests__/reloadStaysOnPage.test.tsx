import {act, cleanup, render} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {setIdentityToken, type DataClient, type PageMeta} from '@book.dev/sdk';
import {DataProvider} from '@/data/DataProvider';
import {accountIsHere, opensSignedIn, personLeft, signInStarts} from '@/lib/person';
import {NavigationProvider, useNavigation, type NavigationContextValue} from '../NavigationProvider';

const jws = (sub: string) => `${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`;
let signedIn = false;
const signIn = () => { signedIn = true; setIdentityToken(jws('mira')); };
const wait = (ms = 1) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** Mira's library. Others see only the pages in `open`. */
function library({open = [] as string[], refuses = false, own = false, info = {guestAccess: 'read', ownerSubject: 'i#mira', you: {verifiedVia: 'guest'}} as object} = {}) {
  const seen = () => signedIn || own ? ['first', 'trip', 'notes'] : open;
  const check = () => { if (refuses && !signedIn) throw new Error('OpenBook request failed (401 Unauthorized)'); };
  return {
    connectionBaseUrl: own ? undefined : 'https://books.example',
    listPages: vi.fn(async () => { check(); return seen().map((id) => ({id, name: id})) as unknown as PageMeta[]; }),
    getPage: vi.fn(async (id: string) => { check(); return seen().includes(id) ? {id} : null; }),
    getInstanceInfo: vi.fn(async () => info),
    subscribePages: () => () => undefined,
  } as unknown as DataClient;
}

let nav: NavigationContextValue;
/** Every page that was open, in order. */
let opened: string[];
function Probe() {
  nav = useNavigation();
  if (nav.primaryPageId && opened[opened.length - 1] !== nav.primaryPageId) opened.push(nav.primaryPageId);
  return null;
}
const start = (client: DataClient) => { render(<DataProvider client={client}><NavigationProvider><Probe /></NavigationProvider></DataProvider>); return wait(); };
const at = (address: string) => window.history.replaceState(null, '', address);
const address = () => new URLSearchParams(window.location.search);

let ready: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear(); sessionStorage.clear();
  opened = []; signedIn = false;
  opensSignedIn(); ready = signInStarts();
});
afterEach(() => { ready(); cleanup(); setIdentityToken(null); personLeft(); vi.useRealTimers(); });

it.each([['shows strangers nothing', false], ['refuses them', true]])('a reload lands on the page it was on, also when the sign-in arrives late: a library that %s', async (_what, refuses) => {
  at('/?page=trip&split=notes&view=board');
  const client = library({refuses});
  await start(client);
  await wait(3_000);
  expect(nav.loading).toBe(true);
  expect(nav.error).toBeNull();
  await act(async () => { signIn(); ready(); });
  await wait();
  expect(opened).toEqual(['trip']);
  expect(nav.pages.map(({id}) => id)).toEqual(['first', 'trip', 'notes']);
  expect(nav.asVisitor).toBe(false);
  expect([...address()]).toEqual(expect.arrayContaining([['page', 'trip'], ['split', 'notes'], ['view', 'board']]));
});

it('and on the last page when the address names none', async () => {
  at('/');
  localStorage.setItem('openbook.currentPageId', 'notes');
  await start(library());
  await act(async () => { signIn(); ready(); });
  await wait();
  expect(opened).toEqual(['notes']);
});

it('drops an answer to the question of before the sign-in', async () => {
  at('/?page=trip');
  const client = library();
  let release!: () => void;
  vi.mocked(client.listPages).mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve([]); }));
  await start(client);
  await act(async () => { signIn(); ready(); release(); });
  await wait();
  expect(client.listPages).toHaveBeenCalledTimes(2);
  expect(opened).toEqual(['trip']);
});

it('doesn’t wait for a page that everybody can open', async () => {
  at('/?page=trip');
  await start(library({open: ['trip']}));
  expect(opened).toEqual(['trip']);
});

it('nor in the library kept on this device', async () => {
  at('/?page=trip');
  await start(library({own: true}));
  expect(opened).toEqual(['trip']);
});

it('there also when the page is gone', async () => {
  at('/?page=gone');
  await start(library({own: true}));
  expect(opened).toEqual(['first']);
});

it('shows the start page after ten seconds, keeps the address, and opens the page when the sign-in arrives after all', async () => {
  at('/?page=trip&view=board');
  await start(library());
  await wait(9_900);
  expect(opened).toEqual([]);
  await wait(300);
  expect(opened).toEqual(['home']);
  expect(nav.asVisitor).toBe(true);
  expect([...address()]).toEqual(expect.arrayContaining([['page', 'trip'], ['view', 'board']]));
  await act(async () => { signIn(); ready(); });
  await wait();
  expect(opened).toEqual(['home', 'trip']);
  expect(nav.asVisitor).toBe(false);
  expect(address().get('view')).toBe('board');
});

it('keeps the address and the last page when the sign-in doesn’t work', async () => {
  at('/?page=trip');
  localStorage.setItem('openbook.currentPageId', 'trip');
  await start(library());
  await act(async () => { ready(); });
  await wait();
  expect(opened).toEqual(['home']);
  expect(address().get('page')).toBe('trip');
  expect(localStorage.getItem('openbook.currentPageId')).toBe('trip');
});

it('goes on as usual once nobody is expected any more', async () => {
  at('/?page=trip');
  await start(library());
  await act(async () => { ready(); });
  await wait();
  expect(nav.asVisitor).toBe(true);
  const {identityUnavailable} = await import('@/lib/person');
  await act(async () => { identityUnavailable(); });
  await wait();
  expect(nav.asVisitor).toBe(false);
  expect(opened).toEqual(['home']);
  // somebody signing in makes the app expect them again
  await act(async () => { signIn(); });
});

it('waits in the same way for a library that lets nobody in without a sign-in, and takes one that comes late', async () => {
  at('/?page=trip');
  await start(library({refuses: true}));
  await wait(10_200);
  expect(nav.error).toBeNull();
  expect(nav.asVisitor).toBe(true);
  await act(async () => { signIn(); ready(); });
  await wait();
  expect(opened).toEqual(['home', 'trip']);
});

it.each([
  ['knows the owner without a sign-in', {you: {verifiedVia: 'local'}}],
  ['lets everybody write', {you: {verifiedVia: 'guest'}, ownerSubject: null, guestAccess: 'write'}],
  ['takes no sign-ins in this network', {you: {verifiedVia: 'guest'}, networkViewOnly: true}],
])('never waits in a library that %s', async (_what, info) => {
  at('/?page=gone');
  await start(library({info}));
  await act(async () => { ready(); });
  await wait();
  expect(nav.asVisitor).toBe(false);
  expect(opened).toEqual(['home']);
});

it('says that a library can’t be reached instead of waiting for a sign-in', async () => {
  at('/?page=trip');
  const client = library();
  vi.mocked(client.listPages).mockRejectedValue(new TypeError('Failed to fetch'));
  await start(client);
  await act(async () => { ready(); });
  await wait();
  expect(nav.error).toBe('Failed to fetch');
  expect(nav.asVisitor).toBe(false);
});

it('says when the pages can’t be read once the sign-in is there, and keeps the address', async () => {
  at('/?page=trip');
  const client = library();
  await start(client);
  await act(async () => { ready(); });
  await wait();
  vi.mocked(client.listPages).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () => { signIn(); });
  await wait();
  expect(nav.error).toBe('Failed to fetch');
  expect(address().get('page')).toBe('trip');
  await act(async () => { nav.retryInitialLoad(); });
  await wait();
  expect(nav.error).toBeNull();
  expect(opened).toEqual(['home', 'trip']);
});

it('and reads them again by itself behind a page that somebody opened meanwhile', async () => {
  at('/?page=trip');
  const client = library({open: ['first']});
  await start(client);
  await act(async () => { ready(); });
  await wait();
  await act(async () => { nav.selectPage('first'); });
  vi.mocked(client.listPages).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () => { signIn(); });
  await wait();
  expect(nav.error).toBeNull();
  expect(nav.pages).toHaveLength(1);
  await wait(4_100);
  expect(nav.pages).toHaveLength(3);
  expect(nav.asVisitor).toBe(false);
  expect(opened).toEqual(['home', 'first']);
});

it('waits no longer than that for a library that doesn’t say whom it knows', async () => {
  at('/?page=trip');
  const client = library();
  vi.mocked(client.getInstanceInfo).mockReturnValue(new Promise(() => {}));
  await start(client);
  await act(async () => { ready(); });
  await wait(5_100);
  expect(nav.asVisitor).toBe(true);
});

it('stops waiting when the last account is signed out', async () => {
  at('/?page=trip');
  await start(library({open: ['first']}));
  await act(async () => { ready(); });
  await wait();
  expect(nav.asVisitor).toBe(true);
  await act(async () => { accountIsHere(false); });
  await wait();
  expect(nav.asVisitor).toBe(false);
  expect(opened).toEqual(['home', 'first']);
});

it('and says why when the library lets nobody in then', async () => {
  at('/?page=trip');
  await start(library({refuses: true}));
  await act(async () => { ready(); });
  await wait();
  await act(async () => { accountIsHere(false); });
  await wait();
  expect(nav.asVisitor).toBe(false);
  expect(nav.error).toContain('401');
});

it('leaves what somebody opened meanwhile', async () => {
  at('/?page=trip');
  await start(library({open: ['first']}));
  await act(async () => { ready(); });
  await wait();
  await act(async () => { nav.selectPage('first'); });
  await wait();
  const tab = nav.activeTabId;
  await act(async () => { signIn(); });
  await wait();
  expect(nav.activeTabId).toBe(tab);
  expect(opened).toEqual(['home', 'first']);
  expect(nav.pages).toHaveLength(3);
});
