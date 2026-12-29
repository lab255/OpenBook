import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import AccountSwitcher from '../AccountSwitcher';

const h = vi.hoisted(() => ({account: {} as Record<string, unknown>, platform: {} as object, add: vi.fn(), cancel: vi.fn(), signOut: vi.fn(), remove: vi.fn(), confirm: vi.fn(), leavesWeb: vi.fn(() => false), supported: false}));
vi.mock('@/providers/AccountProvider', async () => ({
  accountAfter: (accounts: Array<{id: string}>, id: string) => accounts.find((account) => account.id !== id),
}));
vi.mock('@/providers/ForwardingProvider', () => ({useForwarding: () => ({supported: h.supported, leavesWeb: h.leavesWeb})}));
vi.mock('@/providers', () => ({
  useTranslation: () => ({t: (key: string, params?: Record<string, string>) => [key, ...Object.values(params ?? {})].join(' ')}),
  usePlatformCapabilities: () => h.platform,
  useConfirm: () => h.confirm,
  useAccount: () => h.account,
}));

const row = (id: string, needsSignIn = false) =>
  ({id, name: id, email: `${id}@example.com`, personName: 'Mira Voss', accountUrl: 'https://account.example', status: 'connected', identityOnly: false, subject: null, needsSignIn});
const pillOf = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-account-id="${id}"]`)!;

describe('AccountSwitcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.platform = {};
    h.account = {
      accounts: [row('home'), row('work', true)], activeAccountId: 'home', status: 'connected', lastSyncedAt: null,
      error: null, deviceName: 'OpenBook Web · b311061085e6', accountUrl: 'https://account.example', signInPending: false, ableMode: false,
      setActiveAccount: vi.fn(), addAccount: h.add, signIn: h.add, cancel: h.cancel, removeAccount: h.remove,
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

  it('names no account as the next one when only a signed-out one is left', async () => {
    h.confirm.mockResolvedValue(false);
    render(<AccountSwitcher />);
    fireEvent.click(screen.getByRole('button', {name: 'account.person.signOutOf home@example.com'}));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    expect(h.confirm.mock.calls[0][0].description).toBe('account.person.signOutSync');
  });

  it('signs out only after naming the account and the one used next', async () => {
    h.account.accounts = [row('home'), row('work')];
    h.confirm.mockResolvedValueOnce(false);
    render(<AccountSwitcher />);
    fireEvent.click(screen.getByRole('button', {name: 'account.person.signOutOf home@example.com'}));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    expect(h.confirm.mock.calls[0][0]).toMatchObject({
      title: 'account.person.signOutTitle home@example.com',
      description: 'account.person.signOutSync account.person.signOutNext work@example.com',
    });
    expect(h.signOut).not.toHaveBeenCalled();

    h.confirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', {name: 'account.person.signOutOf home@example.com'}));
    await waitFor(() => expect(h.signOut).toHaveBeenCalledTimes(1));
  });

  it('removes an account that is not in use, and says where', async () => {
    h.confirm.mockResolvedValueOnce(true);
    render(<AccountSwitcher />);
    fireEvent.click(screen.getByRole('button', {name: 'account.switcher.removeAccount work@example.com'}));
    await waitFor(() => expect(h.remove).toHaveBeenCalledWith('work'));
    expect(h.confirm.mock.calls[0][0]).toMatchObject({
      title: 'account.switcher.removeConfirmTitle work@example.com',
      description: 'account.switcher.removeConfirmBody work@example.com account.person.place.browser',
    });
  });

  it('names the browser, or the app on a computer, without the number behind it', () => {
    const agent = vi.spyOn(navigator, 'userAgent', 'get');
    const shown = (): string | null => {
      const view = render(<AccountSwitcher />);
      const text = view.container.querySelector('dl')!.textContent;
      view.unmount();
      return text;
    };
    for (const [name, value] of [
      ['Chrome', 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'],
      ['Edge', 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0'],
      ['Safari', 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15'],
      ['Chrome', 'AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1'],
      ['Firefox', 'Gecko/20100101 Firefox/145.0'],
      ['OpenBook Web', 'something else'],
    ]) {
      agent.mockReturnValue(value);
      expect(shown()).toMatch(new RegExp(`^Account\\.person\\.place\\.browser${name}account`));
    }
    h.platform = {account: {redirectUri: 'openbook://auth-callback'}};
    h.account.deviceName = 'OpenBook Desktop · b311061085e6';
    expect(shown()).toMatch(/^Account\.person\.place\.(mac|device)OpenBook Desktopaccount/);
    agent.mockRestore();
  });

  it('offers Cancel while another account is being added, and leaves the one in use as it is', () => {
    h.account.signInPending = true;
    render(<AccountSwitcher />);
    expect(screen.queryByRole('button', {name: 'account.switcher.addAnother'})).toBeNull();
    expect(within(pillOf('home')).getByText('account.switcher.active')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name: 'account.signin.cancel'}));
    expect(h.cancel).toHaveBeenCalledTimes(1);
  });

  it('says first that the library leaves the web, for signing out and for removing', async () => {
    h.leavesWeb.mockReturnValue(true);
    h.supported = true;
    h.confirm.mockResolvedValue(false);
    render(<AccountSwitcher />);
    fireEvent.click(screen.getByRole('button', {name: 'account.person.signOutOf home@example.com'}));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    expect(h.leavesWeb).toHaveBeenLastCalledWith('home');
    fireEvent.click(screen.getByRole('button', {name: 'account.switcher.removeAccount work@example.com'}));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(2));
    expect(h.leavesWeb).toHaveBeenLastCalledWith('work');
    for (const [index, name] of ['home@example.com', 'work@example.com'].entries()) {
      const {container} = render(<div>{h.confirm.mock.calls[index][0].description}</div>);
      const [first, ...others] = container.querySelectorAll('span');
      expect(first.textContent).toMatch(new RegExp(`^account\\.person\\.signOutWeb .*${name}`)); // on its own, and not grey
      expect(first.className).toContain('text-foreground');
      expect(others).toHaveLength(0);
      expect(container.textContent).toMatch(index ? /account\.person\.removeFromWeb\.(mac|computer) work@example\.com$/ : /account\.person\.signOutSync/);
    }
    h.supported = false;
    h.leavesWeb.mockReturnValue(false);
    h.confirm.mockReset();
  });

  it.each([true, false])('says when removing that the web address is remembered, where there can be one (%s)', async (supported) => {
    h.supported = supported;
    h.confirm.mockResolvedValue(false);
    render(<AccountSwitcher />);
    fireEvent.click(screen.getByRole('button', {name: 'account.switcher.removeAccount work@example.com'}));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    expect(h.confirm.mock.calls[0][0].description.includes('account.person.keepsAddress')).toBe(supported);
    h.supported = false;
    h.confirm.mockReset();
  });

  it('says why a wait ended, but does not repeat what the box above says', () => {
    Object.assign(h.account, {activeAccountId: 'work', status: 'error', error: 'account.error.rejectedReauth'});
    const view = render(<AccountSwitcher />);
    expect(screen.queryByText('account.error.rejectedReauth')).toBeNull();
    // It is signed out already, so it can only be removed.
    expect(screen.getByRole('button', {name: 'account.switcher.removeAccount work@example.com'})).toBeTruthy();
    expect(screen.queryByText(/signOutActiveHint/)).toBeNull();
    expect(screen.getByRole('button', {name: 'account.signin.syncNow'})).toHaveProperty('disabled', true);
    h.account = {...h.account, error: 'account.error.timedOut'};
    view.rerender(<AccountSwitcher />);
    expect(screen.getByText('account.error.timedOut')).toBeTruthy();
  });
});
