import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import AccountSwitcher from '../AccountSwitcher';

const h = vi.hoisted(() => ({account: {} as Record<string, unknown>, add: vi.fn(), cancel: vi.fn(), signOut: vi.fn(), confirm: vi.fn()}));
vi.mock('@/providers/AccountProvider', async () => ({
  accountAfter: (accounts: Array<{id: string}>, id: string) => accounts.find((account) => account.id !== id),
}));
vi.mock('@/providers', () => ({
  useTranslation: () => ({t: (key: string, params?: Record<string, string>) => [key, ...Object.values(params ?? {})].join(' ')}),
  usePlatformCapabilities: () => ({}),
  useConfirm: () => h.confirm,
  useAccount: () => h.account,
}));

const row = (id: string, needsSignIn = false) =>
  ({id, name: id, email: `${id}@example.com`, personName: 'Mira Voss', accountUrl: 'https://account.example', status: 'connected', identityOnly: false, subject: null, needsSignIn});
const pillOf = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-account-id="${id}"]`)!;

describe('AccountSwitcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.account = {
      accounts: [row('home'), row('work', true)], activeAccountId: 'home', status: 'connected', lastSyncedAt: null,
      error: null, deviceName: 'Mac', accountUrl: 'https://account.example', signInPending: false, ableMode: false,
      setActiveAccount: vi.fn(), addAccount: h.add, signIn: h.add, cancel: h.cancel, removeAccount: vi.fn(),
      signOut: h.signOut, syncNow: vi.fn(), submitCode: vi.fn(),
    };
  });

  it('marks a refused account that is not in use', () => {
    render(<AccountSwitcher />);
    expect(within(pillOf('work')).getByText('account.person.signedOut')).toBeTruthy();
    expect(within(pillOf('home')).getByText('account.switcher.active')).toBeTruthy();
  });

  it('tells two accounts of one person apart, and names no server', () => {
    const view = render(<AccountSwitcher />);
    expect(within(pillOf('home')).getByText('home@example.com')).toBeTruthy();
    expect(within(pillOf('work')).getByText('work@example.com')).toBeTruthy();
    expect(view.container.textContent).not.toContain('account.example');
  });

  it('offers the way back beside an account that was signed out', () => {
    render(<AccountSwitcher />);
    fireEvent.click(screen.getByRole('button', {name: 'account.person.signInAgain work@example.com'}));
    expect(h.add).toHaveBeenCalledTimes(1);
  });

  it('signs out only after naming the account and the one used next', async () => {
    h.confirm.mockResolvedValueOnce(false);
    render(<AccountSwitcher />);
    fireEvent.click(screen.getByRole('button', {name: 'account.signin.signOut'}));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    expect(h.confirm.mock.calls[0][0]).toMatchObject({
      title: 'account.person.signOutTitle home@example.com',
      description: 'account.person.signOutSync account.person.signOutNext work@example.com',
    });
    expect(h.signOut).not.toHaveBeenCalled();

    h.confirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', {name: 'account.signin.signOut'}));
    await waitFor(() => expect(h.signOut).toHaveBeenCalledTimes(1));
  });

  it('offers Cancel while another account is being added, and leaves the one in use as it is', () => {
    h.account.signInPending = true;
    render(<AccountSwitcher />);
    expect(screen.queryByRole('button', {name: 'account.switcher.addAnother'})).toBeNull();
    expect(within(pillOf('home')).getByText('account.switcher.active')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name: 'account.signin.cancel'}));
    expect(h.cancel).toHaveBeenCalledTimes(1);
  });

  it('says why a wait ended, but does not repeat what the box above says', () => {
    Object.assign(h.account, {activeAccountId: 'work', status: 'error', error: 'account.error.rejectedReauth'});
    const view = render(<AccountSwitcher />);
    expect(screen.queryByText('account.error.rejectedReauth')).toBeNull();
    expect(screen.getByRole('button', {name: 'account.signin.syncNow'})).toHaveProperty('disabled', true);
    h.account = {...h.account, error: 'account.error.timedOut'};
    view.rerender(<AccountSwitcher />);
    expect(screen.getByText('account.error.timedOut')).toBeTruthy();
  });
});
