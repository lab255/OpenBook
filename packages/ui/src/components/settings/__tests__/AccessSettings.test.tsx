import type {ReactNode} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {DEFAULT_ACCOUNT_URL, type AccessSummary, type AgentTokenMeta, type DataClient, type InstanceInfo, type LibraryDevice, type Member, type ServerControls} from '@book.dev/sdk';
import AccessSettings from '../AccessSettings';
import {isMacPlatform} from '@/lib/shortcuts';
import {DataProvider} from '@/data/DataProvider';
import {ConfirmProvider, HudProvider, I18nProvider, PlatformCapabilitiesProvider, useHud, type PlatformCapabilities} from '@/providers';

const OWNER = 'https://account.example#ana';
const web = {busy: false, error: null as string | null, claimRefusal: null, audienceNotice: null, signInPending: false, otherLibrary: null as string | null, publishedHost: null as string | null, readSiteVisibility: async () => web.siteVisibility ?? undefined, setSiteVisibility: vi.fn(async () => undefined), enable: vi.fn(async () => {}), disable: vi.fn(),
  supported: true, enabled: false, status: 'idle', host: null as string | null, errorClass: null as string | null, siteVisibility: null as string | null, retryPending: false, ownedByOther: null as object | null, waitsFor: null as object | null, needsTurn: null as object | null};
const account = {connected: true, status: 'connected', activeAccountId: 'a', accounts: [{id: 'a', name: 'sign-in server', email: 'ana@example.com', personName: 'Ana', subject: OWNER}]};
const selectPage = vi.fn();
vi.mock('@/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/providers')>(),
  useForwarding: () => web,
  useOptionalAccount: () => account,
  useNavigation: () => ({selectPage}),
}));

const page = (name: string | null, trashed = false) => ({id: `id-${name}`, name, trashed});
const member = (m: Partial<Member>): Member => ({
  id: JSON.stringify(m), subject: null, email: null, issuer: DEFAULT_ACCOUNT_URL, role: 'viewer', status: 'active', invitedBy: null, createdAt: '', ...m,
});
const grant = (name: string, who: {subject?: string; email?: string; issuer?: string}, level: 'read' | 'write' = 'read', trashed = false) => ({
  pageId: `id-${name}`, subject: null, email: null, issuer: DEFAULT_ACCOUNT_URL, invitedBy: null, createdAt: '', ...who, level, page: page(name, trashed),
});
const token = (t: Partial<AgentTokenMeta>): AgentTokenMeta => ({
  id: t.name ?? 't', name: 'Claude Code', scope: 'write', subject: OWNER, issuer: '', createdBy: '', createdAt: '', expiresAt: null,
  lastUsedAt: null, preview: '', revoked: false, remote: false, ...t,
});
const summaryOf = (s: Partial<AccessSummary> = {}): AccessSummary => ({
  ownerSubject: OWNER, guestAccess: 'read', defaultVisibility: 'members', trustedIssuers: [DEFAULT_ACCOUNT_URL],
  emailAuthority: DEFAULT_ACCOUNT_URL, membersFollowLibrary: false, members: [], pageGrants: [], openPages: [], closedPages: 0, forms: [], ...s,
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

let extra: ReactNode = null;
async function open(summary: AccessSummary | Error, {platform = desktop(), address, info = {}, client: more}: {
  platform?: PlatformCapabilities; address?: string; info?: Partial<InstanceInfo>; client?: Partial<DataClient>;
} = {}) {
  const summaryRead = vi.fn(async () => { if (summary instanceof Error) throw summary; return summary; });
  const client = {
    connectionBaseUrl: address,
    getInstanceInfo: async () => ({ownerSubject: OWNER, guestAccess: 'read', defaultVisibility: 'members', you, ...info}),
    listMembers: async (): Promise<Member[]> => {throw new Error('OpenBook request failed (403 Forbidden): no');},
    ...more,
    getAccessSummary: summaryRead,
  };
  render(
    <I18nProvider><HudProvider><PlatformCapabilitiesProvider value={platform}><ConfirmProvider>
      <DataProvider client={client as unknown as DataClient}><AccessSettings /><Where />{extra}</DataProvider>
    </ConfirmProvider></PlatformCapabilitiesProvider></HudProvider></I18nProvider>,
  );
  if (!(summary instanceof Error) || info.claimed === false || more) await screen.findByRole('region', {name: 'People'});
  return client;
}
const row = (name: string | RegExp) => screen.getAllByText(name).map((e) => e.closest('li')).find(Boolean)!.textContent;
/** What the row of the local network says. */
const network = () => document.querySelector('[data-network-consequence]')!.textContent;
const strip = () => screen.getAllByRole('status')[0].textContent;

beforeEach(() => {
  Object.assign(web, {otherLibrary: null, publishedHost: null, supported: true, enabled: false, status: 'idle', host: null, errorClass: null, siteVisibility: null, retryPending: false, ownedByOther: null, waitsFor: null, needsTurn: null});
  Object.assign(account, {connected: true, status: 'connected', activeAccountId: 'a', accounts: [{id: 'a', name: 'sign-in server', email: 'ana@example.com', personName: 'Ana', subject: OWNER}]});
  localStorage.clear();
  extra = null;
  web.disable.mockClear();
  selectPage.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The window comes to the front, long enough after the last read for another. */
const comeBack = () => {
  vi.setSystemTime(Date.now() + 31_000);
  fireEvent.focus(window);
};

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
    expect(row('maya@example.com')).toContain('Pages shared with all members · Can edit 1 pageCan comment');
    expect(row('new@example.com')).toContain('Pages shared with all members · Hasn’t signed in yetCan comment');
    expect(row('gone@example.com')).toMatch(/SuspendedCan’t open anything$/);
    const kim = 'Person without an email address';
    expect(row(kim)).toContain('1 pageCan edit');
    expect(screen.getByText(kim).title).toBe('https://other.example#kim');
    expect(row('jon@example.com')).toContain('1 page · Hasn’t signed in yetCan comment');
    expect(screen.getAllByText('maya@example.com')).toHaveLength(1);
  });

  it('keeps a suspended member with a shared page among those with access', async () => {
    await open(summaryOf({
      members: [member({email: 'gone@example.com', subject: 'x#gone', status: 'suspended'})],
      pageGrants: [grant('Notes', {subject: 'x#gone'})],
    }));
    expect(row('gone@example.com')).toContain('Suspended as a member · still has 1 pageCan comment');
    expect(strip()).toContain('Others can open what you shared');
  });

  it('doesn’t say that a suspended person can’t open what everyone can', async () => {
    await open(summaryOf({
      members: [member({email: 'gone@example.com', status: 'suspended'})],
      openPages: [{page: page('Guide'), visibility: 'authenticated', listed: true, rows: 0}],
    }));
    expect(row('gone@example.com')).toMatch(/SuspendedOnly what’s open to everyone$/);
  });

  it('never folds open pages and forms away with the people', async () => {
    await open(summaryOf({
      members: Array.from({length: 12}, (_, i) => member({email: `p${i}@example.com`})),
      openPages: [
        {page: page('Guide'), visibility: 'public', listed: true, rows: 0},
        {page: page('Hidden'), visibility: 'public', listed: false, rows: 0},
        {page: page('Staff'), visibility: 'authenticated', listed: true, rows: 0},
      ],
      forms: [{id: 'f', page: page('Sign-up'), kind: 'database', accepting: true}],
    }));
    expect(screen.queryByText('p9@example.com')).toBeNull();
    expect(row('Anyone with the link')).toMatch(/2 pagesCan view$/);
    expect(row('Anyone signed in')).toContain('1 page · With an OpenBook accountCan comment');
    expect(row('Anyone with a form’s link')).toContain('1 formCan add answers');
    fireEvent.click(screen.getByRole('button', {name: 'Show all 12'}));
    expect(row('p9@example.com')).toBeTruthy();
  });

  it('says when the library default opens every page, and who it opens them for', async () => {
    await open(summaryOf({defaultVisibility: 'public'}));
    // Without a list of pages to say it in, the row does.
    expect(row('Anyone with the link')).toContain('Can comment once signed in');
    expect(row('Anyone with the link')).toContain('Every page, unless a page says otherwise');
    cleanup();
    // Guests are off: a public page is then for people who sign in.
    await open(summaryOf({defaultVisibility: 'public', guestAccess: 'off'}));
    expect(screen.queryByText('Anyone with the link')).toBeNull();
    expect(row('Anyone signed in')).toContain('Every page, unless a page says otherwise');
  });

  it('lists the pages behind a row, and opens one', async () => {
    await open(summaryOf({
      pageGrants: [grant('Plan', {subject: 'x#kim'}, 'write'), grant('Old', {subject: 'x#kim'}, 'read', true)],
    }));
    fireEvent.click(screen.getByRole('button', {name: 'Person without an email address, 2 pages: Can edit'}));
    const dialog = await screen.findByRole('dialog', {name: 'Person without an email address'});
    expect(within(dialog).getByText('Can comment · In Trash')).toBeTruthy();
    // A page in the trash can't be opened from here.
    expect(within(dialog).queryByRole('button', {name: /Old/})).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', {name: /Plan/}));
    expect(selectPage).toHaveBeenCalledWith('id-Plan');
  });

  it('returns to the row when its list closes', async () => {
    await open(summaryOf({pageGrants: [grant('Plan', {subject: 'x#kim'}, 'write')]}));
    const button = screen.getByRole('button', {name: 'Person without an email address, 1 page: Can edit'});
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

  it('says in the list of public pages who can comment on them', async () => {
    await open(summaryOf({openPages: [{page: page('Guide'), visibility: 'public', listed: true, rows: 0}]}));
    fireEvent.click(screen.getByRole('button', {name: 'Anyone with the link, 1 page: Can view'}));
    expect((await screen.findByRole('dialog', {description: 'Can comment once signed in'})).textContent).toContain('Guide');
  });

  it('calls a member without an email what they are', async () => {
    await open(summaryOf({members: [member({subject: 'x#jo'}), member({subject: 'x#al', status: 'suspended'})]}));
    expect(screen.getAllByText('Member without an email address').map((name) => name.title)).toEqual(['x#jo', 'x#al']);
  });

  describe('whose sign-ins count', () => {
    const openPages = [{page: page('Guide'), visibility: 'authenticated' as const, listed: true, rows: 0}];

    it('names no service while it is only OpenBook’s own', async () => {
      await open(summaryOf({openPages}));
      expect(row('Anyone signed in')).toContain('With an OpenBook account');
      expect(document.body.textContent).not.toMatch(/Sign-ins from|email invitation|book\.pub/);
    });

    it('names another one, and that it counts too', async () => {
      await open(summaryOf({openPages, trustedIssuers: [DEFAULT_ACCOUNT_URL, 'https://login.example/x/']}));
      expect(row('Anyone signed in')).toContain('With an OpenBook account');
      expect(row('Sign-ins from login.example/x also count.')).toBeTruthy();
      expect(document.body.textContent).not.toContain('email invitation');
    });

    it('doesn’t say “also” when OpenBook’s own doesn’t count', async () => {
      await open(summaryOf({openPages, trustedIssuers: ['https://login.example']}));
      expect(row('Anyone signed in')).toContain('With an account from login.example');
      expect(row('Only sign-ins from login.example count.')).toBeTruthy();
    });

    it('says when another one decides about email invitations', async () => {
      await open(summaryOf({trustedIssuers: [DEFAULT_ACCOUNT_URL, 'https://login.example'], emailAuthority: 'https://login.example'}));
      expect(row('login.example confirms who can accept an email invitation.')).toBeTruthy();
    });

    it.each(['https://account.book.pub.evil.example', 'http://account.book.pub', 'https://account.book.pub/x'])('takes %s for another one', async (issuer) => {
      await open(summaryOf({trustedIssuers: [issuer]}));
      expect(document.body.textContent).toContain('Only sign-ins from');
    });
  });

  it('marks invitations that can’t be accepted any more, and still lists their pages', async () => {
    const issuer = 'https://old.example';
    await open(summaryOf({
      members: [member({email: 'maya@example.com', status: 'invited', issuer}), member({email: 'kim@example.com', subject: 'x#kim', issuer})],
      pageGrants: [grant('Plan', {email: 'jon@example.com', issuer}, 'write')],
    }));
    expect(row('maya@example.com')).toMatch(/Invitation no longer validCan’t open anything$/);
    // Whoever signed in before keeps what they have.
    expect(row('kim@example.com')).toMatch(/Pages shared with all membersCan comment$/);
    expect(row('jon@example.com')).toContain('1 page · Invitation no longer validCan’t open anything');
    fireEvent.click(screen.getByRole('button', {name: 'jon@example.com, 1 page: Can’t open anything'}));
    expect(within(await screen.findByRole('dialog')).getByText('Invitation no longer valid')).toBeTruthy();
  });

  it('says that members also come from a linked library', async () => {
    await open(summaryOf({membersFollowLibrary: true}));
    expect(row('Members also come from a linked library')).toContain('after the next sync');
  });
});

describe('members', () => {
  const maya = [member({email: 'maya@example.com', role: 'admin'}), member({email: 'maya@example.com', subject: 'x#maya', role: 'admin'})];
  const choose = async (name: string) => {
    fireEvent.click(screen.getByRole('combobox', {name: 'Change role for maya@example.com'}));
    fireEvent.click(await screen.findByRole('option', {name}));
  };

  it('changes every entry of a person, or the highest would still count', async () => {
    const updateMember = vi.fn(async () => ({}) as Member);
    await open(summaryOf({members: maya}), {client: {updateMember}});
    await choose('Can comment');
    await waitFor(() => expect(updateMember.mock.calls).toEqual(maya.map(({id}) => [id, {role: 'viewer'}])));
  });

  it('says why a role couldn’t be changed, and reads again who holds what', async () => {
    const client = await open(summaryOf({members: maya}), {client: {updateMember: async () => {throw new Error('OpenBook request failed (403 Forbidden): not now');}}});
    await choose('Can comment');
    expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t update member — not now');
    expect(client.getAccessSummary).toHaveBeenCalledTimes(2);
  });

  it('removes a person after asking, and says that pages shared with them stay shared', async () => {
    const removeMember = vi.fn(async () => true);
    await open(summaryOf({members: maya, pageGrants: [grant('Plan', {email: 'maya@example.com'})]}), {client: {removeMember}});
    fireEvent.click(screen.getByRole('button', {name: 'Remove maya@example.com'}));
    const ask = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'));
    expect(ask.textContent).toContain('They can no longer open the pages that are open to members. Pages you shared with them stay shared.');
    expect(removeMember).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole('button', {name: 'Remove'}));
    await waitFor(() => expect(removeMember.mock.calls).toEqual(maya.map(({id}) => [id])));
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-people'));
  });

  it('lets nobody change themselves or the owner', async () => {
    await open(summaryOf({members: [member({email: 'boss@example.com', subject: 'x#admin', role: 'admin'})]}), {info: {you: {...you, subject: 'x#admin'} as InstanceInfo['you']}});
    expect(row('boss@example.com')).toContain('You');
    expect(screen.queryByRole('combobox', {name: /^Change role/})).toBeNull();
    expect(screen.queryByRole('button', {name: /^Remove/})).toBeNull();
  });

  it('adds one, says that OpenBook sends nothing, and hands over the address', async () => {
    Object.assign(web, {enabled: true, status: 'online', host: 'amber.example', publishedHost: 'amber.example', siteVisibility: 'published'});
    const inviteMember = vi.fn(async () => ({}) as Member);
    await open(summaryOf(), {client: {inviteMember}});
    fireEvent.click(screen.getByRole('button', {name: 'Add a member'}));
    fireEvent.change(screen.getByRole('textbox', {name: 'Add a member'}), {target: {value: ' jon@example.com '}});
    fireEvent.click(screen.getByRole('button', {name: 'Add'}));
    const said = await screen.findByText('OpenBook doesn’t send email.');
    expect(inviteMember).toHaveBeenCalledWith('jon@example.com', {role: 'viewer'});
    expect(said.closest('[role=status]')!.textContent).toBe('OpenBook doesn’t send email. Send jon@example.com the library’s address. They sign in there with that email address.Copy address');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('offers no address while there is none, and keeps what was typed when adding fails', async () => {
    const inviteMember = vi.fn().mockRejectedValueOnce(new Error('OpenBook request failed (400 Bad Request): Invite by email')).mockResolvedValue({});
    await open(summaryOf(), {client: {inviteMember}});
    fireEvent.click(screen.getByRole('button', {name: 'Add a member'}));
    fireEvent.change(screen.getByRole('textbox', {name: 'Add a member'}), {target: {value: 'jon@example.com'}});
    fireEvent.click(screen.getByRole('button', {name: 'Add'}));
    expect((await screen.findByRole('alert')).textContent).toBe('OpenBook couldn’t add them: Invite by email');
    expect(screen.getByRole<HTMLInputElement>('textbox', {name: 'Add a member'}).value).toBe('jon@example.com');
    fireEvent.click(screen.getByRole('button', {name: 'Add'}));
    const said = await screen.findByText('OpenBook doesn’t send email.');
    expect(said.closest('[role=status]')!.textContent).toBe('OpenBook doesn’t send email. Once the web address is on, send it to jon@example.com. They sign in there with that email address.');
  });

  it('can be managed on an older server, which claims nothing about anyone else', async () => {
    await open(new Error('OpenBook request failed (404 Not Found): no'), {address: 'https://old.example', info: {trustedIssuers: []}, client: {listMembers: async () => [member({email: 'maya@example.com'})]}});
    expect(document.body.textContent).toContain('This library’s server is too old to show who has access.');
    expect(screen.getByRole('combobox', {name: 'Change role for maya@example.com'})).toBeTruthy();
    expect(screen.getByRole('radiogroup', {name: 'People who aren’t signed in can open'})).toBeTruthy();
    for (const name of ['Anyone with the link', 'No app is connected.']) expect(screen.queryByText(name)).toBeNull();
    expect(document.body.textContent).not.toMatch(/Only you|Only on this/);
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
    openPages: [{page: page('Guide'), visibility: 'public', listed: true, rows: 0}, {page: page('Old', true), visibility: 'public', listed: true, rows: 0}],
    agents: {enabled: true, remote: true, edits: 'suggest', directPages: [], tokens: [token({}), token({name: 'Cloud', remote: true})]},
  });
  const online = () => Object.assign(web, {enabled: true, status: 'online', host: 'amber.example', publishedHost: 'amber.example', siteVisibility: 'published'});

  it('counts everyone the web address lets in', async () => {
    online();
    await open(shared);
    expect(strip()).toContain('On the web: you, 1 page shared by link, 2 people, 1 app');
    // The page in the trash is not open to them.
    expect(row('Anyone with the link')).toContain('1 page');
    expect(row('Anyone with the link')).not.toContain('Trash');
  });

  it('names everyone with an account for shared pages, and no apps, while the address asks everyone to sign in', async () => {
    online();
    web.siteVisibility = 'restricted';
    await open(shared);
    expect(strip()).toContain('On the web: you, anyone signed in, 2 people');
    expect(strip()).not.toMatch(/link|app/);
  });

  it('names only members while the address lets in nobody else', async () => {
    online();
    web.siteVisibility = 'members';
    await open({...shared, pageGrants: [grant('Notes', {email: 'guest@example.com'})], openPages: [...shared.openPages, {page: page('Staff'), visibility: 'authenticated', listed: true, rows: 0}]});
    expect(strip()).toContain('On the web: you, 2 peopleWorks');
  });

  it('names nobody while it isn’t known whom the address lets in', async () => {
    online();
    web.siteVisibility = null;
    await open(shared);
    expect(strip()).toBe(`The web address is onWorks while OpenBook is open and this ${DEVICE} is awake.`);
  });

  it('counts what is open to everyone while anyone signed in gets in', async () => {
    online();
    web.siteVisibility = 'authenticated';
    const forms = [{id: 'f', page: page('Sign-up'), kind: 'database' as const, accepting: true}];
    await open({...shared, forms});
    expect(strip()).toContain('On the web: you, anyone signed in, 1 form, 2 people');
    cleanup();
    // Both kinds of page open for the same people, so they are named once.
    await open({...shared, openPages: [...shared.openPages, {page: page('Staff'), visibility: 'authenticated', listed: true, rows: 0}]});
    expect(strip()).toContain('On the web: you, anyone signed in, 2 people');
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
    expect(strip()).toContain('Sign in to your OpenBook account again');
    expect(strip()).toContain('Anyone on this network can open 1 page.');
    cleanup();
    // While the app starts, the account isn't there yet either.
    Object.assign(web, {status: 'idle'});
    account.status = 'connecting';
    await open(shared);
    expect(strip()).toContain('Connecting…');
  });

  it.each([
    ['needsTurn', {owner: 'x#work'}],
    ['waitsFor', {reason: 'switch', account: 'ana@work.example', id: 'b'}],
  ])('says where to look while the address waits for a person (%s)', async (why, value) => {
    Object.assign(web, {enabled: true, status: 'offline', host: 'amber.example', retryPending: true, [why]: value});
    await open(shared);
    expect(strip()).toContain('It isn’t reconnecting by itself. See “Web address” below.');
    expect(strip()).not.toContain('keeps trying');
  });

  it('stays private on this computer, and says what waits', async () => {
    await open(shared);
    expect(strip()).toBe(`Only on this ${DEVICE}You and 2 apps can open this library. Others can open what you shared once the web address is on. This network shows only the pages that anyone with the link can open.`);
    expect(network()).toBe('Anyone on this network will be able to open 1 page, without signing in.Only turn this on for networks you trust.');
  });

  describe('from the network', () => {
    it('opens public pages for viewing, and nothing for people and apps', async () => {
      await open(shared, {platform: desktop(true)});
      // Of the two public pages, one is in the trash and doesn't open.
      expect(strip()).toBe(`Anyone on this network can open 1 pageThe web address is off. Works while OpenBook is open and this ${DEVICE} is awake.`);
      expect(network()).toBe('Anyone on this network can open 1 page, without signing in.');
      expect(row('Claude Code')).not.toContain('network');
    });

    it('says that an open library default opens every page there', async () => {
      await open({...shared, defaultVisibility: 'public', closedPages: 2}, {platform: desktop(true)});
      expect(strip()).toContain('Anyone on this network can open every page except 2');
      expect(network()).toContain('Anyone on this network can open every page except 2, without signing in.');
    });

    it('counts the rows of a public database', async () => {
      await open({...shared, openPages: [{page: page('CRM'), visibility: 'public', listed: true, rows: 40}]}, {platform: desktop(true)});
      expect(strip()).toContain('Anyone on this network can open 1 page and 40 database rows');
      expect(network()).toContain('Anyone on this network can open 1 page and 40 database rows, without signing in.');
      expect(row('Anyone with the link')).toContain('1 page · 40 database rows');
      fireEvent.click(screen.getByRole('button', {name: /^Anyone with the link, 1 page/}));
      expect((await screen.findByRole('dialog')).textContent).toContain('40 database rows');
    });

    it.each<[string, Partial<AccessSummary>]>([
      ['only people have access', {openPages: []}],
      ['pages open only for people who sign in', {openPages: [{page: page('Guide'), visibility: 'authenticated', listed: true, rows: 0}], defaultVisibility: 'authenticated'}],
      ['the only public page is in the trash', {openPages: [{page: page('Old', true), visibility: 'public', listed: true, rows: 0}]}],
      ['guests are turned off', {guestAccess: 'off', defaultVisibility: 'public'}],
    ])('opens nothing while %s', async (_, part) => {
      await open({...shared, ...part}, {platform: desktop(true)});
      expect(strip()).toContain('Open to this network, but no page opens there');
      expect(network()).toBe('Nothing opens yet: no page is open to anyone with the link.');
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
      ['another account is in use', () => Object.assign(account, {activeAccountId: 'b', accounts: [...account.accounts, {id: 'b', name: 'sign-in server', email: 'ana@work.example', personName: 'Ana', subject: 'x#work'}]})],
    ])('says so while %s, and never “only”', async (_, arrange) => {
      arrange();
      await open(shared, {platform: broken()});
      expect(strip()).toContain('Couldn’t check whether other devices on this network can connect.');
      expect(strip()).not.toMatch(/\bonly\b/i);
      expect(network()).toBe('Couldn’t check whether other devices on this network can connect.');
      expect(screen.getByRole<HTMLButtonElement>('switch', {name: 'This network'}).disabled).toBe(true);
    });

    it('checks again', async () => {
      const platform = broken();
      await open(shared, {platform});
      vi.mocked(platform.serverControls!.info).mockResolvedValue({managed: true, running: true, address: null, published: true});
      fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
      await waitFor(() => expect(strip()).toContain('Anyone on this network can open'));
      // An answer from before says nothing about now.
      vi.mocked(platform.serverControls!.info).mockRejectedValue(new Error('no answer'));
      comeBack();
      await waitFor(() => expect(strip()).toContain('Couldn’t check'));
    });

    it('takes no answer for a server that something else runs', async () => {
      const platform = {serverControls: {info: async () => ({managed: false, running: true, address: null}), publish: async () => ({})}};
      await open(shared, {platform: platform as unknown as PlatformCapabilities});
      expect(strip()).toContain('Couldn’t check');
    });
  });

  it('names the owner while another account is in use', async () => {
    account.accounts.push({id: 'b', name: 'sign-in server', email: 'ana@work.example', personName: 'Ana', subject: 'x#work'});
    account.activeAccountId = 'b';
    await open(shared, {info: {you: {...you, subject: 'x#work'} as InstanceInfo['you']}});
    expect(strip()).toContain('This library belongs to ana@example.com');
    expect(strip()).toContain('Its web address stays with ana@example.com.');
    expect(strip()).toContain('ana@work.example');
    expect(document.body.textContent).not.toContain('sign-in server');
    expect(row('ana@example.com')).toContain('Owner');
    expect(row('ana@example.com')).not.toContain('You');
  });

  it.each([true, false])('doesn’t say the address is the owner’s while it is another account’s (owner known: %s)', async (known) => {
    account.accounts = [{id: 'b', name: 'sign-in server', email: 'ana@work.example', personName: 'Ana', subject: 'x#work'}, ...(known ? account.accounts : [])];
    account.activeAccountId = 'b';
    Object.assign(web, {enabled: true, status: 'online', host: 'amber.example', ownedByOther: {account: 'ana@work.example', id: 'b', pending: false}});
    await open(shared, {info: {you: {...you, subject: 'x#work'} as InstanceInfo['you']}});
    expect(strip()).toContain(`This library belongs to ${known ? 'ana@example.com' : 'another account'}`);
    expect(strip()).not.toContain('Its web address stays with');
  });

  it('needs no account before the library has an owner', async () => {
    await open(summaryOf({ownerSubject: null, guestAccess: 'write'}), {info: {ownerSubject: null}});
    expect(row(/^You, on this/)).toContain('No account needed');
    expect(screen.queryByText('Owner')).toBeNull();
    cleanup();
    // Unless it can't be told who reaches it.
    await open(summaryOf({ownerSubject: null, guestAccess: 'write'}), {info: {ownerSubject: null}, platform: desktop(new Error('no answer'))});
    expect(strip()).toContain('Open to: everyone who can reach this server (can edit)');
    expect(strip()).toContain('Couldn’t check whether other devices');
    expect(row('Everyone who can reach this server')).toContain('Whole library');
    cleanup();
    await open(summaryOf({ownerSubject: null, guestAccess: 'write'}), {info: {ownerSubject: null}});
    // Nobody else reaches a library on this computer, whatever its guest setting says.
    expect(screen.queryByText('Everyone who can reach this server')).toBeNull();
    expect(strip()).toMatch(/^Only on this/);
  });

  it.each([
    ['write', 'Open to: everyone who can reach this server (can edit)', ['Everyone who can reach this server']],
    ['read', 'Open to: everyone who can reach this server (can view), anyone signed in (can edit)', ['Everyone who can reach this server', 'Anyone signed in']],
    ['off', 'Open to: you, anyone signed in (can edit)', ['Anyone signed in']],
  ] as const)('warns about a server without an owner, though it keeps the rest to itself (guests %s)', async (guestAccess, line, audiences) => {
    await open(new Error('OpenBook request failed (403 Forbidden): no'), {
      address: 'https://books.example',
      info: {ownerSubject: null, claimed: false, guestAccess, trustedIssuers: [DEFAULT_ACCOUNT_URL]},
    });
    expect(strip()).toBe(`${line}This library has no owner yet.`);
    for (const audience of audiences) expect(row(audience)).toContain('Whole library');
    // What it didn't tell is not shown as "none".
    expect(document.body.textContent).toContain('Who else has access is shown only on the computer that keeps this library.');
    for (const group of ['Connected apps', 'Web address', 'This network', 'Trusted sign-in']) {
      expect(screen.queryByRole('region', {name: group})).toBeNull();
    }
  });

  it('says that a library in the browser stays there', async () => {
    web.supported = false;
    await open(summaryOf({ownerSubject: null}), {platform: {browserLocalLibrary: true}, info: {ownerSubject: null}});
    expect(strip()).toContain('Only in this browser');
    expect(screen.queryByRole('button', {name: 'Manage: Connected apps'})).toBeNull();
  });
});

describe('the line at the top', () => {
  const people = [member({email: 'maya@example.com'}), member({email: 'gone@example.com', status: 'suspended'})];
  const openPages = [
    {page: page('Guide'), visibility: 'public' as const, listed: true, rows: 0}, {page: page('Old', true), visibility: 'public' as const, listed: true, rows: 0},
    {page: page('Staff'), visibility: 'authenticated' as const, listed: true, rows: 0},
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
    else expect(line).toMatch(new RegExp(`: you, ${pages(link)} pages? shared by link`));
    expect(line.includes('anyone signed in')).toBe(signedIn !== null);
    expect(line.includes('Open to: everyone who can reach this server')).toBe(all !== null);
    if (all) expect(line.includes('(can edit)')).toBe(all.includes('Can edit') || signedIn !== null);
    expect(line).toContain('2 forms');
    // Two people can open something; the suspended one can't.
    expect(line).toContain('2 people');
    expect(line).toContain('2 apps');
    if (ownerSubject === null) expect(line).toMatch(/^Open to: (you, )?(everyone|anyone)/);
  });
});

describe('landing on one part', () => {
  it.each([['settings-people', 'People'], ['settings-access-network', 'This network'], ['settings-access-web', 'Web address']])('takes the keyboard to %s once it is there', async (section) => {
    const Go = () => {
      const {setHud} = useHud();
      return <button type="button" onClick={() => setHud((draft) => {draft.settings.section = section; return draft;})}>go</button>;
    };
    extra = <Go />;
    await open(summaryOf());
    fireEvent.click(screen.getByText('go'));
    await waitFor(() => expect(document.activeElement?.id).toBe(section));
    await waitFor(() => expect(document.querySelector('output')!.textContent).toMatch(/ null$/));
  });
});

describe('the way to the settings that change it', () => {
  it.each([
    ['Connected apps', 'agents null'],
  ])('leads from %s to its screen', async (group, target) => {
    await open(summaryOf());
    fireEvent.click(await screen.findByRole('button', {name: `Manage: ${group}`}));
    await waitFor(() => expect(screen.getByText(target)).toBeTruthy());
  });
});

describe('when it can’t be read', () => {
  it('still has the switches that are about this computer, and opens nothing with them unseen', async () => {
    Object.assign(web, {enabled: true, status: 'online', host: 'amber.example', publishedHost: 'amber.example', siteVisibility: 'published'});
    await open(new Error('OpenBook request failed (403 Forbidden): no'));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('switch', {name: 'Web address'}));
    expect(web.disable).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(network()).toBe('OpenBook couldn’t check who can open this library, so this network can’t be turned on now.'));
    expect(screen.getByRole<HTMLButtonElement>('switch', {name: 'This network'}).disabled).toBe(true);
    expect(screen.queryByRole('switch', {name: 'Everyone signs in at the web address'})).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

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
    comeBack();
    // The server's own words mean nothing to the reader.
    expect((await screen.findByRole('alert')).textContent).toBe('OpenBook couldn’t read who has access. You haven’t changed anything here.Try again');
    fireEvent.click(await screen.findByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('region', {name: 'People'})).toBeTruthy();
  });

  it('says that it can’t tell whether a change was made, when it can’t read after one', async () => {
    const client = await open(summaryOf({members: [member({email: 'kim@example.com', subject: 'x#kim'})]}), {client: {updateMember: vi.fn(async () => {throw new Error('network');})}});
    client.getAccessSummary.mockRejectedValueOnce(new Error('OpenBook request failed (500 Internal Server Error): no'));
    fireEvent.click(screen.getByRole('combobox', {name: /kim@example\.com/}));
    fireEvent.click(screen.getByRole('option', {name: 'Can manage'}));
    expect((await screen.findByRole('alert')).textContent).toBe('OpenBook couldn’t read who has access, so it can’t tell whether your change was made.Try again');
    fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
    await screen.findByRole('region', {name: 'People'});
    // Once that was read, only later changes count.
    client.getAccessSummary.mockRejectedValueOnce(new Error('OpenBook request failed (500 Internal Server Error): no'));
    comeBack();
    // Something was changed here before, so it doesn't say that nothing was.
    expect(await screen.findByText('OpenBook couldn’t read who has access.')).toBeTruthy();
  });

  it('doesn’t call it a change of theirs when the web address turns itself on', async () => {
    Object.assign(web, {enabled: true, busy: true, status: 'connecting'});
    const client = await open(summaryOf());
    client.getAccessSummary.mockRejectedValueOnce(new Error('OpenBook request failed (500 Internal Server Error): no'));
    comeBack();
    expect(await screen.findByText('OpenBook couldn’t read who has access.')).toBeTruthy();
    cleanup();
    Object.assign(web, {busy: false, status: 'online'});
    // Turning it off here is one.
    const again = await open(summaryOf());
    again.getAccessSummary.mockRejectedValueOnce(new Error('OpenBook request failed (500 Internal Server Error): no'));
    fireEvent.click(screen.getByRole('switch', {name: 'Web address'}));
    expect(web.disable).toHaveBeenCalledTimes(1);
    comeBack();
    expect(await screen.findByText('OpenBook couldn’t read who has access, so it can’t tell whether your change was made.')).toBeTruthy();
  });

  it('says that adding somebody failed, not reading, when the server gives no reason', async () => {
    await open(summaryOf(), {client: {inviteMember: vi.fn(async () => {throw new Error('');})}});
    fireEvent.click(screen.getByRole('button', {name: 'Add a member'}));
    fireEvent.change(screen.getByPlaceholderText('Email address'), {target: {value: 'kim@example.com'}});
    fireEvent.click(screen.getByRole('button', {name: 'Add'}));
    expect(await screen.findByText('OpenBook couldn’t add them. Try again in a moment.')).toBeTruthy();
  });

  it('reads again half a minute after the last time at the earliest, when the window comes back', async () => {
    const client = await open(summaryOf());
    vi.useFakeTimers();
    for (let i = 0; i < 5; i++) fireEvent.focus(window);
    await vi.advanceTimersByTimeAsync(28_000);
    expect(client.getAccessSummary).toHaveBeenCalledTimes(1);
    // Then it does, without another return.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(client.getAccessSummary).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(client.getAccessSummary).toHaveBeenCalledTimes(2);
    fireEvent.focus(window);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.getAccessSummary).toHaveBeenCalledTimes(3);
  });
});

describe('computers', () => {
  const computer = (d: Partial<LibraryDevice>): LibraryDevice => ({
    id: d.name ?? 'd', name: 'MacBook', use: 'person', subject: 'x#ben', email: null, personName: '', addedAt: '', lastSeenAt: null, active: false, refused: null, ...d,
  });
  const some = summaryOf({
    members: [member({email: 'ben@example.com', subject: 'x#ben'})],
    pageGrants: [grant('Plan', {subject: 'x#ben'}, 'write'), grant('Notes', {subject: 'device:d-ann'})],
    devices: [
      computer({name: 'Ana’s Studio', use: 'me', subject: OWNER, active: true}),
      computer({name: 'Ben’s MacBook', lastSeenAt: new Date(Date.now() - 2 * 3_600_000).toISOString()}),
      computer({id: 'd-ann', name: 'PC', use: 'new', subject: 'device:d-ann', personName: 'Ann'}),
      computer({name: 'New one', use: 'new', subject: 'device:d-new', personName: 'Kim', refused: 'device-owner-signed-out'}),
    ],
  });

  it('aren’t mentioned where there are none', async () => {
    await open(summaryOf());
    expect(screen.queryByRole('region', {name: 'Computers'})).toBeNull();
    expect(strip()).toContain('Only on this');
    cleanup();
    await open(summaryOf({devices: []}));
    expect(screen.queryByRole('region', {name: 'Computers'})).toBeNull();
  });

  it('say whose they are, what they can open and when they were here', async () => {
    await open(some);
    expect(row('Ana’s Studio')).toBe('Ana’s StudioYours · Can open and change every page · Active now');
    expect(row('Ben’s MacBook')).toBe('Ben’s MacBookben@example.com · Pages shared with all members · Can edit 1 page · Last connected 2 hours ago');
    expect(row('PC')).toBe('PCAnn · 1 page · Not connected yet');
    expect(row('New one')).toBe('New oneKim · Only public pages · Can’t connect while the owner is signed out');
    // Somebody with nothing but a computer has the name that the owner gave them.
    expect(within(screen.getByRole('region', {name: 'People'})).getByText('Ann')).toBeTruthy();
    expect(strip()).toContain(`On this ${DEVICE} and 3 connected computers`);
    expect(strip()).not.toContain('Only you can open');
  });

  it('can be removed after a question, and say so when that fails', async () => {
    const removeDevice = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('OpenBook request failed (403 Forbidden): not here'));
    await open(some, {client: {removeDevice}});
    const press = async () => {
      fireEvent.click(screen.getByRole('button', {name: 'Remove PC'}));
      const ask = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'));
      expect(ask.textContent).toContain('It can no longer open this library.');
      fireEvent.click(within(ask).getByRole('button', {name: 'Remove'}));
    };
    await press();
    await waitFor(() => expect(removeDevice).toHaveBeenCalledWith('d-ann'));
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-access-computers'));
    await press();
    expect((await within(screen.getByRole('region', {name: 'Computers'})).findByRole('alert')).textContent).toContain('not here');
  });
});
