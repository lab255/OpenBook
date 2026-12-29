import React from 'react';
import {fireEvent, render, screen} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import AccountSettings from '../AccountSettings';

const state = vi.hoisted(() => ({
  ableMode: false,
  signInPending: false,
  activeAccountId: null as string | null,
  accountUrl: 'https://account.book.pub',
  accounts: [] as Array<{id: string; email?: string; needsSignIn?: boolean}>,
  error: null as string | null,
  identityExpired: false,
}));
const actions = vi.hoisted(() => ({signIn: vi.fn(), submitCode: vi.fn(), cancel: vi.fn(), syncNow: vi.fn()}));

const copy: Record<string, string> = {
  'account.signin.title': 'Account',
  'account.signin.description': 'OpenBook works without an account.',
  'account.signin.signInButton': 'Continue with GitHub',
  'account.signin.connecting': 'Waiting for sign-in in your browser…',
  'account.signin.manualToggle': 'Paste a sign-in code',
  'account.signin.able.description': 'Sign in to OpenBook to use your verified identity on this library.',
  'account.signin.able.signInButton': 'Sign in',
  'account.signin.able.connecting': 'Signing you in…',
  'account.signin.able.whatSyncs': 'OpenBook uses your sign-in only to verify who you are on this library.',
  'account.reauth.title': 'Sign-in expired',
  'account.reauth.body': 'Reconnect to continue.',
  'account.reauth.reconnect': 'Reconnect',
  'account.reauth.again': 'Sign in again',
  'account.reauth.againBody': 'Nothing was removed.',
  'account.signin.cancel': 'Cancel',
  'account.signin.openAgain': 'Open browser again',
};

vi.mock('@/providers/AccountProvider', () => ({accountAfter: vi.fn()}));
vi.mock('@/providers', () => ({
  useTranslation: () => ({t: (key: string, params?: Record<string, string>) => [copy[key] ?? key, ...Object.values(params ?? {})].join(' ')}),
  useAccount: () => ({
    ...state,
    ...actions,
  }),
}));

vi.mock('@/components/settings/primitives', () => ({
  SettingsScreen: ({description, children}: {description: string; children: React.ReactNode}) => (
    <div><p>{description}</p>{children}</div>
  ),
  SettingsSection: ({children}: {children: React.ReactNode}) => <section>{children}</section>,
}));

vi.mock('@/components/settings/AccountSwitcher', () => ({default: () => <div>switcher</div>}));

describe('AccountSettings able whitelabel copy', () => {
  beforeEach(() => {
    state.ableMode = false;
    state.accountUrl = 'https://account.book.pub';
    state.signInPending = false;
    state.activeAccountId = null;
    vi.clearAllMocks();
    state.accounts = [];
    state.error = null;
    state.identityExpired = false;
  });

  it('says first that no account is needed, and names GitHub, not a server', () => {
    const view = render(<AccountSettings />);

    expect(screen.getByRole('button', {name: 'Continue with GitHub'})).toBeTruthy();
    expect(screen.getByRole('button', {name: 'Paste a sign-in code'})).toBeTruthy();
    expect(screen.getByText('OpenBook works without an account.')).toBeTruthy();
    expect(screen.getByText('account.person.withoutOffline')).toBeTruthy();
    expect(screen.getByText('account.person.withAddress')).toBeTruthy();
    expect(view.container.textContent).not.toContain('account.book.pub');
  });

  it('says what an account is for only while there is none', () => {
    const view = render(<AccountSettings />);
    expect(screen.queryByText('OpenBook works without an account.')).toBeTruthy();
    state.accounts = [{id: 'home', email: 'home@example.com'}];
    view.rerender(<AccountSettings />);
    expect(screen.queryByText('OpenBook works without an account.')).toBeNull();
  });

  it('names no way in when another account service is set', () => {
    state.accountUrl = 'https://account.example';
    render(<AccountSettings />);
    expect(screen.getByRole('button', {name: 'Sign in'})).toBeTruthy();
    expect(screen.queryByText('Continue with GitHub')).toBeNull();
  });

  it('switches to neutral OpenBook copy when the cached able probe succeeds', () => {
    state.ableMode = true;
    const view = render(<AccountSettings />);

    expect(screen.getByRole('button', {name: 'Sign in'})).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Paste a sign-in code'})).toBeNull();
    expect(screen.getByText(/Sign in to OpenBook/)).toBeTruthy();
    expect(view.container.textContent).not.toContain('account.book.pub');
    expect(view.container.textContent).not.toContain('account.able.online');

    state.signInPending = true;
    view.rerender(<AccountSettings />);
    expect(screen.getByText('Signing you in…')).toBeTruthy();
  });

  it('renders a renewal rejection beside the re-authentication banner', () => {
    state.accounts = [{id: 'able-account'}];
    state.error = 'That sign-in was rejected. Please sign in again.';
    state.identityExpired = true;

    render(<AccountSettings />);

    expect(screen.getByText('Sign-in expired')).toBeTruthy();
    expect(screen.getByText('That sign-in was rejected. Please sign in again.')).toBeTruthy();
  });

  it('can always leave a sign-in, or open the browser again', () => {
    state.signInPending = true;
    render(<AccountSettings />);

    fireEvent.click(screen.getByRole('button', {name: 'Open browser again'}));
    expect(actions.signIn).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(actions.cancel).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('button', {name: 'Paste a sign-in code'})).toHaveLength(1);
  });

  it('asks a refused account to sign in again, without the other notice', () => {
    state.accounts = [{id: 'other', email: 'home@example.com', needsSignIn: false}, {id: 'work', email: 'work@example.com', needsSignIn: true}];
    state.activeAccountId = 'work';
    state.identityExpired = true;
    const view = render(<AccountSettings />);

    expect(screen.queryByText('Sign-in expired')).toBeNull();
    // The box says who, and only its button asks to sign in.
    expect(screen.getByText('account.reauth.signedOut work@example.com')).toBeTruthy();
    expect(screen.getAllByText('Sign in again')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', {name: 'Sign in again'}));
    expect(actions.signIn).toHaveBeenCalledTimes(1);

    // Another account in use has nothing to answer for.
    state.activeAccountId = 'other';
    state.identityExpired = false;
    view.rerender(<AccountSettings />);
    expect(screen.queryByRole('button', {name: 'Sign in again'})).toBeNull();
  });
});
