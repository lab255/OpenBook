import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import DocumentArea from '../DocumentArea';

const nav = vi.hoisted(() => ({panes: [{id: 'primary', pageId: 'home'}], asVisitor: true, loading: false, error: null as string | null}));
const account = vi.hoisted(() => ({current: null as Record<string, unknown> | null}));
vi.mock('@/providers', () => ({
  useNavigation: () => nav,
  useOptionalAccount: () => account.current,
  useTranslation: () => ({t: (key: string) => key}),
}));
vi.mock('@/data/DataProvider', () => ({useOptionalData: () => ({connectionBaseUrl: 'https://books.example/'})}));
vi.mock('@/providers/LibraryProvider', () => ({
  useLibrary: () => ({library: {name: 'Books', serverUrl: 'https://books.example'}}),
  libraryHostLabel: (url: string) => new URL(url).host,
}));
vi.mock('@/screens', () => ({
  PaneDocument: ({pageId}: {pageId: string}) => <div>Page {pageId}</div>,
  HomeScreen: () => <div>Home screen</div>,
  TrashScreen: () => <div>Trash screen</div>,
}));

const signIn = vi.fn(), syncNow = vi.fn();
const using = (over: object) => { account.current = {accounts: [{id: 'a', needsSignIn: false}], activeAccountId: 'a', token: 'key', signInPending: false, signIn, syncNow, ...over}; };
afterEach(() => { cleanup(); signIn.mockClear(); syncNow.mockClear(); Object.assign(nav, {asVisitor: true, error: null, panes: [{id: 'primary', pageId: 'home'}]}); });

it('says that it waits for the sign-in, where, and that the page opens then', () => {
  using({});
  render(<DocumentArea />);
  expect(screen.getByRole('status').textContent).toContain('signInWait.titlesignInWait.textbooks.example');
  expect(screen.queryByText('Home screen')).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'account.reauth.reconnect'}));
  expect(syncNow).toHaveBeenCalledOnce();
});

it.each([['was refused', {accounts: [{id: 'a', needsSignIn: true}]}], ['has no key', {token: null}]])('says that they are signed out, and offers to sign in again, when the account %s', (_what, over) => {
  using(over);
  render(<DocumentArea />);
  expect(screen.getByRole('status').textContent).toContain('signInWait.outTitlesignInWait.outTextbooks.example');
  fireEvent.click(screen.getByRole('button', {name: 'account.reauth.again'}));
  expect(signIn).toHaveBeenCalledOnce();
});

it('says that they aren’t signed in here, and asks again, while they are a visitor', () => {
  const askVisit = vi.fn();
  using({visit: {server: 'https://books.example', who: 'a', declined: true}, askVisit});
  render(<DocumentArea />);
  expect(screen.getByRole('status').textContent).toContain('signInHere.titlesignInHere.textbooks.example');
  fireEvent.click(screen.getByRole('button', {name: 'signInHere.signIn'}));
  expect(askVisit).toHaveBeenCalledOnce();
});

it('but not while they are one in another library', () => {
  using({visit: {server: 'https://other.example', who: 'a', declined: true}});
  render(<DocumentArea />);
  expect(screen.getByRole('status').textContent).toContain('signInWait.title');
  expect(screen.getByRole('status').textContent).not.toContain('other.example');
});

it('leaves every other page alone, and the start page once nobody is waited for', () => {
  using({});
  nav.panes = [{id: 'primary', pageId: 'open-to-all'}];
  const view = render(<DocumentArea />);
  expect(screen.getByText('Page open-to-all')).toBeTruthy();
  Object.assign(nav, {asVisitor: false, panes: [{id: 'primary', pageId: 'home'}]});
  view.rerender(<DocumentArea />);
  expect(screen.getByText('Home screen')).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
});

it('a library that can’t be reached says so instead', () => {
  using({});
  nav.error = 'Failed to fetch';
  render(<DocumentArea />);
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.queryByText('signInWait.title')).toBeNull();
});
