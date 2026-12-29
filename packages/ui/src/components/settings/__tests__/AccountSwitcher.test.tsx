import {fireEvent, render, screen, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import AccountSwitcher from '../AccountSwitcher';

const h = vi.hoisted(() => ({account: {} as Record<string, unknown>, add: vi.fn(), cancel: vi.fn()}));
vi.mock('@/providers', () => ({
  useTranslation: () => ({t: (key: string) => key}),
  usePlatformCapabilities: () => ({}),
  useConfirm: () => vi.fn(),
  useAccount: () => h.account,
}));

const row = (id: string, needsSignIn = false) =>
  ({id, name: id, email: null, accountUrl: 'https://account.example', status: 'connected', identityOnly: false, subject: null, needsSignIn});
const pillOf = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-account-id="${id}"]`)!;

describe('AccountSwitcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.account = {
      accounts: [row('home'), row('work', true)], activeAccountId: 'home', status: 'connected', lastSyncedAt: null,
      error: null, deviceName: 'Mac', accountUrl: 'https://account.example', signInPending: false, ableMode: false,
      setActiveAccount: vi.fn(), addAccount: h.add, signIn: h.add, cancel: h.cancel, removeAccount: vi.fn(),
      signOut: vi.fn(), syncNow: vi.fn(), submitCode: vi.fn(),
    };
  });

  it('marks a refused account that is not in use', () => {
    render(<AccountSwitcher />);
    expect(within(pillOf('work')).getByText('account.switcher.error')).toBeTruthy();
    expect(within(pillOf('home')).getByText('account.switcher.active')).toBeTruthy();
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
