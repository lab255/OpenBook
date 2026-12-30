import {useCallback, useState} from 'react';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {AccessSummary, DataClient, ServerControls, ServerInfo} from '@book.dev/sdk';
import {DataProvider} from '@/data/DataProvider';
import {isMacPlatform} from '@/lib/shortcuts';
import {I18nProvider, PlatformCapabilitiesProvider} from '@/providers';
import {Network} from '../Network';

const h = vi.hoisted(() => ({forwarding: {status: 'idle', otherLibrary: null} as Record<string, unknown>}));
vi.mock('@/providers', async (importOriginal) => ({...await importOriginal<typeof import('@/providers')>(), useForwarding: () => h.forwarding}));

const LAN = 'http://192.168.1.4:4319';
const page = (pages = 0, rows = 0) => ({page: {id: 'p', trashed: false}, visibility: 'public', pages, rows}) as unknown as AccessSummary['openPages'][number];
const base = {ownerSubject: 'o', guestAccess: 'read', defaultVisibility: 'members', closedPages: 0, openPages: [page()]} as unknown as AccessSummary;

async function show({on = false, summary = base as AccessSummary | null, needsOwner = false as boolean | null, server = {} as Partial<ServerInfo> | null, closed = false, publish}: {
  on?: boolean; summary?: AccessSummary | null; needsOwner?: boolean | null; server?: Partial<ServerInfo> | null; closed?: boolean; publish?: (on: boolean) => Promise<ServerInfo>;
} = {}) {
  const now = {summary, needsOwner};
  const infoFor = (published: boolean) => ({managed: true, published, lanAddress: published ? LAN : null, ...server}) as ServerInfo;
  const turn = vi.fn(publish ?? (async (next: boolean) => infoFor(next)));
  const controls = {publish: turn, lanNeedsOwner: vi.fn(async () => {
    if (now.needsOwner === null) throw new Error('no answer');
    return now.needsOwner;
  })} as unknown as ServerControls;
  const again = vi.fn(async () => undefined);
  const client = {getAccessSummary: async () => {
    if (!now.summary) throw new Error('offline');
    return structuredClone(now.summary);
  }} as unknown as DataClient;
  const Shown = () => {
    const [info, setInfo] = useState<ServerInfo | null>(server && infoFor(on));
    const [known, setKnown] = useState(summary);
    const reread = useCallback(async () => {await again(); setKnown(now.summary);}, []);
    return <Network info={info} summary={known} loading={false} closed={closed} onChange={setInfo} again={reread} />;
  };
  await act(async () => {
    render(<I18nProvider><PlatformCapabilitiesProvider value={{serverControls: controls}}><DataProvider client={client}><Shown /></DataProvider></PlatformCapabilitiesProvider></I18nProvider>);
  });
  return {now, turn, again};
}
const toggle = () => screen.queryByRole<HTMLButtonElement>('switch');
const says = () => document.querySelector('[data-network-consequence]')!.textContent;

afterEach(() => {
  cleanup();
  h.forwarding = {status: 'idle', otherLibrary: null};
});

describe('what this network lets people view', () => {
  const will = (pages: string) => `Anyone on this network will be able to view ${pages}, without signing in.`;
  it.each<[string, object, string]>([
    ['one shared page', {}, will('1 page')],
    ['pages and rows', {openPages: [page(2, 40)]}, will('3 pages and 40 database rows')],
    ['every page', {defaultVisibility: 'public'}, will('every page')],
    ['every page but some, and only to view', {defaultVisibility: 'public', closedPages: 2, guestAccess: 'write'}, `${will('every page except 2')} On this network they can only view.`],
    ['nothing shared', {openPages: []}, 'Nothing opens yet: no page is open to anyone with the link.'],
    ['visitors turned away', {guestAccess: 'off'}, 'Nothing opens yet: no page is open to anyone with the link.'],
  ])('is said before it is turned on: %s', async (_, facts, text) => {
    await show({summary: {...base, ...facts}});
    expect(says()!.startsWith(text)).toBe(true);
  });

  it('is said while it is on, with the address, and that the web address asks people to sign in', async () => {
    await show({on: true, closed: true});
    expect(says()).toBe('Anyone on this network can view 1 page, without signing in.');
    expect(screen.getByText(LAN)).toBeTruthy();
    expect(screen.getByText('Your web address asks people to sign in. This network doesn’t.')).toBeTruthy();
  });
});

describe('turning it on', () => {
  it('turns on what was said, and off again', async () => {
    const {turn} = await show();
    fireEvent.click(toggle()!);
    await waitFor(() => expect(toggle()!.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(toggle()!);
    await waitFor(() => expect(toggle()!.getAttribute('aria-checked')).toBe('false'));
    expect(turn.mock.calls).toEqual([[true], [false]]);
  });

  it('shows what changed instead, when more would open than was said', async () => {
    const {now, turn} = await show();
    now.summary = {...base, openPages: [page(4)]};
    fireEvent.click(toggle()!);
    expect((await screen.findByRole('alert')).textContent).toContain('Something changed in the meantime.');
    expect(turn).not.toHaveBeenCalled();
    expect(says()).toContain('5 pages');
  });

  it('stays off when it can’t be read again who can open the library', async () => {
    const {now, turn} = await show();
    now.summary = null;
    fireEvent.click(toggle()!);
    expect((await screen.findByRole('alert')).textContent).toMatch(/^OpenBook couldn’t check who can open this library/);
    expect(turn).not.toHaveBeenCalled();
  });

  it('isn’t possible while that isn’t known, but turning it off is', async () => {
    await show({summary: null});
    expect(toggle()!.disabled).toBe(true);
    expect(says()).toBe('OpenBook couldn’t check who can open this library, so this network can’t be turned on now.');
    cleanup();
    const {turn} = await show({summary: null, on: true});
    // No claim about how many pages.
    expect(says()).toBe('Anyone on this network can view the pages that anyone with the link can open, without signing in.');
    fireEvent.click(toggle()!);
    await waitFor(() => expect(turn).toHaveBeenCalledWith(false));
  });

  it('isn’t possible while another library is open', async () => {
    h.forwarding = {status: 'idle', otherLibrary: 'https://other.example'};
    await show({summary: null});
    expect(toggle()!.disabled).toBe(true);
    expect(says()).toBe(`To turn this on, open the library on this ${isMacPlatform ? 'Mac' : 'computer'} first.`);
  });

  it('waits for an owner, and says what gives the library one', async () => {
    await show({needsOwner: true});
    expect(toggle()!.disabled).toBe(true);
    expect(says()).toBe('This network stays off until this library has an owner. Turning on “Web address” above gives it one. This links the library to your OpenBook account. It stays linked when you turn the address off.');
    cleanup();
    await show({needsOwner: true, on: true});
    expect(toggle()!.disabled).toBe(false);
  });

  it('says so when the host left it off because it couldn’t check the owner', async () => {
    await show({needsOwner: null, publish: async () => ({managed: true, published: false}) as ServerInfo});
    fireEvent.click(toggle()!);
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Couldn’t check whether this library has an owner, so this network is still off\./);
    expect(toggle()!.getAttribute('aria-checked')).toBe('false');
  });
});

describe('when it can’t be read whether it is on', () => {
  it('claims nothing, can’t be switched, and offers to try again', async () => {
    const {again} = await show({server: null});
    expect(toggle()!.disabled).toBe(true);
    expect(says()).toBe('Couldn’t check whether other devices on this network can connect.');
    fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('isn’t shown for a server that this app didn’t start', async () => {
    await show({server: {managed: false}});
    expect(toggle()).toBeNull();
  });
});
