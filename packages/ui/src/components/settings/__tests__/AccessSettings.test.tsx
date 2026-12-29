import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import type {AccessSummary, AgentTokenMeta, DataClient, InstanceInfo, Member, ServerControls} from '@book.dev/sdk';
import AccessSettings from '../AccessSettings';
import {DataProvider} from '@/data/DataProvider';
import {HudProvider, I18nProvider, PlatformCapabilitiesProvider, useHud, type PlatformCapabilities} from '@/providers';

const OWNER = 'https://account.example#ana';
const web = {supported: true, enabled: false, status: 'idle', host: null as string | null, errorClass: null as string | null, siteVisibility: null as string | null};
const account = {connected: true, activeAccountId: 'a', accounts: [{id: 'a', name: 'ana@example.com', subject: OWNER}]};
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
  ownerSubject: OWNER, guestAccess: 'read', defaultVisibility: 'members', members: [], pageGrants: [], openPages: [], forms: [], ...s,
  agents: {enabled: true, remote: false, edits: 'suggest', directPages: [], tokens: [], ...s.agents},
});

const you = {kind: 'user', subject: OWNER, issuer: '', name: 'Ana Ortiz', email: 'ana@example.com', verifiedVia: 'jws'};
const desktop = (published = false): PlatformCapabilities => ({
  serverControls: {info: async () => ({managed: true, running: true, address: null, published}), publish: async () => ({})} as unknown as ServerControls,
});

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
  if (!(summary instanceof Error)) await screen.findByRole('region', {name: 'People'});
  return client;
}
const row = (name: string | RegExp) => screen.getAllByText(name).map((e) => e.closest('li')).find(Boolean)!.textContent;
const strip = () => screen.getAllByRole('status')[0].textContent;

beforeEach(() => {
  Object.assign(web, {supported: true, enabled: false, status: 'idle', host: null, errorClass: null, siteVisibility: null});
  Object.assign(account, {connected: true, activeAccountId: 'a', accounts: [{id: 'a', name: 'ana@example.com', subject: OWNER}]});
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
    expect(row('maya@example.com')).toContain('Whole library · Can edit 1 pageCan view');
    expect(row('new@example.com')).toContain('Whole library · Invited, hasn’t opened it yetCan view');
    expect(row('gone@example.com')).toMatch(/Suspended$/);
    fireEvent.click(screen.getByRole('button', {name: 'Show all 6'}));
    expect(row('kim')).toContain('1 pageCan edit');
    expect(row('jon@example.com')).toContain('1 page · Invited, hasn’t opened it yetCan view');
    expect(screen.getAllByText('maya@example.com')).toHaveLength(1);
  });

  it('keeps a suspended member with a shared page among those with access', async () => {
    await open(summaryOf({
      members: [member({email: 'gone@example.com', subject: 'x#gone', status: 'suspended'})],
      pageGrants: [grant('Notes', {subject: 'x#gone'})],
    }));
    expect(row('gone@example.com')).toContain('1 pageCan view');
    expect(row('gone@example.com')).not.toContain('Suspended');
  });

  it('never folds open pages and forms away with the people', async () => {
    await open(summaryOf({
      members: Array.from({length: 9}, (_, i) => member({email: `p${i}@example.com`})),
      openPages: [
        {page: page('Guide'), visibility: 'public', listed: true},
        {page: page('Hidden'), visibility: 'public', listed: false},
        {page: page('Staff'), visibility: 'authenticated', listed: true},
      ],
      forms: [{id: 'f', page: page('Sign-up'), kind: 'database', accepting: true}],
    }));
    expect(screen.queryByText('p7@example.com')).toBeNull();
    expect(row('Anyone with the link')).toContain('2 pagesCan view');
    expect(row('Anyone signed in to OpenBook')).toContain('1 pageCan view');
    expect(row('Forms')).toContain('1 formCan add answers');
  });

  it('says when the library default opens every page, and who it opens them for', async () => {
    await open(summaryOf({defaultVisibility: 'public'}));
    expect(row('Anyone with the link')).toContain('Whole libraryCan view');
    cleanup();
    // Guests are off: a public page is then for people who sign in.
    await open(summaryOf({defaultVisibility: 'public', guestAccess: 'off'}));
    expect(screen.queryByText('Anyone with the link')).toBeNull();
    expect(row('Anyone signed in to OpenBook')).toContain('Whole library');
  });

  it('lists the pages behind a row, and opens one', async () => {
    await open(summaryOf({
      pageGrants: [grant('Plan', {subject: 'x#kim'}, 'write'), grant('Old', {subject: 'x#kim'}, 'read', true)],
    }));
    fireEvent.click(screen.getByRole('button', {name: 'kim, 2 pages: Can edit'}));
    const dialog = await screen.findByRole('dialog', {name: 'kim'});
    expect(within(dialog).getByText('Can view · In Trash')).toBeTruthy();
    // A page in the trash can't be opened from here.
    expect(within(dialog).queryByRole('button', {name: /Old/})).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', {name: /Plan/}));
    expect(selectPage).toHaveBeenCalledWith('id-Plan');
  });
});

describe('agents and apps', () => {
  it('shows each app with what it may do, and which pages it changes right away', async () => {
    await open(summaryOf({agents: {
      enabled: true, remote: true, edits: 'suggest', directPages: [page('Scratch')],
      tokens: [token({lastUsedAt: new Date(Date.now() - 120_000).toISOString()}), token({name: 'Desk', scope: 'read', remote: true})],
    }}));
    expect(row('Claude Code')).toContain('Read & write · Last used 2 minutes ago');
    expect(row('Desk')).toContain('Read only · Also over the web · Not used yet');
    expect(row('Changes to existing pages wait for you')).toContain('create new pages and rows right away');
    expect(row('Pages apps can change right away')).toContain('1 page');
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
    expect(strip()).toContain('On the web: you, 2 people, 1 public link, 1 app');
    expect(row('amber.example')).toContain('Opens only what you share.');
  });

  it('leaves out links and apps while the address asks everyone to sign in', async () => {
    online();
    web.siteVisibility = 'restricted';
    await open(shared);
    expect(strip()).toContain('On the web: you, 2 people');
    expect(strip()).not.toMatch(/link|app/);
    expect(row('amber.example')).toContain('only for people who sign in');
  });

  it('explains why the address is offline', async () => {
    Object.assign(web, {enabled: true, status: 'reconnecting', host: 'amber.example'});
    await open(shared);
    expect(strip()).toContain('OpenBook keeps trying to reconnect.');
    cleanup();
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await open(shared);
    expect(strip()).toContain('No internet connection.');
    offline.mockRestore();
    cleanup();
    account.connected = false;
    await open(shared, {platform: desktop(true)});
    expect(strip()).toContain('Sign in to your account again');
    expect(strip()).toContain('other devices on this network can open');
  });

  it('stays private on this computer, and says what waits for the web address', async () => {
    await open(shared);
    expect(strip()).toMatch(/^Only on this (Mac|computer)You and 2 apps can open this library\. What you shared opens once the web address is on\.$/);
    expect(row('Other devices on this network')).toMatch(/Off$/);
  });

  it('shows that other devices on the network get in', async () => {
    await open(shared, {platform: desktop(true)});
    expect(strip()).toContain('On this network');
    expect(row('Other devices on this network')).toContain('They can view the page');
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
  });

  it('warns about a server without an owner, and leaves its address and network to it', async () => {
    await open(summaryOf({ownerSubject: null, guestAccess: 'write'}), {address: 'https://books.example', info: {ownerSubject: null}});
    expect(row('Everyone who can reach this server')).toContain('Whole libraryCan edit');
    expect(screen.queryByRole('region', {name: 'Web address'})).toBeNull();
    expect(screen.queryByRole('region', {name: 'This network'})).toBeNull();
  });

  it('says that a library in the browser stays there', async () => {
    web.supported = false;
    await open(summaryOf({ownerSubject: null}), {platform: {browserLocalLibrary: true}, info: {ownerSubject: null}});
    expect(strip()).toContain('Only in this browser');
    expect(screen.queryByRole('button', {name: 'Manage: Agents and apps'})).toBeNull();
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

  it('offers another try, and shows no old rows meanwhile', async () => {
    const client = await open(summaryOf());
    client.getAccessSummary.mockRejectedValueOnce(failed('500 Internal Server Error'));
    fireEvent.focus(window);
    fireEvent.click(await screen.findByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('region', {name: 'People'})).toBeTruthy();
  });
});
