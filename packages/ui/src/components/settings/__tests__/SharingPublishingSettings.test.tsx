import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import React from 'react';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';

const h = vi.hoisted(() => ({
  forwarding: {} as Record<string, unknown>,
  confirm: vi.fn(async () => true),
  capabilities: {} as Record<string, unknown>,
  account: {connected: true, signIn: vi.fn(), setActiveAccount: vi.fn(), signInPending: false, activeAccountId: 'firm', accounts: [{id: 'firm', email: 'firm@example.com', name: 'Firm'}]},
  section: null as string | null,
}));

vi.mock('@/providers', async () => {
  const {en} = await import('@/i18n/messages/en');
  const translate = (key: string, vars: Record<string, string> = {}): string => {
    const value = key.split('.').reduce<unknown>(
      (messages, segment) => messages && typeof messages === 'object'
        ? (messages as Record<string, unknown>)[segment]
        : undefined,
      en,
    );
    return typeof value === 'string' ? value.replace(/\{(\w+)\}/g, (raw, name) => vars[name] ?? raw) : key;
  };

  return {
    useForwarding: () => h.forwarding,
    useConfirm: () => h.confirm,
    useAccount: () => ({connected: h.account.connected, remintIdentity: vi.fn()}),
    useOptionalAccount: () => h.account,
    usePlatformCapabilities: () => h.capabilities,
    useHud: () => ({hud: {settings: {section: h.section}}}),
    useTranslation: () => ({t: translate}),
  };
});
vi.mock('@/components/settings/primitives', () => ({
  SettingsSection: ({children}: {children: React.ReactNode}) => <section>{children}</section>,
  SettingsToggle: ({label, checked, disabled, onCheckedChange}: {
    label: React.ReactNode;
    checked: boolean;
    disabled?: boolean;
    onCheckedChange: (checked: boolean) => void;
  }) => (
    <button data-checked={checked} disabled={disabled} onClick={() => onCheckedChange(!checked)}>{label}</button>
  ),
  SettingsField: ({children}: {children: React.ReactNode}) => <div>{children}</div>,
  SettingsScreen: ({children}: {children: React.ReactNode}) => <div>{children}</div>,
  SettingsAdvancedSection: ({id, defaultOpen, children}: {id?: string; defaultOpen?: boolean; children: React.ReactNode}) => (
    <div id={id} data-open={defaultOpen}>{children}</div>
  ),
}));
vi.mock('@/components/settings/SharingSettings', () => ({SharingSection: () => null}));
vi.mock('@/components/settings/MembersSettings', () => ({PeopleSection: () => null}));
vi.mock('@/components/SiteVisibilityControl', () => ({SiteVisibilityControl: () => null}));
vi.mock('@/components/ShareDialog', () => ({useSharingCapability: () => ({canManage: false})}));

import type {ForwardingErrorClass} from '@/providers';
import type {ServerInfo} from '@book.dev/sdk';
import SharingPublishingSettings, {ForwardingSection} from '../SharingPublishingSettings';

const renderFailure = (errorClass: ForwardingErrorClass, enabled = false, retryPending = false) => {
  h.forwarding = {
    supported: true,
    enabled,
    status: 'stalled',
    host: null,
    busy: false,
    error: 'raw transport detail',
    errorClass,
    retryPending,
    audienceNotice: null,
    claimRefusal: null,
    signInPending: false,
    enable: vi.fn(),
    disable: vi.fn(),
  };
  return render(<ForwardingSection />);
};

afterEach(cleanup);

const online = {supported: true, enabled: true, status: 'online', host: 'x.book.cloud', publishedHost: null, busy: false, error: null, errorClass: null, audienceNotice: null, claimRefusal: null, signInPending: false, waitsFor: null, enable: vi.fn(), disable: vi.fn()};

describe('ForwardingSection while the library belongs to another account than the address', () => {
  const box = (forwarding: object, account: object = {}) => {
    const before = {...h.account};
    Object.assign(h.account, {connected: true}, account);
    h.forwarding = {...online, ...forwarding};
    const {container} = render(<ForwardingSection />);
    Object.assign(h.account, before);
    return container.querySelector('[role=status]')!.textContent;
  };
  const fact = (account: string) => `The web address is on and belongs to ${account}. This library still belongs to another account.`;
  const FIRM = 'firm@example.com';
  const MIRA = 'mira@example.com';

  it.each<[string, string, string, boolean, string]>([
    ['its account in use, soon', 'firm', FIRM, true, `OpenBook is checking your sign-in. After that the library belongs to ${FIRM}, like the address.Check again`],
    ['its account in use', 'firm', FIRM, false, `To move the library to ${FIRM}, turn “Publish this library” off and on again. The address stays the same. The library then belongs to ${FIRM} only, and stays linked to it when you turn the address off.`],
    ['another one in use, soon', 'mira', MIRA, true, `Switch to ${MIRA}, and the library belongs to that account, like the address.Switch to ${MIRA}`],
    ['another one in use', 'mira', MIRA, false, `To change that, switch to ${MIRA}, then turn “Publish this library” off and on again.Switch to ${MIRA}`],
  ])('says so and what helps, with %s', (_words, id, account, pending, what) => {
    expect(box({ownedByOther: {account, id, pending}})).toBe(fact(account) + what);
  });

  it.each([
    ['nobody in use', {activeAccountId: null}],
    ['an account in use that only confirms who you are', {accounts: [{id: 'firm', email: FIRM, name: 'Firm', identityOnly: true}]}],
  ])('offers to switch with %s', (_words, account) => {
    expect(box({ownedByOther: {account: MIRA, id: 'mira', pending: false}}, account)).toMatch(/Switch to mira@example\.com$/);
  });

  it('says only the fact where the account service confirms nobody', () => {
    expect(box({ownedByOther: {account: FIRM, id: 'firm', pending: true}}, {identityIssuance: 'unconfigured'})).toBe(fact(FIRM));
  });

  const OFF_ON = `The web address is off. To turn it on with ${FIRM}, turn “Publish this library” off and on again. This links the library to ${FIRM}. It stays linked when you turn the address off.`;
  it.each([
    ['somebody else’s library', 'issuer#mira', `The web address is off, because this library belongs to another account. If that account is yours, use it instead. To move the library to ${FIRM}, turn “Publish this library” off and on again. It then belongs to ${FIRM} only, no longer to the other account.`],
    ['a library without an owner', null, OFF_ON],
    ['its own library', 'issuer#firm', OFF_ON],
  ])('says how to turn the address on when nobody knows whose it was, for %s', (_words, owner, text) => {
    const off = {status: 'offline', claimRefusal: 'unverified', needsTurn: {owner}};
    expect(box(off, {accounts: [{id: 'firm', email: FIRM, name: 'Firm', subject: 'issuer#firm'}]})).toBe(text);
    expect(screen.queryByRole('button', {name: 'Refresh identity'})).toBeNull();
  });

  it('asks before the library moves', async () => {
    const enable = vi.fn(async (mayMove: (account: string) => Promise<boolean>) => { await mayMove(FIRM); });
    h.forwarding = {...online, enabled: false, status: 'offline', enable};
    render(<ForwardingSection />);
    fireEvent.click(screen.getByRole('button', {name: 'Publish this library'}));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledWith({
      title: `Move this library to ${FIRM}?`, description: `It belongs to another account now. After the move it belongs to ${FIRM} only.`, confirmText: 'Move', cancelText: 'Cancel',
    }));
  });
});

describe('ForwardingSection while the account of the address is away', () => {
  type Waits = {reason: 'signIn' | 'switch' | 'noAddress'; account: string | null; id: string | null};
  const show = (waitsFor: Waits, connected = true) => {
    h.account.connected = connected;
    h.account.signIn.mockClear();
    h.forwarding = {supported: true, enabled: true, status: 'offline', host: null, busy: false, error: null, errorClass: null, audienceNotice: null, claimRefusal: 'unverified', signInPending: false, waitsFor, enable: vi.fn(), disable: vi.fn()};
    const {container} = render(<ForwardingSection />);
    // Refreshing the identity in use would not help.
    expect(screen.queryByRole('button', {name: 'Refresh identity'})).toBeNull();
    return container.querySelector('[role=status]')!;
  };
  const INSTEAD = 'To use firm@example.com instead, turn “Publish this library” off and on again. The address then changes, and links you shared stop working.';

  it('says whom to sign in as, and how to use the account in use instead', () => {
    const box = show({reason: 'signIn', account: 'mira@example.com', id: null});
    expect(box.textContent).toContain('The web address is waiting for mira@example.com. Sign in as mira@example.com to turn it on again.');
    expect(box.textContent).toContain(INSTEAD);
    fireEvent.click(screen.getByRole('button', {name: 'Sign in as mira@example.com'}));
    expect(h.account.signIn).toHaveBeenCalledTimes(1);
  });

  it('says so when only the library knows the account, and offers no other one when signed out', () => {
    const box = show({reason: 'signIn', account: null, id: null}, false);
    expect(box.textContent).toMatch(/^The web address is off. This library belongs to an account that isn’t signed in on this (Mac|computer). Sign in with it to turn the address on again.Add account$/);
    expect(screen.queryByText(/Sign in to your account first/)).toBeNull();
  });

  it('offers to switch when only that account can become the owner', () => {
    show({reason: 'switch', account: 'mira@example.com', id: 'mira'});
    fireEvent.click(screen.getByRole('button', {name: 'Switch to mira@example.com'}));
    expect(h.account.setActiveAccount).toHaveBeenCalledWith('mira');
  });

  it('says that an account signed in only for its identity can’t have an address', () => {
    expect(show({reason: 'noAddress', account: 'mira@example.com', id: 'mira'}).textContent)
      .toBe(`mira@example.com is only used to confirm who you are, so it can’t have a web address.${INSTEAD}Add account`);
    cleanup();
    // In use itself, so there is no other one to offer.
    expect(show({reason: 'noAddress', account: 'firm@example.com', id: 'firm'}).textContent)
      .toContain('To use another account, add it, then turn “Publish this library” off and on again.');
  });
});

describe('ForwardingSection failure copy', () => {
  it.each([
    ['ipc', false, 'The local service isn\'t running.'],
    ['auth', false, 'Couldn\'t authenticate with the publishing service. Try signing out and back in.'],
    ['network', false, 'Couldn\'t connect to the publishing service. Try signing out and back in, or check Diagnostics.'],
    ['network', true, 'The publishing service is temporarily unreachable. Publishing will retry automatically.'],
    ['unknown', false, 'Couldn\'t reconnect to the publishing service. Try signing out and back in, or check Diagnostics.'],
  ] as const)('renders %s guidance with retryPending=%s', (errorClass, retryPending, copy) => {
    renderFailure(errorClass, false, retryPending);
    expect(screen.getByText(copy)).toBeTruthy();
    expect(screen.getByText('raw transport detail').className).toContain('font-mono');
  });

  it('does not promise a retry for a terminal network-string error', () => {
    renderFailure('network', false, false);
    expect(screen.queryByText('The publishing service is temporarily unreachable. Publishing will retry automatically.')).toBeNull();
  });

  it('presents an enabled IPC failure as paused information, not destructive', () => {
    const {container} = renderFailure('ipc', true);
    const notice = screen.getByText('The local service isn\'t running.').parentElement;
    expect(notice?.className).toContain(STATUS_INK_CLASS.warn);
    expect(notice?.className).not.toContain('text-destructive');
    expect(screen.getByText('Check the local-service banner, or use Restart in Diagnostics.')).toBeTruthy();
    expect(container.querySelector('[data-checked="true"]')).toBeTruthy();
  });
});

describe('Local network access', () => {
  const info = (over: Partial<ServerInfo>): ServerInfo => ({running: true, address: null, managed: true, published: false, ...over});
  const NEEDS_OWNER = /Network access stays off until this library has an owner\. Turning on “Publish this library” above/;
  const CHECK_FAILED = /Couldn’t check whether this library has an owner/;
  const toggle = () => screen.findByRole<HTMLButtonElement>('button', {name: 'Turn on local network access'});

  /** `needsOwner` is the host's answer about the owner; an error stands for no answer. */
  const renderScreen = (current: ServerInfo, needsOwner: boolean | null | Error, afterPublish: ServerInfo = current) => {
    const controls = {
      info: vi.fn(async () => current),
      publish: vi.fn(async () => afterPublish),
      lanNeedsOwner: vi.fn(async (): Promise<boolean | null> => {
        if (needsOwner instanceof Error) throw needsOwner;
        return needsOwner;
      }),
    };
    h.capabilities = {serverControls: controls};
    h.forwarding = {supported: false, status: 'idle'};
    return {controls, ...render(<SharingPublishingSettings />)};
  };

  it('is folded, unless a link from Access leads to it', async () => {
    const open = () => document.getElementById('settings-sharing-network')?.dataset.open;
    renderScreen(info({}), true);
    await toggle();
    expect(open()).toBe('false');
    cleanup();
    h.section = 'settings-sharing-network';
    renderScreen(info({}), true);
    h.section = null;
    await toggle();
    expect(open()).toBe('true');
  });

  it('can’t be turned on for a library without an owner, and says why', async () => {
    const {controls} = renderScreen(info({}), true);
    expect(await screen.findByText(NEEDS_OWNER)).toBeTruthy();
    expect((await toggle()).disabled).toBe(true);
    fireEvent.click(await toggle());
    expect(controls.publish).not.toHaveBeenCalled();
  });

  it('turns on for a library with an owner and shows its address', async () => {
    const {controls} = renderScreen(
      info({}),
      false,
      info({published: true, lanAddress: 'http://192.0.2.7:4319'}),
    );
    expect(screen.queryByText(NEEDS_OWNER)).toBeNull();
    fireEvent.click(await toggle());
    expect(await screen.findByText('http://192.0.2.7:4319')).toBeTruthy();
    expect(controls.publish).toHaveBeenCalledWith(true);
    expect(screen.getByText(/They can’t edit pages/)).toBeTruthy();
  });

  it('can always be turned off', async () => {
    const {controls} = renderScreen(info({published: true}), true, info({}));
    expect((await toggle()).disabled).toBe(false);
    fireEvent.click(await toggle());
    expect(await screen.findByText(NEEDS_OWNER)).toBeTruthy();
    expect(controls.publish).toHaveBeenCalledWith(false);
    expect(screen.queryByText(CHECK_FAILED)).toBeNull();
  });

  it.each([[null], [new Error('no answer')]])('stays off and says so when the owner can’t be checked (%s)', async (answer) => {
    renderScreen(info({}), answer);
    fireEvent.click(await toggle());
    expect(await screen.findByText(CHECK_FAILED)).toBeTruthy();
    expect((await toggle()).dataset.checked).toBe('false');
  });

  it('shows the reason, without an error, when the owner turns out to be missing', async () => {
    const {controls} = renderScreen(info({}), null);
    await toggle();
    controls.lanNeedsOwner.mockResolvedValue(true);
    fireEvent.click(await toggle());
    expect(await screen.findByText(NEEDS_OWNER)).toBeTruthy();
    expect(screen.queryByText(CHECK_FAILED)).toBeNull();
  });

  it('lifts the guard once publishing to the web has given the library an owner', async () => {
    const {controls, rerender} = renderScreen(info({}), true);
    expect(await screen.findByText(NEEDS_OWNER)).toBeTruthy();
    controls.lanNeedsOwner.mockResolvedValue(false);
    h.forwarding = {...h.forwarding, status: 'online'};
    rerender(<SharingPublishingSettings />);
    await waitFor(async () => expect((await toggle()).disabled).toBe(false));
  });

  it('shows the switch without waiting for the answer about the owner', async () => {
    const {controls} = renderScreen(info({}), null);
    cleanup();
    controls.lanNeedsOwner.mockReturnValue(new Promise(() => undefined));
    render(<SharingPublishingSettings />);
    expect((await toggle()).disabled).toBe(false);
  });
});
