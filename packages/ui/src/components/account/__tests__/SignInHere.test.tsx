import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {markNetworkViewOnly, type DataClient} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {I18nProvider} from '@/providers';
import SignInHere from '../SignInHere';

const h = vi.hoisted(() => ({account: {} as Record<string, unknown>, refusal: null as string | null}));
vi.mock('@/providers', async (original) => ({...await original<object>(), useAccount: () => h.account}));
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
const show = async (info: () => Promise<unknown> = async () => ({you: {}})) => {
  const client = {connectionBaseUrl: 'https://books.example', getInstanceInfo: info} as unknown as DataClient;
  const view = <I18nProvider><DataProvider client={client}><SignInHere /></DataProvider></I18nProvider>;
  const {rerender} = render(view);
  await act(async () => undefined);
  return {client, again: () => rerender(view)};
};
beforeEach(() => { h.refusal = null; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('names the person and the server, and says what they risk', async () => {
  const visit = visits('https://books.example');
  await show();
  expect(screen.getByRole('heading').textContent).toBe('Sign in to this library as Mira?');
  const text = screen.getByRole('dialog').textContent;
  expect(text).toContain('books.example');
  expect(text).toContain('Only do this if you trust whoever runs it. They could use your sign-in at your other libraries for a short time.');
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
  await show(async () => { throw new Error('instance info failed: 401'); });
  expect(screen.queryByRole('dialog')).not.toBeNull();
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

it('doesn’t ask where the library can only be viewed', async () => {
  visits('https://books.example');
  const {client} = await show();
  expect(screen.queryByRole('dialog')).not.toBeNull();
  act(() => markNetworkViewOnly(client));
  expect(screen.queryByRole('dialog')).toBeNull();
});
