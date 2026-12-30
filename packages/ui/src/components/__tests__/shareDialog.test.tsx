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
const enable = vi.fn(async () => undefined);
vi.mock('@/providers', async (orig) => {
  const actual = await orig<typeof import('@/providers')>();
  return {...actual, useForwarding: () => ({...actual.useForwarding(), ...at, enable, ...(at.needsTurn && {enabled: true, claimRefusal: 'unverified'})}) as unknown as ReturnType<typeof actual.useForwarding>};
});

beforeEach(() => {Object.assign(at, address); enable.mockClear();});
afterEach(() => {cleanup(); localStorage.clear(); closeKitPanel({keepPane: true});});

const grant = (email: string | null, over: Partial<PageAcl> = {}): PageAcl =>
  ({pageId: 'p1', subject: null, email, issuer: 'https://account.book.pub', level: 'read', invitedBy: null, createdAt: '', ...over});
const member = (email: string, role: Member['role'] = 'viewer') => ({subject: `iss#${email}`, email, role, status: 'active'}) as Member;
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
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {visibility: 'inherit'});
    await act(async () => {fireEvent.click(radio(/^Only people/));});
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {visibility: 'restricted', under: true});
  });

  it('shows “Anyone signed in” only while the page has it', async () => {
    const client = await dialog({settings: {visibility: 'authenticated'}});
    expect(labels()).toContain('Anyone signed in');
    expect(radio(/^Anyone signed in/).textContent).toContain('you can’t choose this again');
    expect(says()).toBe('Anyone signed in can open it.');
    await act(async () => {fireEvent.click(radio(/^Members/));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'inherit'});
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

  it('doesn’t say so of an address that wasn’t read, or that belongs to another library', async () => {
    at.siteVisibility = null;
    await dialog({settings: {visibility: 'public'}});
    expect(says()).toBe('Anyone with the link can read it. No sign-in needed.');
    cleanup();
    Object.assign(at, {siteVisibility: 'restricted', otherLibrary: 'https://other.example'});
    await dialog({settings: {visibility: 'public'}});
    expect(document.body.textContent).not.toContain('rae.book.cloud');
    expect(screen.queryByRole('button', {name: 'Turn on web address'})).toBeNull();
  });

  it('says what holds until the library has an owner', async () => {
    await dialog({info: {ownerSubject: null, claimed: false}});
    expect(await screen.findByText(/^These settings take effect once this library has an owner\..*Library default now: anyone who can reach it can view\.$/)).toBeTruthy();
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
    expect(screen.getByRole('alert').textContent).toBeTruthy();
    expect(screen.getByRole('button', {name: 'Cancel'})).toBeTruthy();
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
      [{settings: {visibility: 'restricted' as const}}, /signed-out visitors cannot reach it until this page is public/i, 0],
      [{settings: {visibility: 'public' as const}, info: {guestAccess: 'off' as const}}, /signed-out visitors cannot reach the form/, 1],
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
