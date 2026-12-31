import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {guestPrincipal, type DataClient, type InstanceInfo, type Member, type PageAcl, type PageSharing, type PageVisibilitySettings, type SharingStop, type SiteVisibility} from '@book.dev/sdk';
import ShareDialog from '../ShareDialog';
import {closeKitPanel, getKitPanel} from '@/blockeditor/kit/kitPanel';
import {DataProvider} from '@/data/DataProvider';
import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import {ConfirmProvider, HudProvider, I18nProvider, useHud} from '@/providers';

/** This computer's web address, and what its account says. */
const address = {
  supported: true, publishedHost: 'rae.book.cloud' as string | null, siteVisibility: 'published' as SiteVisibility | null, otherLibrary: null as string | null, waitsFor: null as object | null, needsTurn: null as object | null,
};
const at = {...address};
const enable = vi.fn<(mayMove?: unknown, stillSo?: () => Promise<boolean>) => Promise<void>>(async () => undefined);
vi.mock('@/providers', async (orig) => {
  const actual = await orig<typeof import('@/providers')>();
  return {...actual, useForwarding: () => ({...actual.useForwarding(), ...at, enable, ...(at.needsTurn && {enabled: true, claimRefusal: 'unverified'})}) as unknown as ReturnType<typeof actual.useForwarding>};
});

beforeEach(() => {Object.assign(at, address); enable.mockClear();});
afterEach(() => {cleanup(); localStorage.clear(); closeKitPanel({keepPane: true});});

const grant = (email: string | null, over: Partial<PageAcl> = {}): PageAcl =>
  ({pageId: 'p1', subject: null, email, issuer: 'https://account.book.pub', level: 'read', invitedBy: null, createdAt: '', ...over});
const member = (email: string, role: Member['role'] = 'viewer') => ({subject: `iss#${email}`, email, role, status: 'active'}) as Member;
const none = {pages: 0, rows: 0};
const under = {pages: 0, rows: 0, names: [], leftOut: [], allowed: true};
const stopping = (over: Partial<SharingStop> = {}): SharingStop => ({visibility: 'members', usual: true, ends: null, above: {names: [], more: 0}, under: {pages: 0, rows: 0}, stay: 0, forms: 0, ...over});
const form = ({props = {}, fields = [{id: 'name', kind: 'text', columnId: 'name-column'}], databaseId = 'responses'}: {props?: object; fields?: object[]; databaseId?: string | null} = {}) => ({
  id: 'p1', name: 'Sign-ups',
  data: {blockdoc: {blocks: [{id: 'form-block', type: 'form', props: {enabled: true, submissionKey: 'private-key', ...(databaseId ? {databaseId} : {}), schema: {fields}, ...props}}]}},
});

interface World {
  settings?: Partial<PageVisibilitySettings>;
  grants?: PageAcl[];
  sharing?: Partial<PageSharing> | null;
  info?: Partial<InstanceInfo>;
  members?: Member[];
  page?: object | null;
  client?: object;
  canManage?: boolean;
}
const Where = () => {
  const {hud} = useHud();
  return <output data-testid="where">{`${hud.settings.open} ${hud.settings.tab}`}</output>;
};

/** The open dialog. The client keeps what the dialog stores. */
async function dialog({settings = {}, grants = [], sharing = {}, info = {}, members = [], page = {id: 'p1', name: 'Plan', data: {}}, client: over = {}, canManage}: World = {}) {
  let now: PageVisibilitySettings = {visibility: 'inherit', listed: true, under: false, ownAccess: false, above: null, ...settings};
  let people = grants;
  let ended = false;
  const client = {
    getPage: async () => page,
    getInstanceInfo: async () => ({guestAccess: 'read', ownerSubject: 'iss#o', claimed: true, trustedIssuers: [], audience: null, defaultVisibility: 'members', you: guestPrincipal('Rae'), ...info}),
    getAccessSummary: async () => ({guestAccess: 'read', defaultVisibility: 'members', ...info, pagesBy: {usual: none, public: none, authenticated: none, members: none, restricted: none}}),
    listMembers: async () => members,
    getPageVisibility: vi.fn(async () => now),
    listPageAcl: async () => people,
    getPageSharing: async () => {
      if (!sharing) throw new Error('404');
      return {people: under, visibility: under, above: [], moreAbove: 0, ...sharing, ...(ended ? {stop: undefined} : {})};
    },
    setPageVisibility: vi.fn(async (_id: string, update: Partial<PageVisibilitySettings>) => (now = {...now, ...update})),
    sharePage: vi.fn(async (_id: string, who: string, level: 'read' | 'write', all?: boolean) => {
      people = [...people.filter(({email}) => email !== who), grant(who, {level, under: all})];
      return people[people.length - 1];
    }),
    unsharePage: vi.fn(async (_id: string, {email}: {email?: string}) => {people = people.filter((one) => one.email !== email);}),
    stopSharing: vi.fn(async () => {ended = true; people = []; now = {...now, visibility: 'inherit'};}),
    ...over,
  };
  render(
    <I18nProvider><HudProvider>
      <DataProvider client={client as unknown as DataClient}><ConfirmProvider><ShareDialog pageId="p1" canManage={canManage} /></ConfirmProvider></DataProvider>
      <Where />
    </HudProvider></I18nProvider>,
  );
  await act(async () => {fireEvent.click(screen.getByLabelText('Share'));});
  await waitFor(() => expect(screen.getByRole('dialog').querySelector('[aria-busy=true][data-testid=share-dialog-body]')).toBeNull());
  return client;
}
const box = () => screen.getByRole('dialog');
const plain = (text: string | null | undefined) => (text ?? '').replace(/[\u2068\u2069]/g, '');
/** The line under the title. */
const says = () => plain(document.getElementById(box().getAttribute('aria-describedby')!)?.textContent);
const radios = () => within(screen.getByRole('radiogroup', {name: 'Who can open this page?'})).getAllByRole('radio');
const radio = (name: RegExp) => within(screen.getByRole('radiogroup', {name: 'Who can open this page?'})).getByRole('radio', {name});
const press = async (name: string | RegExp) => {await act(async () => {fireEvent.click(screen.getByRole('button', {name}));});};
const labels = () => radios().map((one) => one.querySelector('.break-words')!.textContent);

describe('who can open the page', () => {
  it('offers three choices, marks the usual one, and says who that is', async () => {
    await dialog({members: [member('ann@example.com'), member('bo@example.com')]});
    expect(screen.getByRole('heading').textContent).toMatch(/^Share “.?Plan.?”$/);
    expect(labels()).toEqual(['Only people I add', 'Members of this library', 'Anyone with the link']);
    expect(radio(/^Members/).getAttribute('aria-checked')).toBe('true');
    expect(radio(/^Members/).textContent).toBe('Members of this libraryusual for this library2 people');
    await waitFor(() => expect(says()).toBe('Only members of this library can open it.'));
    expect(screen.queryByRole('button', {name: 'Stop sharing'})).toBeNull();
  });

  it('goes on following the library when the usual one is chosen', async () => {
    const client = await dialog({settings: {visibility: 'public'}});
    await act(async () => {fireEvent.click(radio(/^Members/));});
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {visibility: 'inherit', usual: 'members'});
    await act(async () => {fireEvent.click(radio(/^Only people/));});
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {visibility: 'restricted', under: true});
  });

  it('shows “Anyone signed in” only while the page has it', async () => {
    const client = await dialog({settings: {visibility: 'authenticated'}});
    expect(labels()).toContain('Anyone signed in');
    expect(radio(/^Anyone signed in/).textContent).toContain('you can’t choose this again');
    expect(says()).toBe('Anyone signed in can open it.');
    await act(async () => {fireEvent.click(radio(/^Members/));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'inherit', usual: 'members'});
    expect(labels()).not.toContain('Anyone signed in');
    cleanup();
    // Where it is usual, a page can go back to it by following the library.
    await dialog({info: {defaultVisibility: 'authenticated'}});
    expect(radio(/^Anyone signed in/).textContent).toBe('Anyone signed inusual for this library');
  });

  it('only moves with the arrow keys, because every choice takes effect at once', async () => {
    const client = await dialog();
    expect(radios().map((one) => one.tabIndex)).toEqual([-1, 0, -1]);
    radio(/^Members/).focus();
    fireEvent.keyDown(document.activeElement!, {key: 'ArrowDown'});
    expect(document.activeElement).toBe(radio(/^Anyone with the link/));
    fireEvent.keyDown(document.activeElement!, {key: 'ArrowDown'});
    expect(document.activeElement).toBe(radio(/^Only people/));
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    await act(async () => {fireEvent.click(document.activeElement!);});
    expect(client.setPageVisibility).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{guestAccess: 'off'}, 'published', 'This library is closed to people who aren’t signed in.'],
    [{}, 'restricted', 'At rae.book.cloud, everyone has to sign in.'],
  ] as const)('says when the library or its address keeps them out: %o, %s', async (info, siteVisibility, text) => {
    at.siteVisibility = siteVisibility;
    await dialog({settings: {visibility: 'public'}, info});
    await waitFor(() => expect(says()).toBe('It’s set to anyone with the link, but people who aren’t signed in can’t open it yet.'));
    expect(screen.getByText(new RegExp(text)).textContent).toContain(text);
    await press('Change this in Settings');
    expect(screen.getByTestId('where').textContent).toBe('true access');
  });

  it('claims nothing of an address that wasn’t read', async () => {
    at.siteVisibility = null;
    await dialog({settings: {visibility: 'public'}});
    expect(says()).toBe('It’s set to anyone with the link. OpenBook can’t tell right now whether the web address lets them in.');
    cleanup();
    // Closed is closed, whatever the address does.
    await dialog({settings: {visibility: 'public'}, info: {guestAccess: 'off'}});
    expect(says()).toMatch(/can’t open it yet\.$/);
  });

  it('says nothing of the address of another library', async () => {
    Object.assign(at, {siteVisibility: 'restricted', otherLibrary: 'https://other.example'});
    await dialog({settings: {visibility: 'public'}});
    expect(document.body.textContent).not.toContain('rae.book.cloud');
    expect(screen.queryByRole('button', {name: 'Turn on web address'})).toBeNull();
  });

  it('says what holds until the library has an owner', async () => {
    await dialog({info: {ownerSubject: null, claimed: false}});
    const notice = /^These choices start to count once this library has an owner\. Until then, anyone who can reach the library can read every page\.$/;
    expect(await screen.findByText(notice)).toBeTruthy();
    // No choice has a second line then: it wouldn’t be true yet.
    expect(radios().map((one) => one.textContent)).toEqual(['Only people I add', 'Members of this libraryusual for this library', 'Anyone with the link']);
    cleanup();
    // Not even that only you can open it, and also with people added.
    for (const grants of [[], [grant('ann@example.com')]]) {
      await dialog({settings: {visibility: 'restricted'}, info: {ownerSubject: null, claimed: false}, grants});
      expect(says()).toBe('This library has no owner yet.');
      expect(screen.getByText(notice)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/Nobody else|not change/);
      cleanup();
    }
  });

  it.each([
    ['restricted', 'Only the people it’s shared with and the people who manage this library can open it.'],
    ['members', 'Members of this library and the people added to it can open it.'],
  ] as const)('doesn’t take people it isn’t told about for nobody: %s', async (visibility, line) => {
    await dialog({canManage: false, settings: {visibility}, client: {listPageAcl: async () => {throw new Error('OpenBook request failed (403 Forbidden)');}}});
    expect(says()).toBe(line);
  });

  it.each(['listPageAcl', 'getPageSharing', 'getInstanceInfo'])('claims and offers nothing while a part of it can’t be loaded: %s', async (part) => {
    let works = false;
    const client = {listPageAcl: async () => [grant('ann@example.com')], getPageSharing: async () => ({people: under, visibility: under, above: [], moreAbove: 0}), getInstanceInfo: async () => ({guestAccess: 'read', ownerSubject: 'iss#o', claimed: true, defaultVisibility: 'members', you: guestPrincipal('Rae')})};
    const answer = client[part as keyof typeof client] as () => Promise<unknown>;
    await dialog({client: {...client, [part]: async () => {
      if (!works) throw new Error('OpenBook request failed (500 Internal Server Error)');
      return answer();
    }}});
    expect(says()).toBe('');
    expect(screen.getByRole('alert').textContent).toBe('OpenBook couldn’t load who can open this page.');
    expect(within(box()).getAllByRole('button').map((one) => one.textContent)).toEqual(['Try again', 'Close']);
    works = true;
    await press('Try again');
    expect(says()).toBe('Shared with 1 person, and members of this library.');
  });

  it('never opens the page by a choice that said something else', async () => {
    let usual = 'members';
    const info = () => ({guestAccess: 'read', ownerSubject: 'iss#o', claimed: true, defaultVisibility: usual, you: guestPrincipal('Rae')});
    const client = await dialog({settings: {visibility: 'restricted'}, client: {getInstanceInfo: async () => info()}});
    usual = 'public';
    await act(async () => {fireEvent.click(radio(/^Members/));});
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Someone changed who can open this page in the meantime, so nothing was saved. Check it, then choose again.');
    expect(radio(/^Only people/).getAttribute('aria-checked')).toBe('true');
    expect(radio(/^Anyone with the link/).textContent).toContain('usual for this library');
    await act(async () => {fireEvent.click(radio(/^Members/));});
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {visibility: 'members'});
    // Whatever is changed, the library's part is read again with it.
    usual = 'authenticated';
    await act(async () => {fireEvent.click(radio(/^Only people/));});
    expect(radio(/^Anyone with the link/).textContent).not.toContain('usual for this library');
    // The server looks as well, at the moment it writes.
    usual = 'members';
    await act(async () => {fireEvent.click(radio(/^Anyone with the link/));});
    client.setPageVisibility.mockRejectedValueOnce(new Error('OpenBook request failed (409 Conflict): who can usually open this page has changed'));
    await act(async () => {fireEvent.click(radio(/^Members/));});
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {visibility: 'inherit', usual: 'members'});
    expect(screen.getByRole('alert').textContent).toMatch(/^Someone changed who can open this page/);
    expect(radio(/^Anyone with the link/).getAttribute('aria-checked')).toBe('true');
  });

  it('drops a question once something else is changed', async () => {
    await dialog({
      settings: {visibility: 'public', under: true}, grants: [grant('ann@example.com', {under: false})],
      sharing: {people: {...under, pages: 1}, visibility: {...under, pages: 1}, othersLose: {restricted: {pages: 1, gone: 0}}},
    });
    await act(async () => {fireEvent.click(radio(/^Only people/));});
    expect(screen.getByText('Change to “Only people I add”?')).toBeTruthy();
    await press('Remove ann@example.com');
    expect(screen.queryByText('Change to “Only people I add”?')).toBeNull();
    expect(radio(/^Anyone with the link/).getAttribute('aria-checked')).toBe('true');
  });

  it('reads the library again once it has an address', async () => {
    Object.assign(at, {publishedHost: null, siteVisibility: null});
    let owner: string | null = null;
    await dialog({grants: [grant('ann@example.com')], client: {getInstanceInfo: async () => ({guestAccess: 'read', ownerSubject: owner, claimed: !!owner, defaultVisibility: 'members', you: guestPrincipal('Rae')})}});
    expect(says()).toBe('This library has no owner yet.');
    owner = 'iss#o';
    Object.assign(at, {publishedHost: 'rae.book.cloud', siteVisibility: 'published'});
    fireEvent.change(screen.getByLabelText('Add people'), {target: {value: 'b'}}); // renders again
    await waitFor(() => expect(says()).toBe('Shared with 1 person, and members of this library.'));
  });

  it('is only told to somebody who can’t change it', async () => {
    await dialog({canManage: false, settings: {visibility: 'public'}, grants: [grant('ann@example.com', {level: 'write'})], sharing: {stop: stopping()}});
    expect(says()).toBe('Anyone with the link can read it. No sign-in needed.');
    expect(within(box()).getByText('ann@example.com').closest('li')!.textContent).toContain('Can edit');
    for (const role of ['radiogroup', 'combobox', 'switch'] as const) expect(within(box()).queryByRole(role)).toBeNull();
    expect(within(box()).getAllByRole('button').map((one) => one.textContent)).toEqual(['Copy link', 'Close']);
  });

  it('shows what went wrong beside what was changed, and what really holds', async () => {
    await dialog({client: {setPageVisibility: async () => {throw new Error('failed to fetch');}}});
    await act(async () => {fireEvent.click(radio(/^Anyone with the link/));});
    expect(screen.getByRole('alert').textContent).toBeTruthy();
    expect(radio(/^Members/).getAttribute('aria-checked')).toBe('true');
  });

  it('says that it can’t be loaded', async () => {
    await dialog({client: {getPageVisibility: async () => {throw new Error('500');}}});
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });
});

describe('adding people', () => {
  const add = async (who: string) => {
    fireEvent.change(screen.getByLabelText('Add people'), {target: {value: who}});
    await press('Add');
  };

  it('says that nothing was sent, with the link', async () => {
    const client = await dialog();
    await add('ann@example.com');
    expect(client.sharePage).toHaveBeenCalledWith('p1', 'ann@example.com', 'read', true);
    const note = screen.getByText('OpenBook doesn’t send email.').closest('[role=status]')!;
    expect(note.textContent).toContain('Send ann@example.com the link. They sign in with that address to open the page.');
    expect(within(note as HTMLElement).getByRole('button', {name: 'Copy link'})).toBeTruthy();
    expect(screen.getAllByRole('button', {name: 'Copy link'})).toHaveLength(1);
    expect(screen.getByText('Hasn’t signed in yet')).toBeTruthy();
    expect(says()).toBe('Shared with 1 person, and members of this library.');
    // It goes with the person it is about.
    await press('Remove ann@example.com');
    expect(client.unsharePage).toHaveBeenCalledWith('p1', {email: 'ann@example.com'});
    expect(screen.queryByText('OpenBook doesn’t send email.')).toBeNull();
  });

  it.each(['restricted', 'inherit', 'public'] as const)('has one order, with or without people: %s', async (visibility) => {
    const order = () => [...box().querySelectorAll('h2, [role=radiogroup], input[type=email], ul[aria-label], [role=switch]')].map((one) => one.getAttribute('aria-label') ?? one.tagName);
    const page = {pages: 1, rows: 0, names: [{id: 'a', name: 'A', row: false}], leftOut: [], allowed: true};
    const world = {settings: {visibility}, sharing: {people: page, visibility: page, stop: stopping()}};
    const all = ['H2', 'Who can open this page?', 'What to share', 'INPUT', 'Hide from navigation and search'];
    await dialog(world);
    expect(order()).toEqual(all);
    cleanup();
    await dialog({...world, grants: [grant('ann@example.com')]});
    expect(order()).toEqual([...all.slice(0, 4), 'People with access', all[4]]);
    // The foot has actions only.
    expect(screen.getByRole('button', {name: 'Stop sharing'}).parentElement!.textContent).toBe('Stop sharingCopy link');
  });

  it('folds a longer list, not the question', async () => {
    await dialog({grants: ['ann', 'bo', 'cy', 'di'].map((name) => grant(`${name}@example.com`))});
    const rows = () => within(screen.getByRole('list', {name: 'People with access'})).getAllByRole('listitem');
    expect(rows()).toHaveLength(3);
    expect(radios()).toHaveLength(3);
    await press('Show everyone');
    expect(rows()).toHaveLength(5);
    await press('Show fewer');
    expect(rows()).toHaveLength(3);
    // Whoever was just added has to be there to see.
    await add('eve@example.com');
    expect(within(box()).getByText('eve@example.com', {selector: 'li *'})).toBeTruthy();
  });

  it('can change what they can do', async () => {
    const client = await dialog({settings: {visibility: 'restricted'}, grants: [grant('ann@example.com')], members: [member('di@example.com', 'admin')]});
    expect(radio(/^Only people/).textContent).toBe('Only people I addNobody else, except admins');
    fireEvent.click(screen.getByRole('combobox', {name: 'What ann@example.com can do'}));
    await act(async () => {fireEvent.click(screen.getByRole('option', {name: 'Can edit'}));});
    expect(client.sharePage).toHaveBeenCalledWith('p1', 'ann@example.com', 'write');
  });

  it('lists the members where they can open it too', async () => {
    await dialog({grants: [grant('zoe@example.com')], members: ['ann', 'bo', 'cy', 'di'].map((name) => member(`${name}@example.com`))});
    expect(within(screen.getByRole('list', {name: 'People with access'})).getByText('Members of this library').closest('li')!.textContent).toBe('4Members of this libraryann@example.com, bo@example.com, cy@example.com, 1 more personCan view');
  });
});

describe('stopping to share', () => {
  const grants = [grant('ann@example.com', {level: 'write'}), grant('bo@example.com')];

  it('says what ends before it does, and starts on the safe answer', async () => {
    const client = await dialog({
      settings: {visibility: 'public', under: true}, grants,
      sharing: {stop: stopping({ends: 'public', above: {names: ['cy@example.com'], more: 1}, under: {pages: 2, rows: 1}, stay: 1, forms: 2, you: true})}, page: form(),
    });
    await press('Stop sharing');
    expect(plain(screen.getByRole('heading').textContent)).toBe('Stop sharing “Sign-ups”?');
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Cancel'}));
    const list = screen.getByRole('list', {name: 'This ends:'});
    expect(within(list).getAllByRole('listitem').map((one) => one.textContent)).toEqual([
      'The link for anyonePeople who aren’t signed in can’t open the page any more.', 'Aann@example.comCan edit', 'Bbo@example.comCan view',
      '2People added to pages abovecy@example.com, 1 more person', '32 pages under it, 1 database rowThey are no longer shared from here.',
    ]);
    for (const text of [
      'Members of this library can still open it, because that is usual for this library.', '1 page under it is shared on its own, and stays so.',
      'Forms in this page stop for people who aren’t signed in.', 'Links to forms keep working. You can turn them off in the database.', 'You won’t be able to open it yourself any more.',
    ]) expect(screen.getByText(text)).toBeTruthy();
    expect(client.stopSharing).not.toHaveBeenCalled();
    await press('Cancel');
    expect(plain(screen.getByRole('heading').textContent)).toBe('Share “Sign-ups”');
    expect(document.activeElement).toBe(box());

    await press('Stop sharing');
    await press('Stop sharing');
    expect(client.stopSharing).toHaveBeenCalledWith('p1');
    expect(says()).toBe('Only members of this library can open it.');
    expect(screen.queryByRole('button', {name: 'Stop sharing'})).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Sharing has stopped.');
  });

  it.each([
    [grants, 'The people you added have been removed. '],
    [[], 'This page now follows the library. '],
  ])('says before and after that everyone can still open it, where that is usual', async (people, first) => {
    await dialog({info: {defaultVisibility: 'public'}, grants: people, sharing: {stop: stopping({visibility: 'public', under: {pages: 1, rows: 0}})}});
    await press('Stop sharing');
    expect(screen.getByText('Anyone with the link can still open this page, because pages in this library are usually open to everyone. To close this page, choose “Only people I add”.')).toBeTruthy();
    await press('Stop sharing');
    const said = screen.getByText(`${first}Anyone with the link can still open this page, because pages in this library are usually open to everyone.`);
    expect(said.className).not.toContain('sr-only');
    expect(says()).toBe('Anyone with the link can open it, as is usual for this library.');
  });

  it('stays at the question when it fails', async () => {
    await dialog({grants, sharing: {stop: stopping()}, client: {stopSharing: async () => {throw new Error('403');}}});
    await press('Stop sharing');
    await press('Stop sharing');
    expect(screen.getByRole('alert').textContent).toBe('You don’t have permission to change sharing for this page. The page is still shared.');
    expect(screen.getByRole('button', {name: 'Cancel'})).toBeTruthy();
  });

  it('says so too where anyone signed in can still open it', async () => {
    await dialog({info: {defaultVisibility: 'authenticated'}, grants, sharing: {stop: stopping({visibility: 'authenticated'})}});
    await press('Stop sharing');
    await press('Stop sharing');
    expect(screen.getByRole('status').textContent).toBe('Sharing has stopped. Anyone signed in can still open it, because that is usual for this library.');
  });

  /** The server does it, and the answer never comes. What is read after that is up to `reads`. */
  const lost = async (reads: () => Promise<never> | null, answers = false) => {
    let ended = false;
    let people = grants;
    const client = await dialog({grants, client: {
      listPageAcl: async () => people,
      getPageSharing: async () => ({people: under, visibility: under, above: [], moreAbove: 0, ...(people.length ? {stop: stopping()} : {})}),
      getPageVisibility: async () => (ended ? await reads() : null) ?? {visibility: 'inherit', listed: true, under: false, ownAccess: false, above: null},
      sharePage: async (_id: string, who: string) => {people = [grant(who)];},
      stopSharing: async () => {
        ended = true;
        people = [];
        if (!answers) throw new Error('Failed to fetch');
      },
    }});
    await press('Stop sharing');
    await press('Stop sharing');
    return client;
  };

  it('looks what holds when the answer is lost, and doesn’t ask again later', async () => {
    await lost(() => null);
    expect(screen.getByRole('status').textContent).toBe('Sharing has stopped.');
    expect(says()).toBe('Only members of this library can open it.');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Add people'), {target: {value: 'cy@example.com'}});
    await press('Add');
    expect(screen.queryByRole('button', {name: 'Cancel'})).toBeNull();
    expect(says()).toBe('Shared with 1 person, and members of this library.');
  });

  it('takes a missing answer for no answer', async () => {
    let missing = false;
    await dialog({settings: {visibility: 'public'}, sharing: {stop: stopping({ends: 'public'})}, client: {
      stopSharing: async () => {
        missing = true;
        throw new Error('500');
      },
      getPageSharing: async () => {
        if (missing) throw new Error('404');
        return {people: under, visibility: under, above: [], moreAbove: 0, stop: stopping({ends: 'public'})};
      },
    }});
    await press('Stop sharing');
    await press('Stop sharing');
    expect(screen.getByRole('status').textContent).toBe('OpenBook couldn’t check whether sharing has stopped. Open Share again to see.');
  });

  it('says that it doesn’t know when nothing can be read either', async () => {
    let down = true;
    await lost(() => (down ? Promise.reject(new Error('Failed to fetch')) : null));
    expect(within(box()).getAllByRole('alert').map((one) => one.textContent)).toEqual(['OpenBook couldn’t check whether sharing has stopped. Open Share again to see.']);
    expect(says()).toBe('');
    down = false;
    await press('Try again');
    expect(screen.getByRole('status').textContent).toBe('Sharing has stopped.');
  });

  it.each([
    [true, 'Sharing has stopped.'], [false, 'OpenBook couldn’t check whether sharing has stopped. Open Share again to see.'],
  ])('says that you can’t open it any more (answered: %s)', async (answered, first) => {
    await lost(() => Promise.reject(new Error('OpenBook request failed (404 Not Found)')), answered);
    expect(box().textContent).toContain(`${first}You can’t open this page any more.`);
    expect(says()).toBe('');
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });
});

describe('a library without a web address', () => {
  beforeEach(() => {Object.assign(at, {publishedHost: null, siteVisibility: null});});

  it('asks for the address first, and lets it be', async () => {
    await dialog({info: {ownerSubject: null, claimed: false}});
    expect(says()).toBe('This library has no web address yet.');
    expect(screen.getByText('This links the library to your OpenBook account. It stays linked when you turn the address off.')).toBeTruthy();
    expect(screen.queryByText(/because of an older setting/)).toBeNull();
    // Signed out, so signing in comes first. The button says both.
    await press('Sign in and turn on web address');
    expect(enable).toHaveBeenCalledTimes(1);
    await press('Not now');
    expect(radios()).toHaveLength(3);
    expect(document.activeElement).toBe(box());
    expect(screen.queryByRole('button', {name: 'Copy link'})).toBeNull();
    await press('Turn on web address');
    expect(says()).toBe('This library has no web address yet.');
  });

  it('says what an older setting would open by it', async () => {
    await dialog({info: {ownerSubject: null, claimed: false, defaultVisibility: 'public'}});
    expect(screen.getByText(/^Pages without a setting of their own then open without signing in/)).toBeTruthy();
  });

  const pagesBy = {usual: {pages: 12, rows: 40}, public: {pages: 2, rows: 0}, authenticated: {pages: 1, rows: 0}, members: {pages: 5, rows: 0}, restricted: {pages: 3, rows: 0}};
  it.each([
    [{guestAccess: 'read', defaultVisibility: 'public', pagesBy}, ['Pages in this library are usually open to everyone. With a web address, anyone can open 14 pages and 40 database rows without signing in.', 'With a web address, anyone with an OpenBook account can open 1 page.']],
    [{guestAccess: 'read', defaultVisibility: 'members', pagesBy: {...pagesBy, authenticated: none}}, ['With a web address, anyone with the link can open the 2 pages shared by link without signing in.']],
    [{guestAccess: 'off', defaultVisibility: 'public', pagesBy: {...pagesBy, usual: {pages: 12, rows: 0}}}, ['With a web address, anyone with an OpenBook account can open 15 pages.']],
    [{guestAccess: 'off', defaultVisibility: 'members', pagesBy: {...pagesBy, public: none, authenticated: none}}, []],
  ])('says what a library that has an owner opens by it: %o', async (summary, lines) => {
    await dialog({client: {getAccessSummary: async () => summary}});
    expect([...box().querySelectorAll('p')].map((one) => one.textContent).filter((text) => text!.includes('web address, any'))).toEqual(lines);
    expect(screen.queryByText(/^This links the library/)).toBeNull();
    await press('Sign in and turn on web address');
    expect(enable).toHaveBeenCalledTimes(1);
  });

  const lines = () => [...box().querySelectorAll('p')].map((one) => one.textContent!).filter((text) => /address, any|then open/.test(text));
  it.each([
    ['members', async () => ({guestAccess: 'write', defaultVisibility: 'members', pagesBy}), ['With a web address, anyone with the link can open the 2 pages shared by link without signing in.', 'With a web address, anyone with an OpenBook account can open 1 page.']],
    // Before there is an owner, only this computer is told.
    ['members', async () => {throw new Error('OpenBook request failed (403 Forbidden)');}, ['Pages set to anyone with the link, or to anyone signed in, then open for those people.']],
    ['public', async () => ({guestAccess: 'write', defaultVisibility: 'public'}), [expect.stringMatching(/^Pages without a setting of their own then open/), 'Pages set to anyone with the link, or to anyone signed in, then open for those people.']],
  ])('counts pages that were shared before the library had an owner: usually %s', async (defaultVisibility, getAccessSummary, said) => {
    await dialog({info: {ownerSubject: null, claimed: false, guestAccess: 'write', defaultVisibility: defaultVisibility as 'members'}, client: {getAccessSummary}});
    expect(lines()).toEqual(said);
  });

  it('reads it again right before, and shows first what is new', async () => {
    let shared = 2;
    enable.mockImplementation(async (_, stillSo) => {held = await stillSo!();});
    let held: boolean | null = null;
    await dialog({client: {getAccessSummary: async () => ({guestAccess: 'read', defaultVisibility: 'members', pagesBy: {...pagesBy, authenticated: none, public: {pages: shared, rows: 0}}})}});
    shared = 3;
    await press('Sign in and turn on web address');
    expect(held).toBe(false);
    expect(lines()).toEqual(['With a web address, anyone with the link can open the 3 pages shared by link without signing in.']);
    expect(screen.getByRole('alert').textContent).toBe('What opens has changed in the meantime. Check it, then choose again.');
    await press('Sign in and turn on web address');
    expect(held).toBe(true);
    enable.mockImplementation(async () => undefined);
  });

  it('doesn’t offer it before that is known', async () => {
    let answer: (summary: object) => void = () => undefined;
    let fails = false;
    await dialog({client: {getAccessSummary: () => (fails ? Promise.reject(new Error('500')) : new Promise((resolve) => {answer = resolve;}))}});
    const button = () => screen.queryByRole('button', {name: /urn on web address/}) as HTMLButtonElement | null;
    expect(button()!.disabled).toBe(true);
    fails = true;
    await act(async () => answer({guestAccess: 'read', defaultVisibility: 'public'})); // an older server doesn't count
    expect(screen.getByRole('alert').textContent).toBe('OpenBook couldn’t check who can open this library, so the web address can’t be turned on now.');
    expect(button()).toBeNull();
    await press('Try again');
    expect(button()).toBeNull();
    fails = false;
    await press('Try again');
    await act(async () => answer({guestAccess: 'read', defaultVisibility: 'members', pagesBy}));
    expect(button()!.disabled).toBe(false);
    expect(enable).not.toHaveBeenCalled();
  });

  it('shows the page where it is shared already', async () => {
    await dialog({grants: [grant('ann@example.com')]});
    expect(within(box()).getByText('ann@example.com')).toBeTruthy();
    expect(screen.queryByText('OpenBook doesn’t send email.')).toBeNull();
  });

  it('says whom to sign in as, instead of offering to turn it on', async () => {
    at.waitsFor = {reason: 'signIn', account: 'mira@example.com', id: null};
    await dialog();
    expect(screen.getByText('The web address is waiting for mira@example.com. Sign in as mira@example.com to turn it on again.')).toBeTruthy();
    expect(screen.queryByRole('button', {name: /urn on web address/})).toBeNull();
    cleanup();
    Object.assign(at, {waitsFor: null, needsTurn: {owner: null}});
    await dialog({info: {localOwner: true}});
    expect(screen.queryByRole('button', {name: 'Turn on web address'})).toBeNull();
    expect(screen.queryByText('Refresh identity')).toBeNull();
  });
});

describe('the rest of the dialog', () => {
  it('starts on the dialog, and leads to Settings → Access', async () => {
    await dialog();
    expect(document.activeElement).toBe(box());
    // Without a ring around all of it.
    expect(box().classList.contains('outline-hidden')).toBe(true);
    expect(screen.queryByRole('tooltip')).toBeNull();
    await press('See all access');
    expect(screen.getByTestId('where').textContent).toBe('true access');
  });

  it('hides a page from navigation and search, except where only added people have it', async () => {
    const client = await dialog({settings: {visibility: 'public'}});
    const hide = () => screen.getByRole('switch', {name: 'Hide from navigation and search'});
    await act(async () => {fireEvent.click(hide());});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {listed: false});
    expect(hide().getAttribute('data-state')).toBe('checked');
    fireEvent.focus(hide().parentElement!.querySelector('button[aria-label="More info"]')!);
    expect((await screen.findByRole('tooltip')).closest('[role=dialog]')).toBeNull();
    cleanup();
    await dialog({settings: {visibility: 'restricted'}});
    expect(hide().hasAttribute('disabled')).toBe(true);
  });

  it('shows the address of a page for anyone with the link', async () => {
    await dialog({settings: {visibility: 'public'}});
    expect((screen.getByLabelText('Address of this page') as HTMLInputElement).value).toMatch(/^[^/:]+(:\d+)?\/\?page=p1$/);
  });

  describe('a form in the page', () => {
    const line = () => box().querySelector('[data-form-public-submissions]');
    const tip = async () => {
      fireEvent.focus(line()!.querySelector('button[aria-label="More info"]')!);
      return (await screen.findByRole('tooltip')).textContent;
    };

    it('says who can send it, and leads to its settings', async () => {
      await dialog({settings: {visibility: 'public'}, page: form()});
      expect(await tip()).toContain('Signed-out visitors can submit at rae.book.cloud.');
      expect(document.body.textContent).not.toContain('private-key');
      await press('Form settings');
      await waitFor(() => expect(getKitPanel()).toEqual({blockId: 'form-block', title: 'Form'}));
    });

    it.each([
      [{settings: {visibility: 'restricted' as const}}, /people who aren’t signed in can’t reach it until this page is shared by link/, 0],
      [{settings: {visibility: 'public' as const}, info: {guestAccess: 'off' as const}}, /it is closed to people who aren’t signed in/, 1],
    ])('says why people who aren’t signed in don’t get to it: %o', async (world, text, blocked) => {
      await dialog({...world, page: form()});
      expect(within(line() as HTMLElement).queryAllByText('Blocked')).toHaveLength(blocked);
      expect(await tip()).toMatch(text);
    });

    it.each([[{databaseId: null}], [{fields: [{id: 'name', kind: 'text'}]}]])('says that it isn’t ready: %o', async (broken) => {
      await dialog({settings: {visibility: 'public'}, page: form(broken)});
      expect(screen.getByText('This form isn\'t ready — bind a database to accept responses').className).toContain(STATUS_INK_CLASS.warn);
    });

    it.each([[{enabled: false}], [{submissionKey: ''}]])('leaves out one that takes no answers: %o', async (props) => {
      await dialog({settings: {visibility: 'public'}, page: form({props})});
      expect(line()).toBeNull();
    });
  });
});
