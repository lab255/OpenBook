import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {DataClient} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import ProfileMenu from '../ProfileMenu';
import {I18nProvider, PlatformCapabilitiesProvider, type PlatformCapabilities} from '@/providers';

const h = vi.hoisted(() => ({
  account: {} as Record<string, unknown>,
  profile: {name: '', displayName: '', avatar: '', avatarImage: '', bio: ''},
  confirm: vi.fn(),
  setHud: vi.fn(),
}));
vi.mock('@/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/providers')>()),
  useAccount: () => h.account,
  useOptionalAccount: () => h.account,
  useConfirm: () => h.confirm,
  usePreferences: () => ({preferences: {profile: h.profile}}),
  useHud: () => ({hud: {}, setHud: h.setHud}),
  useTheme: () => ({mode: 'system', setMode: () => {}}),
  useSelfIdentity: () => {
    const accounts = h.account.accounts as Array<{id: string; personName: string | null; email: string}>;
    const active = accounts.find((account) => account.id === h.account.activeAccountId);
    const name = h.profile.displayName || active?.personName || active?.email || '';
    return {name, profile: {...h.profile, name}, source: h.profile.displayName ? 'profile' : active ? 'account' : null, seed: active?.email};
  },
}));

const account = (id: string, more: object = {}) =>
  ({id, name: id, email: `${id}@example.com`, personName: 'Mira Voss', accountUrl: 'https://account.example', status: 'connected', identityOnly: false, subject: null, needsSignIn: false, ...more});
const show = (platform: PlatformCapabilities = {}) => render(
  <I18nProvider><PlatformCapabilitiesProvider value={platform}><DataProvider client={{connectionBaseUrl: 'https://books.example'} as DataClient}><ProfileMenu /></DataProvider></PlatformCapabilitiesProvider></I18nProvider>,
);
const foot = (): HTMLElement => document.querySelector<HTMLElement>('[data-profile-menu]')!;
const open = (): HTMLElement => {
  fireEvent.keyDown(foot(), {key: 'Enter'});
  return screen.getByRole('menu');
};

describe('ProfileMenu', () => {
  it('lets a visitor sign in to the open library, and says that they aren’t yet', async () => {
    const askVisit = vi.fn();
    h.account = {accounts: [account('mira')], activeAccountId: 'mira', visit: {server: 'https://books.example', who: 'x', declined: true}, askVisit};
    show();
    expect(foot().textContent).toContain('Not signed in here · mira@example.com');
    fireEvent.click(within(open()).getByRole('menuitem', {name: 'Sign in to this library…'}));
    await waitFor(() => expect(askVisit).toHaveBeenCalledOnce());
  });

  it('says nothing about being a visitor in another library', () => {
    h.account = {accounts: [account('mira')], activeAccountId: 'mira', visit: {server: 'https://other.example', who: 'x', declined: true}};
    show();
    expect(foot().textContent).not.toContain('Not signed in here');
    expect(within(open()).queryByRole('menuitem', {name: 'Sign in to this library…'})).toBeNull();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    h.profile = {name: '', displayName: '', avatar: '', avatarImage: '', bio: ''};
    h.account = {
      accounts: [account('home'), account('work')], activeAccountId: 'home', signInPending: false,
      setActiveAccount: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), removeAccount: vi.fn(),
    };
  });

  it('calls a person without an account "You", and says where', () => {
    Object.assign(h.account, {accounts: [], activeAccountId: null});
    show();
    expect(foot().textContent).toBe('You, in this browser');
    expect(foot().querySelector('[data-avatar-kind="none"]')).toBeTruthy();
    const menu = open();
    expect(within(menu).getByRole('menuitem', {name: 'Sign in'})).toBeTruthy();
    expect(within(menu).queryByText(/Sign out/)).toBeNull();
  });

  it('keeps a name the person chose, with where they are under it', () => {
    Object.assign(h.account, {accounts: [], activeAccountId: null});
    h.profile.displayName = 'ada';
    show({account: {redirectUri: 'openbook://auth-callback'}});
    expect(foot().textContent).toMatch(/adaYou, on this (Mac|device)$/);
  });

  it('lists the accounts, marks the one in use, and switches', () => {
    show();
    expect(foot().textContent).toContain('Mira Vosshome@example.com');
    const rows = within(open()).getAllByRole('menuitemradio');
    expect(rows.map((row) => row.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(rows[1].textContent).toContain('work@example.com');
    fireEvent.click(rows[1]);
    expect(h.account.setActiveAccount).toHaveBeenCalledWith('work');
  });

  it('offers the way back under an account that was signed out', () => {
    h.account.accounts = [account('home'), account('work', {needsSignIn: true})];
    show();
    const menu = open();
    expect(within(menu).getByText('Signed out · work@example.com')).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', {name: 'Sign in to work@example.com again'}));
    expect(h.account.signIn).toHaveBeenCalledTimes(1);
    expect(h.account.setActiveAccount).not.toHaveBeenCalled();
  });

  it('does not start a second sign-in while one is open', () => {
    h.account.signInPending = true;
    show();
    fireEvent.click(within(open()).getByRole('menuitem', {name: 'Add another account'}));
    expect(h.account.signIn).not.toHaveBeenCalled();
  });

  it('says which account "Sign out" means', () => {
    show();
    expect(within(open()).getByRole('menuitem', {name: 'Sign out home@example.com'})).toBeTruthy();
  });

  it('removes the account in use when it is signed out already', async () => {
    h.account.accounts = [account('home', {needsSignIn: true}), account('work')];
    h.confirm.mockResolvedValue(true);
    show();
    const menu = open();
    expect(within(menu).queryByText(/^Sign out/)).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', {name: 'Remove home@example.com'}));
    await waitFor(() => expect(h.account.removeAccount).toHaveBeenCalledWith('home'));
    expect(h.confirm.mock.calls[0][0]).toMatchObject({
      title: 'Remove home@example.com?',
      description: 'Until you sign in again, this browser no longer knows home@example.com. No pages are deleted. OpenBook then uses work@example.com.',
    });
  });

  it('names no next account when the others are signed out too', async () => {
    h.account.accounts = [account('home', {needsSignIn: true}), account('work', {needsSignIn: true})];
    h.confirm.mockResolvedValue(false);
    show();
    fireEvent.click(within(open()).getByRole('menuitem', {name: 'Remove home@example.com'}));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    expect(h.confirm.mock.calls[0][0].description).toBe('Until you sign in again, this browser no longer knows home@example.com. No pages are deleted.');
  });
});
