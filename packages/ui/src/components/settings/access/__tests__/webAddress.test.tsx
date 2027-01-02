import {useCallback, useState} from 'react';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {AccessSummary, AddressGate, AgentTokenMeta, DataClient, InstanceInfo} from '@book.dev/sdk';
import {DataProvider} from '@/data/DataProvider';
import {isMacPlatform} from '@/lib/shortcuts';
import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import {ConfirmProvider, I18nProvider, PlatformCapabilitiesProvider, type PlatformCapabilities} from '@/providers';
import {WebAddress} from '../WebAddress';

type MayMove = (account: string) => Promise<boolean>;
type StillSo = () => Promise<boolean>;
const h = vi.hoisted(() => ({
  forwarding: {} as Record<string, unknown>,
  account: {connected: true, signIn: vi.fn(), setActiveAccount: vi.fn(), signInPending: false, activeAccountId: 'firm', accounts: [{id: 'firm', email: 'firm@example.com', name: 'Firm'}], identityHere: {remint: vi.fn()}} as Record<string, unknown>,
}));
vi.mock('@/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/providers')>(), useForwarding: () => h.forwarding, useOptionalAccount: () => h.account,
}));

const HOST = 'amber.example';
const FIRM = 'firm@example.com';
const HERE = isMacPlatform ? 'this Mac' : 'this computer';
const off = {
  supported: true, enabled: false, status: 'idle', host: null, publishedHost: null, busy: false, error: null, errorClass: null, retryPending: false, audienceNotice: null,
  claimRefusal: null, signInPending: false, waitsFor: null, needsTurn: null, ownedByOther: null, otherLibrary: null,
};
const on = {...off, enabled: true, status: 'online', host: HOST, publishedHost: HOST};
const account = {...h.account};

function show(forwarding: object, {gate = 'published' as AddressGate, cantOpen = false, info = {}, tokens = 0, platform = {}, unknown = false, forms = false, link = 2}: {
  gate?: AddressGate; cantOpen?: boolean; info?: Partial<InstanceInfo>; tokens?: number; platform?: PlatformCapabilities; unknown?: boolean; forms?: boolean; link?: number;
} = {}) {
  h.forwarding = {...off, enable: vi.fn(async (_: MayMove, stillSo: StillSo) => {await stillSo();}), disable: vi.fn(), ...forwarding};
  const at = {
    info: {ownerSubject: 'o', claimed: true, guestAccess: 'read', defaultVisibility: 'members', you: {kind: 'user', subject: 'o', verifiedVia: 'jws'}, ...info} as InstanceInfo,
    summary: {
      ownerSubject: 'o', guestAccess: 'read', defaultVisibility: 'members', members: [], pageGrants: [], openPages: [], forms: forms ? [{id: 'f', page: {id: 'p', name: 'P', trashed: false}, kind: 'database', accepting: true}] : [], membersFollowLibrary: false, emailAuthority: null,
      pagesBy: {usual: {pages: 3, rows: 0}, public: {pages: link, rows: 0}, authenticated: {pages: 0, rows: 0}, members: {pages: 0, rows: 0}, restricted: {pages: 0, rows: 0}},
      agents: {enabled: true, remote: true, edits: 'suggest', directPages: [], tokens: Array.from({length: tokens}, (_, i) => ({id: `${i}`, remote: true}) as AgentTokenMeta)},
    } as unknown as AccessSummary,
    gate, away: cantOpen,
  };
  const set = vi.fn(async (to: string): Promise<AddressGate> => (at.gate = to as AddressGate));
  const client = {getInstanceInfo: async () => structuredClone(at.info), getAccessSummary: async () => structuredClone(at.summary)} as unknown as DataClient;
  const Shown = () => {
    const [now, setNow] = useState({...at});
    const again = useCallback(async () => setNow({...at}), []);
    return <WebAddress info={unknown ? null : now.info} summary={unknown ? null : now.summary} again={again} web={{gate: now.gate, loading: false, cantOpen: now.away, read: async (toOpen) => (toOpen && at.away ? 'unread' : at.gate), set}} />;
  };
  render(
    <I18nProvider><PlatformCapabilitiesProvider value={platform}><ConfirmProvider><DataProvider client={client}><Shown /></DataProvider></ConfirmProvider></PlatformCapabilitiesProvider></I18nProvider>,
  );
  return {at, set};
}
const toggle = () => screen.getByRole<HTMLButtonElement>('switch', {name: 'Web address'});
const sign = () => screen.queryByRole('switch', {name: /^Everyone signs in at the web address/});
const question = () => [...screen.getByRole('group').querySelectorAll('p')].map((p) => p.textContent);
const go = (name: string) => fireEvent.click(within(screen.getByRole('group')).getByRole('button', {name}));

beforeEach(() => {
  Object.assign(h.account, account);
  localStorage.clear();
});
afterEach(cleanup);

describe('turning it on', () => {
  it('says first what it opens and what it links, and turns nothing on by itself', async () => {
    show({});
    fireEvent.click(toggle());
    expect(await screen.findByText('With a web address, anyone with the link can open the 2 pages shared by link without signing in.')).toBeTruthy();
    expect(h.forwarding.enable).not.toHaveBeenCalled();
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', {name: 'Not now'}));
    expect(screen.queryByRole('button', {name: 'Turn on web address'})).toBeNull();
  });

  it('says here too that a library without an owner is linked to the account, and only there', async () => {
    const LINKS = 'This links the library to your OpenBook account. It stays linked when you turn the address off.';
    const {at} = show({});
    at.info = {...at.info, ownerSubject: null, claimed: false};
    fireEvent.click(toggle());
    expect(await screen.findByText(LINKS)).toBeTruthy();
    cleanup();
    show({});
    fireEvent.click(toggle());
    await screen.findByText(/^With a web address/);
    expect(screen.queryByText(LINKS)).toBeNull();
  });

  it('says that visitors can also comment, and that links to forms work', async () => {
    const {at} = show({}, {forms: true});
    at.summary = {...at.summary, guestAccess: 'write'};
    fireEvent.click(toggle());
    expect(await screen.findByText('They can also comment there and suggest changes.')).toBeTruthy();
    expect(screen.getByText('Links to forms work there without signing in.')).toBeTruthy();
  });

  it('checks once more, and shows what changed instead of turning on', async () => {
    let still: boolean | undefined;
    const {at} = show({enable: vi.fn(async (_: MayMove, stillSo: StillSo) => {still = await stillSo();})});
    fireEvent.click(toggle());
    const turnOn = await screen.findByRole('button', {name: 'Turn on web address'});
    at.summary = {...at.summary, pagesBy: {...at.summary.pagesBy!, public: {pages: 5, rows: 0}}};
    fireEvent.click(turnOn);
    expect(await screen.findByText(/^With a web address.*the 5 pages shared by link/)).toBeTruthy();
    expect(still).toBe(false);
  });

  it('turns on when only entries in a form are new', async () => {
    let still: boolean | undefined;
    const {at} = show({enable: vi.fn(async (_: MayMove, stillSo: StillSo) => {still = await stillSo();})});
    const rows = (n: number) => ({...at.summary, accessVersion: 'a:1', pagesBy: {...at.summary.pagesBy!, public: {pages: 2, rows: n}}});
    at.summary = rows(1);
    fireEvent.click(toggle());
    const turnOn = await screen.findByRole('button', {name: 'Turn on web address'});
    at.summary = rows(2);
    fireEvent.click(turnOn);
    await waitFor(() => expect(still).toBe(true));
    // A row that somebody shared is something else.
    at.summary = {...rows(3), accessVersion: 'a:2'};
    fireEvent.click(turnOn);
    await waitFor(() => expect(still).toBe(false));
  });

  it('asks before the library moves to another account', async () => {
    show({enable: vi.fn(async (mayMove: MayMove) => {await mayMove(FIRM);})});
    fireEvent.click(toggle());
    fireEvent.click(await screen.findByRole('button', {name: 'Turn on web address'}));
    expect(await screen.findByText(`Move this library to ${FIRM}?`)).toBeTruthy();
    expect(screen.getByText(`It belongs to another account now. After the move it belongs to ${FIRM} only.`)).toBeTruthy();
  });

  it.each([
    ['no', 'Nothing was changed, because you didn’t confirm it.'],
    ['not-again', 'OpenBook asked three times and got no yes. To be asked again, quit OpenBook and open it again.'],
    ['busy', 'OpenBook is already asking, maybe in another window. Answer there first.'],
    ['account-changed', 'The library has its new owner. The web address stayed off, because your sign-in changed in the meantime.'],
  ])('says why the address stayed off when the app asked (%s), and not once more later', async (claimRefusal, text) => {
    const forgetRefusal = vi.fn();
    show({claimRefusal, forgetRefusal});
    expect(screen.queryByText(text)).toBeNull();
    fireEvent.click(toggle());
    expect(screen.getByText(text)).toBeTruthy();
    expect(forgetRefusal).toHaveBeenCalledTimes(1);
    await screen.findByRole('button', {name: 'Turn on web address'}); // it can be tried again
  });

  it('can’t be turned on for a library that is not in view, but can be turned off', () => {
    show({otherLibrary: 'https://other.example'}, {unknown: true});
    expect(toggle().disabled).toBe(true);
    expect(screen.getByText(`To turn this on, open ${HERE}’s library first.`)).toBeTruthy();
    cleanup();
    show({...on, otherLibrary: 'https://other.example'}, {unknown: true, gate: 'elsewhere'});
    expect(screen.getByText(`To change who can open ${HERE}’s library, open that library first.`)).toBeTruthy();
    expect(sign()).toBeNull();
    fireEvent.click(toggle());
    expect(h.forwarding.disable).toHaveBeenCalledTimes(1);
  });

  it('says that it waits for somebody to sign in', () => {
    show({signInPending: true});
    expect(screen.getByRole('button', {name: 'Not now'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name: 'Not now'}));
    // It still turns on by itself after that.
    expect(screen.getByText('Finish signing in. The web address then turns on by itself.')).toBeTruthy();
  });
});

describe('everyone signs in at the web address', () => {
  it('closes at once when no app uses it, and is on only when the account says so', async () => {
    const {set} = show(on);
    expect(sign()!.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sign()!);
    await waitFor(() => expect(sign()!.getAttribute('aria-checked')).toBe('true'));
    expect(set.mock.calls).toEqual([['restricted']]);
  });

  it.each<[AddressGate, string]>([
    ['published', 'The web address still lets people in without signing in. Try again.'], ['unread', 'OpenBook couldn’t check who the web address lets in now.'],
  ])('never says it is closed while the account says %s', async (then, text) => {
    const {at, set} = show(on);
    set.mockImplementation(async () => (at.gate = then));
    fireEvent.click(sign()!);
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect(sign()?.getAttribute('aria-checked') ?? 'gone').toBe(then === 'unread' ? 'gone' : 'false');
  });

  it('asks when that stops connected apps', async () => {
    const {set} = show(on, {tokens: 2});
    fireEvent.click(sign()!);
    expect(question()).toEqual(['2 connected apps will stop working at this address.']);
    expect(set).not.toHaveBeenCalled();
    go('Turn on');
    await waitFor(() => expect(set).toHaveBeenCalledWith('restricted'));
  });

  it('says whom it lets in before it is turned off', async () => {
    const {set} = show(on, {gate: 'restricted', tokens: 1});
    fireEvent.click(sign()!);
    expect(question()).toEqual([`Let people reach ${HOST} without signing in?`, 'Anyone with the link can open the 2 pages shared by link.', 'Connected apps can use this address.']);
    expect(set).not.toHaveBeenCalled();
    go('Open web address');
    await waitFor(() => expect(sign()!.getAttribute('aria-checked')).toBe('false'));
    expect(set.mock.calls).toEqual([['published']]);
  });

  it('says that the address hasn’t confirmed it yet, and tries again', async () => {
    const text = 'Nothing opens there without signing in. The web address hasn’t confirmed that it asks people to sign in, so they may see an error instead.';
    const {set} = show({...on, siteVisibilityBehind: 'open'}, {gate: 'restricted', tokens: 1});
    expect(screen.getByText(text)).toBeTruthy();
    expect(sign()!.getAttribute('aria-checked')).toBe('true');
    set.mockImplementation(async () => {
      h.forwarding = {...h.forwarding, siteVisibilityBehind: null};
      return 'restricted';
    });
    fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(screen.queryByText(text)).toBeNull());
    expect(set.mock.calls).toEqual([['restricted']]); // the apps don't work there already
    cleanup();
    show({...on, siteVisibilityBehind: 'open'}, {gate: 'restricted', info: {ownerSubject: 'x', you: {kind: 'user', subject: 'o', verifiedVia: 'jws'}} as Partial<InstanceInfo>});
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });

  it('doesn’t open while the address can’t be read, also when that is so only by then', async () => {
    const {set} = show(on, {gate: 'restricted', cantOpen: true});
    expect((sign() as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    const later = show(on, {gate: 'restricted'});
    fireEvent.click(sign()!);
    later.at.away = true;
    go('Open web address');
    expect((await screen.findByRole('alert')).textContent).toBe('OpenBook couldn’t check who the web address lets in now.');
    expect([...set.mock.calls, ...later.set.mock.calls]).toEqual([]);
  });

  it('opens when only entries in a form are new', async () => {
    const {at, set} = show(on, {gate: 'restricted'});
    const rows = (n: number) => ({...at.summary, accessVersion: 'a:1', pagesBy: {...at.summary.pagesBy!, public: {pages: 2, rows: n}}});
    Object.assign(at.summary, rows(0));
    fireEvent.click(sign()!);
    at.summary = rows(3);
    go('Open web address');
    await waitFor(() => expect(sign()!.getAttribute('aria-checked')).toBe('false'));
    expect(set.mock.calls).toEqual([['published']]);
  });

  it('opens nothing when more would open than was said', async () => {
    const {at, set} = show(on, {gate: 'restricted'});
    fireEvent.click(sign()!);
    at.info = {...at.info, defaultVisibility: 'public'};
    go('Open web address');
    expect((await screen.findByRole('alert')).textContent).toContain('Something changed in the meantime.');
    expect(set).not.toHaveBeenCalled();
    expect(question()[1]).toBe('Anyone can open all 5 pages.');
  });

  it.each<[AddressGate, string]>([
    ['unread', 'OpenBook couldn’t check who the web address lets in now.'], ['restricted', 'The web address still asks everyone to sign in. Try again.'],
  ])('says what is known after opening it while the account says %s', async (then, text) => {
    const {at, set} = show(on, {gate: 'restricted'});
    set.mockImplementation(async () => (at.gate = then));
    fireEvent.click(sign()!);
    go('Open web address');
    await waitFor(() => expect(screen.getAllByRole('alert').map((one) => one.textContent)).toContain(text));
  });

  it.each<[string, Parameters<typeof show>[1], string[]]>([
    ['comments', {info: {guestAccess: 'write', defaultVisibility: 'public'}}, ['Anyone can open all 5 pages.', 'They can also comment there and suggest changes.']],
    ['forms', {forms: true}, ['Anyone with the link can open the 2 pages shared by link.', 'Links to forms work there without signing in.']],
    ['nothing to comment on', {info: {guestAccess: 'write'}, link: 0}, ['Pages you share by link later can be opened there without signing in.']],
    ['pages for everybody with an account, with visitors turned away', {gate: 'members', info: {guestAccess: 'off', defaultVisibility: 'public'}},
      ['Anyone with an OpenBook account can open the 2 pages shared by link.', 'Anyone with an OpenBook account can open the 3 pages that follow the library.']],
  ])('names %s before it is opened', (_, how, lines) => {
    show(on, {gate: 'restricted', ...how});
    fireEvent.click(sign()!);
    expect(question().slice(1)).toEqual(lines);
  });

  it.each<[string, Parameters<typeof show>[1]]>([
    ['it can’t be read', {gate: 'unread'}], ['the library can’t be', {unknown: true}],
    ['somebody else owns the library', {info: {you: {kind: 'user', subject: 'x', verifiedVia: 'jws'} as InstanceInfo['you'], youRole: 'admin'}}],
  ])('isn’t offered while %s', (_, how) => {
    show(on, how);
    expect(sign()).toBeNull();
  });
});

describe('while the library belongs to another account than the address', () => {
  const MIRA = 'mira@example.com';
  const box = (forwarding: object, who: object = {}) => {
    Object.assign(h.account, who);
    show({...on, ...forwarding});
    return screen.getAllByRole('status')[0].textContent;
  };
  const fact = (name: string) => `The web address is on and belongs to ${name}. This library still belongs to another account.`;

  it.each<[string, string, string, boolean, string]>([
    ['its account in use, soon', 'firm', FIRM, true, `OpenBook is checking your sign-in. After that the library belongs to ${FIRM}, like the address.Check again`],
    ['its account in use', 'firm', FIRM, false, `To move the library to ${FIRM}, turn “Web address” off and on again. The address stays the same. The library then belongs to ${FIRM} only, and stays linked to it when you turn the address off.`],
    ['another one in use, soon', 'mira', MIRA, true, `Switch to ${MIRA}, and the library belongs to that account, like the address.Switch to ${MIRA}`],
    ['another one in use', 'mira', MIRA, false, `To change that, switch to ${MIRA}, then turn “Web address” off and on again.Switch to ${MIRA}`],
  ])('says so and what helps, with %s', (_words, id, name, pending, what) => {
    expect(box({ownedByOther: {account: name, id, pending}})).toBe(fact(name) + what);
  });

  it.each([
    ['nobody in use', {activeAccountId: null}],
    ['an account in use that only confirms who you are', {accounts: [{id: 'firm', email: FIRM, name: 'Firm', identityOnly: true}]}],
  ])('offers to switch with %s', (_words, who) => {
    expect(box({ownedByOther: {account: MIRA, id: 'mira', pending: false}}, who)).toMatch(/Switch to mira@example\.com$/);
  });

  it('says only the fact where the account service confirms nobody', () => {
    expect(box({ownedByOther: {account: FIRM, id: 'firm', pending: true}}, {identityIssuance: 'unconfigured'})).toBe(fact(FIRM));
    delete h.account.identityIssuance;
  });

  const OFF_ON = `The web address is off. To turn it on with ${FIRM}, turn “Web address” off and on again. This links the library to ${FIRM}. It stays linked when you turn the address off.`;
  it.each([
    ['somebody else’s library', 'issuer#mira', `The web address is off, because this library belongs to another account. If that account is yours, use it instead. To move the library to ${FIRM}, turn “Web address” off and on again. It then belongs to ${FIRM} only, no longer to the other account.`],
    ['a library without an owner', null, OFF_ON],
    ['its own library', 'issuer#firm', OFF_ON],
  ])('says how to turn it on when nobody knows whose it was, for %s', (_words, owner, text) => {
    const waits = {status: 'offline', claimRefusal: 'unverified', needsTurn: {owner}};
    expect(box(waits, {accounts: [{id: 'firm', email: FIRM, name: 'Firm', subject: 'issuer#firm'}]})).toBe(text);
    expect(screen.queryByRole('button', {name: 'Refresh identity'})).toBeNull();
  });
});

describe('while the account of the address is away', () => {
  type Waits = {reason: 'signIn' | 'switch' | 'noAddress'; account: string | null; id: string | null};
  const box = (waitsFor: Waits, connected = true) => {
    h.account.connected = connected;
    vi.mocked(h.account.signIn as () => void).mockClear();
    show({...on, status: 'offline', host: null, publishedHost: null, claimRefusal: 'unverified', waitsFor}, {gate: null});
    // Refreshing the identity in use would not help.
    expect(screen.queryByRole('button', {name: 'Refresh identity'})).toBeNull();
    return screen.getAllByRole('status')[0].textContent;
  };
  const INSTEAD = `To use ${FIRM} instead, turn “Web address” off and on again. The address then changes, and links you shared stop working.`;

  it('says whom to sign in as, and how to use the account in use instead', () => {
    const text = box({reason: 'signIn', account: 'mira@example.com', id: null});
    expect(text).toContain('The web address is waiting for mira@example.com. Sign in as mira@example.com to turn it on again.');
    expect(text).toContain(INSTEAD);
    fireEvent.click(screen.getByRole('button', {name: 'Sign in as mira@example.com'}));
    expect(h.account.signIn).toHaveBeenCalledTimes(1);
  });

  it('says so when only the library knows the account, and offers no other one when signed out', () => {
    expect(box({reason: 'signIn', account: null, id: null}, false)).toMatch(/^The web address is off. This library belongs to an account that isn’t signed in on this (Mac|computer). Sign in with it to turn the address on again.Add account$/);
  });

  it('offers to switch when only that account can become the owner', () => {
    box({reason: 'switch', account: 'mira@example.com', id: 'mira'});
    fireEvent.click(screen.getByRole('button', {name: 'Switch to mira@example.com'}));
    expect(h.account.setActiveAccount).toHaveBeenCalledWith('mira');
  });

  it('says that an account signed in only for its identity can’t have an address', () => {
    expect(box({reason: 'noAddress', account: 'mira@example.com', id: 'mira'})).toBe(`mira@example.com is only used to confirm who you are, so it can’t have a web address.${INSTEAD}Add account`);
    cleanup();
    // In use itself, so there is no other one to offer.
    expect(box({reason: 'noAddress', account: FIRM, id: 'firm'})).toContain('To use another account, add it, then turn “Web address” off and on again.');
  });
});

describe('keeping this Mac awake', () => {
  const NAME = /^Keep this Mac awake while plugged in/;
  const keepAwake = async () => undefined;

  it('is off at first, stays as it was left, and says what it doesn’t cover', () => {
    show(on, {platform: {keepAwake}});
    const awake = screen.getByRole('switch', {name: NAME});
    expect(awake.getAttribute('aria-checked')).toBe('false');
    expect(awake.closest('label')!.textContent).toContain('On battery or with the lid closed, this Mac sleeps as usual.');
    fireEvent.click(awake);
    cleanup();
    show(on, {platform: {keepAwake}});
    expect(screen.getByRole('switch', {name: NAME}).getAttribute('aria-checked')).toBe('true');
  });

  it('is there only while the address is on, in an app that can do it', () => {
    show({}, {platform: {keepAwake}});
    expect(screen.queryByRole('switch', {name: NAME})).toBeNull();
    cleanup();
    show(on);
    expect(screen.queryByRole('switch', {name: NAME})).toBeNull();
  });
});

describe('what went wrong', () => {
  it.each([
    ['ipc', false, 'The local service isn\'t running.'],
    ['auth', false, 'Couldn’t confirm your account for the web address. Try signing out and back in.'],
    ['network', false, 'Couldn’t connect the web address. Try signing out and back in, or check Diagnostics.'],
    ['network', true, 'The web address can’t be reached right now. OpenBook keeps trying.'],
    ['unknown', false, 'Couldn’t reconnect the web address. Try signing out and back in, or check Diagnostics.'],
  ] as const)('is said for %s (tries again: %s)', async (errorClass, retryPending, copy) => {
    await act(async () => {show({...on, status: 'stalled', error: 'raw transport detail', errorClass, retryPending});});
    expect(screen.getByText(copy)).toBeTruthy();
    expect(screen.getByText('raw transport detail').className).toContain('font-mono');
    // A pause isn't a fault.
    expect(screen.getByText(copy).parentElement!.className).toContain(errorClass === 'ipc' ? STATUS_INK_CLASS.warn : 'text-destructive');
  });
});
