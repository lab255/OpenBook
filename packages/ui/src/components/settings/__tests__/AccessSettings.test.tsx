import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import type {AccessSummary, AgentTokenMeta, DataClient, InstanceInfo, Member, ServerControls} from '@book.dev/sdk';
import AccessSettings from '../AccessSettings';
import {isMacPlatform} from '@/lib/shortcuts';
import {DataProvider} from '@/data/DataProvider';
import {HudProvider, I18nProvider, PlatformCapabilitiesProvider, useHud, type PlatformCapabilities} from '@/providers';

const OWNER = 'https://account.example#ana';
const web = {supported: true, enabled: false, status: 'idle', host: null as string | null, errorClass: null as string | null, siteVisibility: null as string | null, retryPending: false};
const account = {connected: true, status: 'connected', activeAccountId: 'a', accounts: [{id: 'a', name: 'ana@example.com', subject: OWNER}]};
const selectPage = vi.fn();
vi.mock('@/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/providers')>(),
  useForwarding: () => web,
  useOptionalAccount: () => account,
  useNavigation: () => ({selectPage}),
}));

const page = (name: string | null, trashed = false) => ({id: `id-${name}`, name, trashed});
const member = (m: Partial<Member>): Member => ({
  id: JSON.stringify(m), subject: null, email: null, issuer: '', role: 'viewer', status: 'active', invitedBy: null, createdAt: '', ...m,
});
const grant = (name: string, who: {subject?: string; email?: string}, level: 'read' | 'write' = 'read', trashed = false) => ({
  pageId: `id-${name}`, subject: null, email: null, issuer: null, invitedBy: null, createdAt: '', ...who, level, page: page(name, trashed),
});
const token = (t: Partial<AgentTokenMeta>): AgentTokenMeta => ({
  id: t.name ?? 't', name: 'Claude Code', scope: 'write', subject: OWNER, issuer: '', createdBy: '', createdAt: '', expiresAt: null,
  lastUsedAt: null, preview: '', revoked: false, remote: false, ...t,
});
const summaryOf = (s: Partial<AccessSummary> = {}): AccessSummary => ({
  ownerSubject: OWNER, guestAccess: 'read', defaultVisibility: 'members', trustedIssuers: ['https://account.example'],
  emailAuthority: 'https://account.example', membersFollowLibrary: false, members: [], pageGrants: [], openPages: [], forms: [], ...s,
  agents: {enabled: true, remote: false, edits: 'suggest', directPages: [], tokens: [], ...s.agents},
});

const you = {kind: 'user', subject: OWNER, issuer: '', name: 'Ana Ortiz', email: 'ana@example.com', verifiedVia: 'jws'};
const LAN = 'http://192.168.1.50:4319';
const desktop = (published: boolean | Error = false): PlatformCapabilities => ({
  serverControls: {
    info: vi.fn(async () => {
      if (published instanceof Error) throw published;
      return {managed: true, running: true, address: null, published, lanAddress: published ? LAN : null};
    }),
    publish: async () => ({}),
  } as unknown as ServerControls,
});

const DEVICE = isMacPlatform ? 'Mac' : 'computer';

/** Shows where "Manage" leads, which the settings dialog would follow. */
const Where = () => {
  const {hud} = useHud();
  return <output>{`${hud.settings.tab} ${hud.settings.section}`}</output>;
};

async function open(summary: AccessSummary | Error, {platform = desktop(), address, info = {}}: {
  platform?: PlatformCapabilities; address?: string; info?: Partial<InstanceInfo>;
} = {}) {
  const client = {
    connectionBaseUrl: address,
    getAccessSummary: vi.fn(async () => { if (summary instanceof Error) throw summary; return summary; }),
    getInstanceInfo: async () => ({ownerSubject: OWNER, you, ...info}),
  };
  render(
    <I18nProvider><HudProvider><PlatformCapabilitiesProvider value={platform}>
      <DataProvider client={client as unknown as DataClient}><AccessSettings /><Where /></DataProvider>
    </PlatformCapabilitiesProvider></HudProvider></I18nProvider>,
  );
  if (!(summary instanceof Error) || info.claimed === false) await screen.findByRole('region', {name: 'People'});
  return client;
}
const row = (name: string | RegExp) => screen.getAllByText(name).map((e) => e.closest('li')).find(Boolean)!.textContent;
const strip = () => screen.getAllByRole('status')[0].textContent;

beforeEach(() => {
  Object.assign(web, {supported: true, enabled: false, status: 'idle', host: null, errorClass: null, siteVisibility: null, retryPending: false});
  Object.assign(account, {connected: true, status: 'connected', activeAccountId: 'a', accounts: [{id: 'a', name: 'ana@example.com', subject: OWNER}]});
  localStorage.clear();
  selectPage.mockClear();
});
afterEach(cleanup);

describe('people', () => {
  it('shows every member and everyone with a shared page, once each', async () => {
    await open(summaryOf({
      members: [
        member({subject: OWNER, role: 'admin'}),
        member({email: 'admin@example.com', subject: 'x#admin', role: 'admin'}),
        member({email: 'maya@example.com', subject: 'x#maya'}),
        member({email: 'new@example.com', status: 'invited'}),
        member({email: 'gone@example.com', subject: 'x#gone', status: 'suspended'}),
      ],
      pageGrants: [
        grant('Plan', {subject: 'x#maya'}, 'write'),
        grant('Notes', {subject: 'x#maya'}),
        grant('Notes', {email: 'jon@example.com'}),
        grant('Notes', {subject: 'https://other.example#kim'}, 'write'),
        grant('Notes', {subject: 'x#admin'}),
      ],
    }));
    expect(row('Ana Ortiz')).toContain('You · Owner · ana@example.comCan manage');
    expect(row('admin@example.com')).toContain('Whole libraryCan manage');
    // A viewer who may edit one page: the extra right is on the row, not only behind it.
    expect(row('maya@example.com')).toContain('Pages open to members · Can edit 1 pageCan view and comment');
    expect(row('new@example.com')).toContain('Pages open to members · Invited, hasn’t opened it yetCan view and comment');
    expect(row('gone@example.com')).toMatch(/SuspendedCan’t open anything$/);
    expect(row('kim')).toContain('1 pageCan edit');
    expect(row('jon@example.com')).toContain('1 page · Invited, hasn’t opened it yetCan view and comment');
    expect(screen.getAllByText('maya@example.com')).toHaveLength(1);
  });

  it('keeps a suspended member with a shared page among those with access', async () => {
    await open(summaryOf({
      members: [member({email: 'gone@example.com', subject: 'x#gone', status: 'suspended'})],
      pageGrants: [grant('Notes', {subject: 'x#gone'})],
    }));
    expect(row('gone@example.com')).toContain('Suspended as a member · still has 1 pageCan view and comment');
    expect(strip()).toContain('Others can open what you shared');
  });

  it('doesn’t say that a suspended person can’t open what everyone can', async () => {
    await open(summaryOf({
      members: [member({email: 'gone@example.com', status: 'suspended'})],
      openPages: [{page: page('Guide'), visibility: 'authenticated', listed: true}],
    }));
    expect(row('gone@example.com')).toMatch(/SuspendedOnly what’s open to everyone$/);
  });

  it('never folds open pages and forms away with the people', async () => {
    await open(summaryOf({
      members: Array.from({length: 12}, (_, i) => member({email: `p${i}@example.com`})),
      openPages: [
        {page: page('Guide'), visibility: 'public', listed: true},
        {page: page('Hidden'), visibility: 'public', listed: false},
        {page: page('Staff'), visibility: 'authenticated', listed: true},
      ],
      forms: [{id: 'f', page: page('Sign-up'), kind: 'database', accepting: true}],
    }));
    expect(screen.queryByText('p9@example.com')).toBeNull();
    expect(row('Anyone with the link')).toContain('2 pages · Can comment once signed inCan view');
    expect(row('Anyone signed in')).toContain('1 page · With an account from account.exampleCan view and comment');
    expect(row('Anyone with a form’s link')).toContain('1 formCan add answers');
    fireEvent.click(screen.getByRole('button', {name: 'Show all 12'}));
    expect(row('p9@example.com')).toBeTruthy();
  });

  it('says when the library default opens every page, and who it opens them for', async () => {
    await open(summaryOf({defaultVisibility: 'public'}));
    expect(row('Anyone with the link')).toContain('Every page without its own setting');
    cleanup();
    // Guests are off: a public page is then for people who sign in.
    await open(summaryOf({defaultVisibility: 'public', guestAccess: 'off'}));
    expect(screen.queryByText('Anyone with the link')).toBeNull();
    expect(row('Anyone signed in')).toContain('Every page without its own setting');
  });

  it('lists the pages behind a row, and opens one', async () => {
    await open(summaryOf({
      pageGrants: [grant('Plan', {subject: 'x#kim'}, 'write'), grant('Old', {subject: 'x#kim'}, 'read', true)],
    }));
    fireEvent.click(screen.getByRole('button', {name: 'kim, 2 pages: Can edit'}));
    const dialog = await screen.findByRole('dialog', {name: 'kim'});
    expect(within(dialog).getByText('Can view and comment · In Trash')).toBeTruthy();
    // A page in the trash can't be opened from here.
    expect(within(dialog).queryByRole('button', {name: /Old/})).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', {name: /Plan/}));
    expect(selectPage).toHaveBeenCalledWith('id-Plan');
  });

  it('returns to the row when its list closes', async () => {
    await open(summaryOf({pageGrants: [grant('Plan', {subject: 'x#kim'}, 'write')]}));
    const button = screen.getByRole('button', {name: 'kim, 1 page: Can edit'});
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', {name: 'Done'}));
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('keeps forms on a page apart from forms that open by their link', async () => {
    await open(summaryOf({forms: [
      {id: 'a', page: page('Sign-up'), kind: 'database', accepting: true}, {id: 'b', page: page('Poll'), kind: 'database', accepting: false},
      {id: 'c', page: page('Feedback'), kind: 'page', accepting: false},
    ]}));
    expect(row('Anyone with a form’s link')).toContain('2 forms · 1 closedCan add answers');
    expect(row('Anyone who can open a page with a form')).toContain('1 formClosed for now');
  });

  it('names whose sign-ins count, which one decides about emails, and a linked library', async () => {
    await open(summaryOf({trustedIssuers: ['https://account.example', 'https://login.example/x/'], membersFollowLibrary: true}));
    expect(row('account.example')).toContain('it decides who can accept an email invitation');
    expect(row('login.example/x')).toContain('It isn’t trusted for email addresses');
    expect(row('Members also come from a linked library')).toContain('after the next sync');
    cleanup();
    await open(summaryOf({
      trustedIssuers: ['https://account.example', 'https://login.example'], openPages: [{page: page('Guide'), visibility: 'authenticated', listed: true}],
    }));
    expect(row('Anyone signed in')).toContain('With an account from account.example, login.example');
    expect(screen.queryByText('Members also come from a linked library')).toBeNull();
  });
});

describe('agents and apps', () => {
  it('shows each app with what it may do, and which pages it changes right away', async () => {
    web.enabled = true;
    await open(summaryOf({agents: {
      enabled: true, remote: true, edits: 'suggest', directPages: [page('Scratch')],
      tokens: [token({lastUsedAt: new Date(Date.now() - 120_000).toISOString()}), token({name: 'Desk', scope: 'read', remote: true})],
    }}));
    expect(row('Claude Code')).toContain('Read & write · Last used 2 minutes ago');
    expect(row('Desk')).toContain('Read only · Also over the web · Not used yet');
    expect(row('Changes to existing pages wait for review')).toContain('create new pages and rows right away');
    expect(row('Pages apps can change right away')).toContain('1 page');
    cleanup();
    web.enabled = false;
    await open(summaryOf({agents: {enabled: true, remote: true, edits: 'suggest', directPages: [], tokens: [token({}), token({name: 'Desk', remote: true})]}}));
    expect(row('Desk')).toContain('Over the web once the address is on');
    expect(strip()).toContain('You and 2 apps can open this library.');
  });

  it('says so when apps change pages without review, and when app access is off', async () => {
    await open(summaryOf({agents: {enabled: false, remote: false, edits: 'direct', directPages: [], tokens: [token({})]}}));
    expect(row('App access is off')).toBeTruthy();
    expect(row('Changes to pages happen right away')).toBeTruthy();
    expect(row('Claude Code')).toBeTruthy();
    expect(strip()).toContain('Only you can open this library.');
  });
});

describe('from where it can be opened', () => {
  const shared = summaryOf({
    members: [member({email: 'maya@example.com'}), member({email: 'jon@example.com'})],
    openPages: [{page: page('Guide'), visibility: 'public', listed: true}, {page: page('Old', true), visibility: 'public', listed: true}],
    agents: {enabled: true, remote: true, edits: 'suggest', directPages: [], tokens: [token({}), token({name: 'Cloud', remote: true})]},
  });
  const online = () => Object.assign(web, {enabled: true, status: 'online', host: 'amber.example', siteVisibility: 'published'});

  it('counts everyone the web address lets in', async () => {
    online();
    await open(shared);
    expect(strip()).toContain('On the web: 2 public links, you, 2 people, 1 app');
    expect(row('Anyone with the link')).toContain('2 pages · 1 in Trash');
    expect(row('amber.example')).toContain('For everyone with access above, and apps allowed over the web.');
  });

  it('leaves out links and apps while the address asks everyone to sign in', async () => {
    online();
    web.siteVisibility = 'restricted';
    await open(shared);
    expect(strip()).toContain('On the web: you, 2 people');
    expect(strip()).not.toMatch(/link|app/);
    expect(row('amber.example')).toContain('Only after signing in');
  });

  it('explains why the address is offline', async () => {
    Object.assign(web, {enabled: true, status: 'reconnecting', host: 'amber.example', retryPending: true});
    await open(shared);
    expect(strip()).toBe(`Web address offlineOpenBook keeps trying to reconnect. The library still opens on this ${DEVICE}.`);
    cleanup();
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await open(shared);
    expect(strip()).toContain('No internet connection.');
    offline.mockRestore();
    cleanup();
    web.retryPending = false;
    await open(shared);
    expect(strip()).toContain('It isn’t reconnecting by itself.');
    cleanup();
    account.connected = false;
    await open(shared, {platform: desktop(true)});
    expect(strip()).toContain('Sign in to your account again');
    expect(strip()).toContain('Other devices on this network can view what anyone with the link can open.');
    cleanup();
    // While the app starts, the account isn't there yet either.
    Object.assign(web, {status: 'idle'});
    account.status = 'connecting';
    await open(shared);
    expect(strip()).toContain('Connecting…');
  });

  it('stays private on this computer, and says what waits', async () => {
    await open(shared);
    expect(strip()).toBe(`Only on this ${DEVICE}You and 2 apps can open this library. Others can open what you shared once the web address is on.`);
    expect(row('Other devices on this network')).toMatch(/Off$/);
  });

  describe('from the network', () => {
    const network = () => row(LAN);
    const viewOnly = 'It’s view only. To sign in, comment, edit, send a form or connect an app, use the web address.';

    it('opens public pages for viewing, and nothing for people and apps', async () => {
      await open(shared, {platform: desktop(true)});
      // Of the two public pages, one is in the trash and doesn't open.
      expect(strip()).toBe(`Anyone on this network can view 1 pageThe web address is off. Works while OpenBook is open and this ${DEVICE} is awake.`);
      expect(network()).toContain(`Anyone on this network can view the page that anyone with the link can open. ${viewOnly}`);
      expect(row('Claude Code')).not.toContain('network');
    });

    it('says that an open library default opens every page there', async () => {
      await open({...shared, defaultVisibility: 'public'}, {platform: desktop(true)});
      expect(strip()).toContain('Anyone on this network can view every page without its own setting');
      expect(network()).toContain('That includes every page without its own setting, because the library’s default is open to everyone.');
      expect(network()).toContain(viewOnly);
    });

    it.each<[string, Partial<AccessSummary>]>([
      ['only people have access', {openPages: []}],
      ['pages open only for people who sign in', {openPages: [{page: page('Guide'), visibility: 'authenticated', listed: true}], defaultVisibility: 'authenticated'}],
      ['the only public page is in the trash', {openPages: [{page: page('Old', true), visibility: 'public', listed: true}]}],
      ['guests are turned off', {guestAccess: 'off', defaultVisibility: 'public'}],
    ])('opens nothing while %s', async (_, part) => {
      await open({...shared, ...part}, {platform: desktop(true)});
      expect(strip()).toContain('Network access is on, but no page opens there');
      expect(network()).toContain('No page is open to anyone with the link, so nothing opens on this network.');
    });

    it('gives the address to copy', async () => {
      const writeText = vi.fn(async () => {});
      const clipboard = vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({writeText} as unknown as Clipboard);
      await open(shared, {platform: desktop(true)});
      fireEvent.click(screen.getByRole('button', {name: 'Copy'}));
      await screen.findByRole('button', {name: 'Copied'});
      expect(writeText).toHaveBeenCalledWith(LAN);
      clipboard.mockRestore();
    });
  });

  describe('when the network can’t be checked', () => {
    const broken = () => desktop(new Error('no answer'));

    it.each<[string, () => void]>([
      ['the web address is off', () => {}],
      ['the web address is online', online],
      ['the web address reconnects', () => Object.assign(web, {enabled: true, status: 'reconnecting', host: 'amber.example', retryPending: true})],
      ['the web address connects', () => Object.assign(web, {enabled: true, status: 'connecting'})],
      ['another account is in use', () => Object.assign(account, {activeAccountId: 'b', accounts: [...account.accounts, {id: 'b', name: 'ana@work.example', subject: 'x#work'}]})],
    ])('says so while %s, and never “only”', async (_, arrange) => {
      arrange();
      await open(shared, {platform: broken()});
      expect(strip()).toContain('Couldn’t check whether other devices on this network can connect.');
      expect(strip()).not.toMatch(/\bonly\b/i);
      expect(row('Other devices on this network')).toContain('Couldn’t check whether they can connect.');
    });

    it('checks again', async () => {
      const platform = broken();
      await open(shared, {platform});
      vi.mocked(platform.serverControls!.info).mockResolvedValue({managed: true, running: true, address: null, published: true});
      fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
      await waitFor(() => expect(strip()).toContain('Anyone on this network can view'));
      // An answer from before says nothing about now.
      vi.mocked(platform.serverControls!.info).mockRejectedValue(new Error('no answer'));
      fireEvent.focus(window);
      await waitFor(() => expect(strip()).toContain('Couldn’t check'));
    });

    it('takes no answer for a server that something else runs', async () => {
      const platform = {serverControls: {info: async () => ({managed: false, running: true, address: null}), publish: async () => ({})}};
      await open(shared, {platform: platform as unknown as PlatformCapabilities});
      expect(strip()).toContain('Couldn’t check');
    });
  });

  it('names the owner while another account is in use', async () => {
    account.accounts.push({id: 'b', name: 'ana@work.example', subject: 'x#work'});
    account.activeAccountId = 'b';
    await open(shared, {info: {you: {...you, subject: 'x#work'} as InstanceInfo['you']}});
    expect(strip()).toContain('This library belongs to ana@example.com');
    expect(row('ana@example.com')).toContain('Owner');
    expect(row('ana@example.com')).not.toContain('You');
  });

  it('needs no account before the library has an owner', async () => {
    await open(summaryOf({ownerSubject: null, guestAccess: 'write'}), {info: {ownerSubject: null}});
    expect(row(/^You, on this/)).toContain('No account needed');
    expect(screen.queryByText('Owner')).toBeNull();
    // Nobody else reaches a library on this computer, whatever its guest setting says.
    expect(screen.queryByText('Everyone who can reach this server')).toBeNull();
    expect(strip()).toMatch(/^Only on this/);
  });

  it.each([
    ['write', 'Open to: everyone who can reach this server (can edit)', ['Everyone who can reach this server']],
    ['read', 'Open to: everyone who can reach this server (can view), everyone signed in (can edit)', ['Everyone who can reach this server', 'Anyone signed in']],
    ['off', 'Open to: everyone signed in (can edit), you', ['Anyone signed in']],
  ] as const)('warns about a server without an owner, though it keeps the rest to itself (guests %s)', async (guestAccess, line, audiences) => {
    await open(new Error('OpenBook request failed (403 Forbidden): no'), {
      address: 'https://books.example',
      info: {ownerSubject: null, claimed: false, guestAccess, trustedIssuers: ['https://account.example']},
    });
    expect(strip()).toBe(`${line}This library has no owner yet.`);
    for (const audience of audiences) expect(row(audience)).toContain('Whole library');
    // What it didn't tell is not shown as "none".
    expect(document.body.textContent).toContain('Who else has access is shown only on the computer that keeps this library.');
    for (const group of ['Agents and apps', 'Web address', 'This network', 'Trusted sign-in']) {
      expect(screen.queryByRole('region', {name: group})).toBeNull();
    }
  });

  it('says that a library in the browser stays there', async () => {
    web.supported = false;
    await open(summaryOf({ownerSubject: null}), {platform: {browserLocalLibrary: true}, info: {ownerSubject: null}});
    expect(strip()).toContain('Only in this browser');
    expect(screen.queryByRole('button', {name: 'Manage: Agents and apps'})).toBeNull();
  });
});

describe('the line at the top', () => {
  const people = [member({email: 'maya@example.com'}), member({email: 'gone@example.com', status: 'suspended'})];
  const openPages = [
    {page: page('Guide'), visibility: 'public' as const, listed: true}, {page: page('Old', true), visibility: 'public' as const, listed: true},
    {page: page('Staff'), visibility: 'authenticated' as const, listed: true},
  ];
  const forms = [
    {id: 'a', page: page('Sign-up'), kind: 'database' as const, accepting: false}, {id: 'b', page: page('Poll'), kind: 'page' as const, accepting: true},
  ];
  const pageGrants = [grant('Plan', {email: 'jon@example.com'})];
  const agents = {enabled: true, remote: false, edits: 'suggest' as const, directPages: [], tokens: [token({}), token({name: 'Desk'})]};

  it.each((['off', 'read', 'write'] as const).flatMap((guests) => (['public', 'authenticated', 'members'] as const)
    .flatMap((d) => [OWNER, null].map((owner) => [guests, d, owner] as const))),
  )('counts what the rows show (guests %s, default %s, owner %s)', async (guestAccess, defaultVisibility, ownerSubject) => {
    await open(summaryOf({ownerSubject, guestAccess, defaultVisibility, members: people, openPages, forms, pageGrants, agents}), {
      address: 'https://books.example', info: {ownerSubject, claimed: ownerSubject !== null},
    });
    const line = strip()!;
    const audience = (name: string) => (screen.queryByText(name) ? row(name)! : null);
    const link = audience('Anyone with the link');
    const signedIn = audience('Anyone signed in');
    const all = audience('Everyone who can reach this server');
    const pages = (text: string) => /(\d+) pages?/.exec(text)![1];

    if (link === null) expect(line).not.toMatch(/link/);
    else if (link.includes('Every page')) expect(line).toContain('everyone with the link');
    else expect(line).toMatch(new RegExp(`: ${pages(link)} public links`));
    expect(line.includes('everyone signed in')).toBe(signedIn !== null);
    expect(line.includes('Open to: everyone who can reach this server')).toBe(all !== null);
    if (all) expect(line.includes('(can edit)')).toBe(all.includes('Can edit') || signedIn !== null);
    expect(line).toContain('2 forms');
    // Two people can open something; the suspended one can't.
    expect(line).toContain('2 people');
    expect(line).toContain('2 apps');
    if (ownerSubject === null) expect(line).toMatch(/^Open to: everyone/);
  });
});

describe('the way to the settings that change it', () => {
  it.each([
    ['People', 'sharing settings-people'],
    ['Agents and apps', 'agents null'],
    ['Web address', 'sharing null'],
    ['This network', 'sharing settings-sharing-network'],
  ])('leads from %s to its screen', async (group, target) => {
    await open(summaryOf());
    fireEvent.click(await screen.findByRole('button', {name: `Manage: ${group}`}));
    await waitFor(() => expect(screen.getByText(target)).toBeTruthy());
  });
});

describe('when it can’t be read', () => {
  const failed = (status: string) => new Error(`OpenBook request failed (${status}): no`);
  it.each([
    ['403 Forbidden', /Only the owner and admins/],
    ['404 Not Found', /too old/],
  ])('explains %s', async (status, text) => {
    await open(failed(status));
    expect((await screen.findByRole('alert')).textContent).toMatch(text);
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });

  it('tells someone whose sign-in ended to sign in, not that they lack the role', async () => {
    await open(failed('401 Unauthorized'));
    expect((await screen.findByRole('alert')).textContent).toBe('You’re signed out, or your sign-in has ended. Sign in, then try again.Try again');
  });

  it('offers another try, and shows no old rows meanwhile', async () => {
    const client = await open(summaryOf());
    client.getAccessSummary.mockRejectedValueOnce(new Error('OpenBook request failed (500 Internal Server Error): database is locked'));
    fireEvent.focus(window);
    // The server's own words mean nothing to the reader.
    expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t read who has access.Try again');
    fireEvent.click(await screen.findByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('region', {name: 'People'})).toBeTruthy();
  });
});
