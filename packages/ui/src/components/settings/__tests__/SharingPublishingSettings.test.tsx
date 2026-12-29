import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import React from 'react';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';

const h = vi.hoisted(() => ({
  forwarding: {} as Record<string, unknown>,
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

describe('ForwardingSection while the library belongs to another account than the address', () => {
  const OTHER = 'but this library still belongs to another account.';
  it.each<[string, string, string, boolean, string, string | null]>([
    ['the account of the address, soon', 'firm', 'firm@example.com', true, 'Once your identity is confirmed, the library belongs to firm@example.com too.', 'Refresh identity'],
    ['the account of the address', 'firm', 'firm@example.com', false, 'If the library should belong to firm@example.com too, turn “Publish this library” off and on again.', null],
    ['another one, soon', 'mira', 'mira@example.com', true, 'Switch to mira@example.com, so that the library belongs to it too.', 'Switch to mira@example.com'],
    ['another one', 'mira', 'mira@example.com', false, 'To use firm@example.com instead, turn “Publish this library” off and on again. The address then changes, and links you shared stop working.', null],
  ])('says so with %s in use, and what helps', (_words, id, account, pending, what, button) => {
    h.account.connected = true;
    h.forwarding = {supported: true, enabled: true, status: 'online', host: 'x.book.cloud', publishedHost: null, busy: false, error: null, errorClass: null, audienceNotice: null, claimRefusal: null, signInPending: false, waitsFor: null, ownedByOther: {account, id, pending}, enable: vi.fn(), disable: vi.fn()};
    const {container} = render(<ForwardingSection />);
    const box = container.querySelector('[role=status]')!;
    expect(box.textContent).toBe(`The web address belongs to ${account}, ${OTHER}${what}${button ?? ''}`);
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
