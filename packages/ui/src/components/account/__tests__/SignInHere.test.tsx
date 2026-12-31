import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {markNetworkViewOnly, type DataClient} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {I18nProvider} from '@/providers';
import SignInHere from '../SignInHere';

const h = vi.hoisted(() => ({account: {} as Record<string, unknown>, refusal: null as string | null, nav: {} as Record<string, unknown>, hud: {settings: {open: false, tab: ''}}}));
vi.mock('@/providers', async (original) => ({
  ...await original<object>(), useAccount: () => h.account, useOptionalAccount: () => h.account, useNavigation: () => h.nav,
  useHud: () => ({setHud: (change: (draft: typeof h.hud) => unknown) => change(h.hud)}),
}));
vi.mock('@/lib/libraryClosed', () => ({useLibraryClosed: () => ({refusal: h.refusal})}));

const answerVisit = vi.fn();
const visits = (server: string, declined = false) => {
  const visit = {server, who: 'https://id.example#mira', declined};
  h.account = {
    visit, answerVisit, activeAccountId: 'a',
    accounts: [{id: 'a', email: 'mira@example.com', personName: 'Mira', subject: visit.who}],
  };
  return visit;
};
const show = async (info: () => Promise<unknown> = async () => ({you: {}}), server = (h.account.visit as {server: string} | null)?.server) => {
  const client = {connectionBaseUrl: server, getInstanceInfo: info} as unknown as DataClient;
  const view = () => <I18nProvider><DataProvider client={client}><SignInHere /></DataProvider></I18nProvider>;
  const {rerender} = render(view());
  await act(async () => undefined);
  return {client, again: () => act(async () => rerender(view()))};
};
const retryInitialLoad = vi.fn();
beforeEach(() => {
  h.refusal = null;
  h.nav = {loading: false, error: null, retryInitialLoad};
  h.hud = {settings: {open: false, tab: ''}};
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('names the person and the server, and says what they risk', async () => {
  const visit = visits('https://books.example');
  await show();
  expect(screen.getByRole('heading').textContent).toBe('Sign in to this library as Mira?');
  const text = screen.getByRole('dialog').textContent;
  expect(text).toContain('books.example');
  expect(text).toContain('Only do this if you trust whoever runs it. While you’re signed in here, they could use your sign-in at your other libraries.');
  expect(text).not.toContain('encrypted');
  fireEvent.click(screen.getByRole('button', {name: 'Sign in'}));
  expect(answerVisit).toHaveBeenCalledExactlyOnceWith(visit, true);
});

it.each([['“Not now”', () => fireEvent.click(screen.getByRole('button', {name: 'Not now'}))], ['Escape', () => fireEvent.keyDown(document.activeElement!, {key: 'Escape'})]])('takes %s for a no', async (_way, leave) => {
  const visit = visits('https://books.example');
  await show();
  leave();
  expect(answerVisit).toHaveBeenCalledExactlyOnceWith(visit, false);
});

it.each([['http://books.example:4319', true], ['http://localhost:4319', false], ['https://books.example', false]])('says whether others could read it on the way (%s)', async (server, readable) => {
  visits(server);
  await show();
  expect(screen.getByRole('dialog').textContent.includes('This address isn’t encrypted, so others on the network could read your sign-in too.')).toBe(readable);
});

it('asks also where the library shows nothing without a sign-in', async () => {
  visits('https://books.example');
  await show(async () => { throw new Error('OpenBook request failed (401 Unauthorized): guest access is disabled on this instance'); });
  expect(screen.queryByRole('dialog')).not.toBeNull();
});

describe.each(['https://books.example', 'http://books.example:4319'])('a library that couldn’t be reached at first (%s)', (server) => {
  const start = async () => {
    visits(server);
    h.nav.error = 'fetch failed';
    const info = vi.fn(async (): Promise<unknown> => ({you: {}})).mockRejectedValueOnce(new TypeError('fetch failed'));
    const {again} = await show(info);
    expect(screen.queryByRole('dialog')).toBeNull();
    return again;
  };

  it('asks once it is loaded again', async () => {
    const again = await start();
    Object.assign(h.nav, {loading: true, error: null});
    await again();
    expect(screen.queryByRole('dialog')).toBeNull();
    h.nav.loading = false;
    await again();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Sign in'}));
    expect(retryInitialLoad).not.toHaveBeenCalled();
  });

  it('asks when the person wants to sign in, and opens it then', async () => {
    const again = await start();
    visits(server); // what `askVisit` does
    await again();
    fireEvent.click(screen.getByRole('button', {name: 'Sign in'}));
    expect(answerVisit).toHaveBeenCalledOnce();
    expect(retryInitialLoad).toHaveBeenCalledOnce();
  });
});

describe('a server that wants an access token first', () => {
  const start = (status = '401 Unauthorized') => show(async () => { throw new Error(`OpenBook request failed (${status}): unauthorized`); });

  it.each(['401 Unauthorized', '401 '])('is told about instead of the question (%s)', async (status) => {
    visits('https://books.example');
    await start(status);
    expect(screen.getByRole('heading').textContent).toBe('This library needs its access token');
    expect(screen.queryByRole('button', {name: 'Sign in'})).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Open settings'}));
    expect(h.hud.settings).toEqual({open: true, tab: 'libraries'});
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(answerVisit).not.toHaveBeenCalled();
  });

  it('and again when the person wants to sign in, but “Not now” is no answer about trust', async () => {
    visits('https://books.example');
    const {again} = await start();
    fireEvent.click(screen.getByRole('button', {name: 'Not now'}));
    await again();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(answerVisit).not.toHaveBeenCalled();
    visits('https://books.example');
    await again();
    expect(screen.queryByRole('dialog')).not.toBeNull();
  });
});

it.each<[string, () => unknown, (() => Promise<unknown>)?]>([
  ['after “Not now”', () => visits('https://books.example', true)],
  ['where nothing answers', () => visits('https://books.example'), async () => { throw new TypeError('fetch failed'); }],
  ['where no library answers', () => visits('https://books.example'), async () => ({})],
  ['where another notice says why nobody gets in', () => { visits('https://books.example'); h.refusal = 'agents'; }],
  ['to somebody who isn’t a visitor', () => { h.account = {visit: null, accounts: [], activeAccountId: null}; }],
])('doesn’t ask %s', async (_when, given, info) => {
  given();
  await show(info);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('doesn’t ask about another library than the one on screen', async () => {
  visits('https://books.example');
  await show(undefined, 'https://other.example');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('doesn’t ask where the library can only be viewed', async () => {
  visits('https://books.example');
  const {client} = await show();
  expect(screen.queryByRole('dialog')).not.toBeNull();
  act(() => markNetworkViewOnly(client));
  expect(screen.queryByRole('dialog')).toBeNull();
});
