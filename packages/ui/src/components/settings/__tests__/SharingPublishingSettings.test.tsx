import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import React from 'react';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';

const h = vi.hoisted(() => ({
  forwarding: {} as Record<string, unknown>,
  capabilities: {} as Record<string, unknown>,
  section: null as string | null,
  client: {} as Record<string, unknown>,
}));

vi.mock('@/data', () => ({useData: () => h.client}));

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
    useAccount: () => ({connected: true, remintIdentity: vi.fn()}),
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
import type {AccessSummary, ServerInfo} from '@book.dev/sdk';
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

describe('This network', () => {
  const info = (over: Partial<ServerInfo>): ServerInfo => ({running: true, address: null, managed: true, published: false, ...over});
  const NEEDS_OWNER = /This network stays off until this library has an owner\. Turning on “Publish this library” above/;
  const CHECK_FAILED = /Couldn’t check whether this library has an owner/;
  const toggle = () => screen.findByRole<HTMLButtonElement>('button', {name: 'Open to this network'});

  const page = (name: string, visibility: 'public' | 'authenticated' = 'public', rows = 0, trashed = false) =>
    ({page: {id: name, name, trashed}, visibility, listed: true, rows});
  const access = (over: Partial<AccessSummary>) =>
    ({ownerSubject: 'iss#owner', guestAccess: 'read', defaultVisibility: 'members', closedPages: 0, openPages: [page('Guide')], ...over}) as AccessSummary;
  const consequence = () => document.querySelector('[data-network-consequence]')?.textContent ?? '';
  const STOPS = 'They can only view. To sign in, comment, edit, send a form or connect an app from another device, use the web address. Apps on this computer keep working.Only turn this on for networks you trust.';

  /** `needsOwner` is the host's answer about the owner; an error stands for no answer. */
  const renderScreen = (current: ServerInfo, needsOwner: boolean | null | Error, afterPublish: ServerInfo = current, summary: AccessSummary | Error = access({})) => {
    h.client = {getAccessSummary: vi.fn(async () => { if (summary instanceof Error) throw summary; return summary; })};
    const controls = {
      info: vi.fn(async () => current),
      publish: vi.fn(async () => afterPublish),
      lanNeedsOwner: vi.fn(async (): Promise<boolean | null> => {
        if (needsOwner instanceof Error) throw needsOwner;
        return needsOwner;
      }),
    };
    h.capabilities = {serverControls: controls};
    h.forwarding = {supported: false, enabled: false, status: 'idle', siteVisibility: null, ...forwarding};
    return {controls, ...render(<SharingPublishingSettings />)};
  };

  let forwarding: Record<string, unknown> = {};
  afterEach(() => { forwarding = {}; });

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
    await waitFor(() => expect(consequence()).toBe(`Anyone on this network can view 1 page, without signing in.${STOPS}`));
  });

  it.each<[string, Partial<AccessSummary>, string]>([
    ['the default lets anyone edit', {defaultVisibility: 'public', guestAccess: 'write'}, 'Anyone on this network will be able to view every page, without signing in. Default access is “Anyone can edit”, but on this network they can only view.'],
    ['the default lets anyone view', {defaultVisibility: 'public', closedPages: 1}, 'Anyone on this network will be able to view every page except 1, without signing in. Default access is “Anyone can view”.'],
    ['more than one page is closed', {defaultVisibility: 'public', closedPages: 4}, 'Anyone on this network will be able to view every page except 4, without signing in. Default access is “Anyone can view”.'],
    ['some pages are open', {openPages: [page('A'), page('B'), page('C'), page('Old', 'public', 9, true), page('Staff', 'authenticated')]}, 'Anyone on this network will be able to view 3 pages, without signing in.'],
    ['a page has a database', {openPages: [page('A', 'public', 40)]}, 'Anyone on this network will be able to view 1 page and 40 database rows, without signing in.'],
    ['a page has one row', {openPages: [page('A', 'public', 1)]}, 'Anyone on this network will be able to view 1 page and 1 database row, without signing in.'],
    ['no page is open', {openPages: []}, 'Nothing opens yet: no page is open to anyone with the link.'],
    ['visitors are turned away', {guestAccess: 'off', defaultVisibility: 'public'}, 'Nothing opens yet: no page is open to anyone with the link.'],
  ])('says before it is turned on what opens when %s', async (_, over, sentence) => {
    renderScreen(info({}), false, info({}), access(over));
    await toggle();
    await waitFor(() => expect(consequence()).toBe(sentence + STOPS));
  });

  it('names no number while it is unknown', async () => {
    renderScreen(info({}), false, info({}), new Error('no answer'));
    await toggle();
    expect(consequence()).toBe(`Anyone on this network will be able to view the pages that anyone with the link can open, without signing in.${STOPS}`);
    cleanup();
    // Another library is open: its numbers say nothing about this computer's.
    renderScreen(info({}), false);
    const {getAccessSummary} = h.client;
    cleanup();
    h.client = {connectionBaseUrl: 'https://books.example', getAccessSummary};
    vi.mocked(getAccessSummary as () => void).mockClear();
    render(<SharingPublishingSettings />);
    await toggle();
    expect(consequence()).toContain('the pages that anyone with the link can open');
    expect(getAccessSummary).not.toHaveBeenCalled();
  });

  it.each([
    ['restricted', true, true], ['authenticated', true, true], ['published', true, false], ['public', true, false], [null, true, false], ['restricted', false, false],
  ])('says that it asks nobody to sign in when the web address does (%s, on: %s)', async (siteVisibility, enabled, says) => {
    forwarding = {enabled, siteVisibility};
    renderScreen(info({}), false);
    await toggle();
    await waitFor(() => expect(consequence()).toContain('view 1 page'));
    expect(consequence().includes('Your web address asks people to sign in. This network doesn’t.')).toBe(says);
  });

  it('counts again when access changed in the meantime', async () => {
    renderScreen(info({}), false);
    await waitFor(() => expect(consequence()).toContain('view 1 page,'));
    vi.mocked(h.client.getAccessSummary as () => Promise<AccessSummary>).mockResolvedValue(access({openPages: [page('A'), page('B')]}));
    fireEvent.focus(window);
    await waitFor(() => expect(consequence()).toContain('view 2 pages,'));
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
