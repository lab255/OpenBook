import {afterEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {guestPrincipal, type DataClient, type PageAcl, type PageSharing, type PageVisibilitySettings, type SharingKept, type SharingUnder, type SharingUnderAfter} from '@book.dev/sdk';
import ShareDialog from '../ShareDialog';
import {DataProvider} from '@/data/DataProvider';
import {ConfirmProvider, I18nProvider} from '@/providers';

afterEach(() => {cleanup(); localStorage.clear();});

const page = (name: string) => ({id: name, name, row: false});
const under = (over: Partial<SharingUnder> = {}): SharingUnder => ({
  pages: 2, rows: 3, names: [page('Plans'), page('Budget')], leftOut: [{...page('Salaries'), why: 'restricted', under: 1}], allowed: true, ...over,
});
const grant = (email: string, over: Partial<PageAcl> = {}): PageAcl =>
  ({pageId: 'p1', subject: null, email, issuer: 'https://account.book.pub', level: 'read', invitedBy: null, createdAt: '', ...over});

/** By text, without the invisible marks around names. */
const plain = (text: string | RegExp) => screen.getByText(text, {normalizer: (shown) => shown.replace(/[\u2068\u2069]/g, '')});
const WHO = 'Who can open this page?';
const WHAT = 'What to share';
const group = (name: string) => screen.queryByRole('radiogroup', {name});
/** What a group of choices shows as the one that holds. */
const held = (name: string) => within(group(name)!).getAllByRole('radio').find((one) => one.getAttribute('aria-checked') === 'true')?.textContent ?? '';
const ALL = 'With the 2 pages under it';
const ONLY = 'This page only';

/** The dialog on a page with these shares. The client keeps what the dialog stores. */
async function dialog({settings = {}, grants = [], sharing = {}}: {
  settings?: Partial<PageVisibilitySettings>; grants?: PageAcl[]; sharing?: Partial<PageSharing> | null;
} = {}) {
  let now: PageVisibilitySettings = {visibility: 'inherit', listed: true, under: false, ownAccess: false, above: null, ...settings};
  let people = grants;
  const client = {
    getPage: async () => null,
    getInstanceInfo: async () => ({guestAccess: 'read', ownerSubject: 'iss#o', trustedIssuers: [], audience: null, defaultVisibility: 'members', you: guestPrincipal('Rae')}),
    getPageVisibility: async () => structuredClone(now),
    listPageAcl: async () => people,
    getPageSharing: async () => {
      if (!sharing) throw new Error('404');
      return {people: under(), visibility: under(), above: [], moreAbove: 0, ...sharing};
    },
    setPageVisibility: vi.fn(async (_id: string, {underForAll, ...update}: {underForAll?: boolean}) => {
      now = {...now, ...update, ...(underForAll === undefined ? {} : {under: underForAll})};
      if (underForAll !== undefined) people = people.map((one) => ({...one, under: underForAll}));
      return now;
    }),
    sharePage: vi.fn(async (_id: string, email: string, level: 'read' | 'write', all?: boolean) => {
      people = [...people, grant(email, {level, under: all})];
      return people[people.length - 1];
    }),
  };
  render(
    <I18nProvider><DataProvider client={client as unknown as DataClient}><ConfirmProvider><ShareDialog pageId="p1" /></ConfirmProvider></DataProvider></I18nProvider>,
  );
  await act(async () => {fireEvent.click(screen.getByLabelText('Share'));});
  await screen.findByRole('button', {name: 'Copy link'});
  return client;
}
const what = () => held(WHAT);
const choose = async (name: string, option: string) => {
  await act(async () => {fireEvent.click(within(group(name)!).getByRole('radio', {name: new RegExp(option)}));});
};
const add = async (email: string) => {
  fireEvent.change(screen.getByLabelText('Add people'), {target: {value: email}});
  await act(async () => {fireEvent.click(screen.getByRole('button', {name: 'Add'}));});
};

describe('sharing a page with the pages under it', () => {
  it('shows which pages are included, and which are not, before anything is shared', async () => {
    const client = await dialog();
    expect(what()).toBe(ALL);
    expect(plain('Includes Plans, Budget, 3 database rows.')).toBeTruthy();
    expect(plain('Not included: Salaries.')).toBeTruthy();
    expect(screen.getByText('Pages added under it later are included too.')).toBeTruthy();
    fireEvent.click(screen.getByText('Show all'));
    expect(screen.getByText('Only people added there · with the page under it')).toBeTruthy();
    expect(client.setPageVisibility).not.toHaveBeenCalled();

    await add('ann@example.com');
    expect(client.sharePage).toHaveBeenCalledWith('p1', 'ann@example.com', 'read', true);
  });

  it('shares just the page when that is chosen', async () => {
    const client = await dialog();
    await choose(WHAT, ONLY);
    expect(screen.queryByText(/^Includes/)).toBeNull();
    await add('ann@example.com');
    expect(client.sharePage).toHaveBeenCalledWith('p1', 'ann@example.com', 'read', false);
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    await choose(WHO, '^Anyone with the link');
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'public'});
  });

  it('leaves an older share at this page, and asks before it opens more', async () => {
    const client = await dialog({grants: [grant('ann@example.com')]});
    expect(what()).toBe(ONLY);
    await choose(WHAT, ALL);
    expect(plain('Includes Plans, Budget, 3 database rows.')).toBeTruthy();
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Cancel'));
    expect(what()).toBe(ONLY);

    await choose(WHAT, ALL);
    await act(async () => {fireEvent.click(screen.getByText('Include them'));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {underForAll: true});
    await waitFor(() => expect(what()).toBe(ALL));
  });

  it('counts the page as shared alone while any of its shares is', async () => {
    await dialog({grants: [grant('ann@example.com', {under: true}), grant('bo@example.com')]});
    expect(what()).toBe(ONLY);
    expect(screen.getByText('Hasn’t signed in yet · and pages under it')).toBeTruthy();
  });

  it('offers only this page to somebody who can’t change them all', async () => {
    const client = await dialog({sharing: {people: under({allowed: false})}});
    expect(what()).toBe(ONLY);
    const all = within(group(WHAT)!).getByRole('radio', {name: ALL});
    expect(all.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(all);
    expect(what()).toBe(ONLY);
    expect(screen.getByText(/^You can’t change every page under this one/)).toBeTruthy();
    await add('ann@example.com');
    expect(client.sharePage).toHaveBeenCalledWith('p1', 'ann@example.com', 'read', false);
  });

  it('says nothing of it on a server that shares pages one by one', async () => {
    const client = await dialog({sharing: null});
    expect(group(WHAT)).toBeNull();
    await add('ann@example.com');
    expect(client.sharePage).toHaveBeenCalledWith('p1', 'ann@example.com', 'read');
  });

  it('counts people it may not name, and says where a setting differs from its page', async () => {
    await dialog({
      settings: {above: {visibility: 'restricted', page: {id: 'top', name: 'Handbook'}, differs: true}}, sharing: {moreAbove: 1},
      grants: [grant('ann@example.com', {level: 'write', under: true, underLevel: 'read'})],
    });
    expect(screen.getByText('1 person').closest('li')!.textContent).toBe('+11 personFrom a page above');
    expect(screen.getByText('Hasn’t signed in yet · can view pages under it')).toBeTruthy();
    expect(screen.getByRole('combobox', {name: 'What ann@example.com can do'}).textContent).toBe('Can edit');
    expect(held(WHO)).toMatch(/^Only people I addFrom “.?Handbook.?”/);
  });

  it('says so when a page goes back to the library’s setting', async () => {
    const client = await dialog({settings: {visibility: 'public', under: true}});
    await choose(WHO, '^Members of this library');
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'inherit', under: true, usual: 'members'});
  });

  it('says what the pages under it still have, and can end that', async () => {
    const client = await dialog({settings: {visibility: 'public', under: false, underVisibility: 'authenticated'}});
    expect(what()).toBe(ONLY);
    expect(screen.getByText('The pages under it are still shared with: Anyone signed in.')).toBeTruthy();
    // Another setting for the page alone says nothing of them.
    await choose(WHO, '^Only people I add');
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {visibility: 'restricted'});
    await act(async () => {fireEvent.click(screen.getByRole('button', {name: 'Stop sharing them'}));});
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {underForAll: false});
  });

  it('says beside it when closing them failed, also with people added', async () => {
    const client = await dialog({settings: {visibility: 'members', under: true}, grants: [grant('ann@example.com', {under: true})]});
    client.setPageVisibility.mockRejectedValueOnce(new Error('OpenBook request failed (403 Forbidden)'));
    await choose(WHAT, ONLY);
    expect(within(screen.getByTestId('share-pages-under')).getByRole('alert').textContent).toBe('You don’t have permission to change sharing for this page.');
    expect(what()).toBe(ALL);
  });

  it('says how many pages a change for this page alone keeps separate, before it is made', async () => {
    const client = await dialog({settings: {visibility: 'restricted', under: true}, sharing: {keeps: {only: {separate: 2, same: false, setting: 0, atLeast: false}}}});
    await choose(WHAT, ONLY);
    expect(screen.getByText('2 pages under it will be kept separate.')).toBeTruthy();
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(what()).toBe(ALL);
    expect(screen.queryByText(/kept separate/)).toBeNull();
    await choose(WHAT, ONLY);
    // What holds stays marked until that is answered.
    expect(what()).toBe(ALL);
    const box = screen.getByRole('group', {name: /^Change to “This page only”\?/});
    expect(document.activeElement).toBe(within(box).getByRole('button', {name: 'Cancel'}));
    await act(async () => {fireEvent.click(within(box).getByRole('button', {name: 'Change access'}));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {underForAll: false});
    cleanup();

    const other = await dialog({settings: {visibility: 'public', under: false, underVisibility: 'members'}, sharing: {keeps: {only: {separate: 1, same: true, setting: 0, atLeast: false}}}});
    fireEvent.click(screen.getByRole('button', {name: 'Stop sharing them'}));
    expect(screen.getByText('1 page under it stays shared as it is now and is kept separate from this page.')).toBeTruthy();
    expect(other.setPageVisibility).not.toHaveBeenCalled();
    await act(async () => {fireEvent.click(screen.getByRole('button', {name: 'Stop sharing them'}));});
    expect(other.setPageVisibility).toHaveBeenCalledWith('p1', {underForAll: false});
  });

  it('counts pages that keep their setting, and says when there may be more', async () => {
    const kept = (over: Partial<SharingKept>): SharingKept => ({separate: 0, same: false, setting: 0, atLeast: false, ...over});
    await dialog({settings: {visibility: 'restricted', under: false}, sharing: {keeps: {
      public: kept({setting: 2}), inherit: kept({separate: 1, setting: 1, atLeast: true}),
    }}});
    for (const [option, text] of [
      ['^Anyone with the link', '2 pages under it will keep their current setting.'],
      ['^Members of this library', 'At least 1 page under it will be kept separate, and 1 will keep its current setting.'],
    ]) {
      await choose(WHO, option);
      expect(screen.getByText(text)).toBeTruthy();
    }
  });

  it('says so to somebody who could no longer open those pages', async () => {
    const kept = (over: Partial<SharingKept>): SharingKept => ({separate: 0, same: false, setting: 0, atLeast: false, ...over});
    await dialog({settings: {visibility: 'authenticated', under: false}, sharing: {keeps: {
      public: kept({separate: 1, lose: 1}), inherit: kept({separate: 2, atLeast: true, lose: 2}), restricted: kept({lose: 3}),
    }}});
    for (const [option, ...lines] of [
      ['^Anyone with the link', '1 page under it will be kept separate.', 'You will no longer be able to open 1 of the pages under it.'],
      ['^Members of this library', 'At least 2 pages under it will be kept separate.', 'You will no longer be able to open 2 of the pages under it.'],
      ['^Only people I add', 'You will no longer be able to open 3 of the pages under it.'],
    ]) {
      await choose(WHO, option);
      for (const line of lines) expect(screen.getByText(line)).toBeTruthy();
    }
  });

  it('says on how many of them somebody loses access, and whether the old setting brings it back', async () => {
    const client = await dialog({settings: {visibility: 'public', under: false}, sharing: {othersLose: {inherit: {pages: 3, gone: 3}, restricted: {pages: 4, gone: 1}}}});
    await choose(WHO, '^Members of this library');
    const asks = () => [...screen.getByRole('group').querySelectorAll('p')].map((line) => line.textContent);
    expect(asks()).toEqual(['Change to “Members of this library”?', 'On 3 pages under it, some people lose access.', 'Choosing the old setting again doesn’t bring their access back.']);
    // Nothing has changed yet, and it says so.
    expect(held(WHO)).toMatch(/^Anyone with the link/);
    await choose(WHO, '^Only people I add');
    expect(asks()).toEqual(['Change to “Only people I add”?', 'On 4 pages under it, some people lose access.', 'On 1 of them, choosing the old setting again doesn’t bring their access back.']);
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(held(WHO)).toMatch(/^Anyone with the link/);
    await choose(WHO, '^Only people I add');
    await act(async () => {fireEvent.click(screen.getByRole('button', {name: 'Change access'}));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'restricted'});
  });

  it('has everybody in a row of the same kind, wherever they were added', async () => {
    await dialog({
      settings: {above: {visibility: 'public', page: {id: 'top', name: 'Handbook'}}}, grants: [grant('cy@example.com', {level: 'write', under: true})],
      sharing: {above: [{subject: null, email: 'ann@example.com', level: 'write', page: {id: 'top', name: 'Handbook'}}], moreAbove: 2},
    });
    const rows = within(screen.getByRole('list', {name: 'People with access'})).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent!.match(/cy@|ann@|2 people/)?.[0])).toEqual(['cy@', 'ann@', '2 people']);
  });

  it('marks only a setting that the page has', async () => {
    const client = await dialog({settings: {visibility: 'restricted', under: false}, sharing: {keeps: {inherit: {separate: 3, same: true, setting: 0, atLeast: false}}}});
    await choose(WHO, '^Members of this library');
    expect(screen.getByText('Change to “Members of this library”?')).toBeTruthy();
    expect(held(WHO)).toMatch(/^Only people I add/);
    await choose(WHAT, ALL);
    expect(held(WHO)).toMatch(/^Only people I add/);
    expect(screen.queryByText(/kept separate/)).toBeNull();
    await act(async () => {fireEvent.click(screen.getByText('Include them'));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {underForAll: true});
    expect(held(WHO)).toMatch(/^Only people I add/);
  });

  it.each([
    [{from: 'library', than: 'narrower', visibility: 'members'}, 'After that, the library’s default applies to them.', true],
    [{from: 'library', than: 'narrower', visibility: 'restricted'}, '', true],
    [{from: 'library', than: 'equal'}, 'They are open through the library’s default anyway.', true],
    [{from: 'library', than: 'wider', visibility: 'public'}, 'They are open through the library’s default anyway.', false],
    [{from: 'above', than: 'narrower', visibility: 'members', page: {id: 'top', name: 'Handbook'}}, 'After that, they are shared like “Handbook”.', true],
    [{from: 'above', than: 'narrower', visibility: 'members'}, 'After that, they are shared like the page above.', true],
    [{from: 'above', than: 'equal', page: {id: 'top', name: 'Handbook'}}, 'They are open through “Handbook” anyway.', true],
    [{from: 'above', than: 'wider', visibility: 'public'}, 'They are open through the page above anyway.', false],
  ] as Array<[Partial<SharingUnderAfter>, string, boolean]>)('says what is left to the pages under it: %o', async (after, text, ends) => {
    const underAfter: SharingUnderAfter = {from: 'library', page: null, visibility: 'authenticated', than: 'equal', ...after};
    const settings = {visibility: 'public', under: false, underVisibility: 'authenticated'} as const;
    const still = 'The pages under it are still shared with: Anyone signed in.';
    await dialog({settings, sharing: {underAfter}});
    expect(plain([still, text].filter(Boolean).join(' '))).toBeTruthy();
    expect(!!screen.queryByRole('button', {name: 'Stop sharing them'})).toBe(ends);
    cleanup();
    // Somebody who was added here with the pages under it loses them, whatever else is left.
    await dialog({settings, sharing: {underAfter}, grants: [grant('ann@example.com', {under: true})]});
    expect(plain([still, text, 'People added here then no longer get them through this page.'].filter(Boolean).join(' '))).toBeTruthy();
    expect(screen.getByRole('button', {name: 'Stop sharing them'})).toBeTruthy();
  });

  it('says so for a new setting as well', async () => {
    const client = await dialog({settings: {visibility: 'restricted', under: false}, sharing: {keeps: {inherit: {separate: 3, same: true, setting: 0, atLeast: false}, members: {separate: 2, same: true, setting: 1, atLeast: true}}}});
    // One that keeps nothing separate is just made.
    await choose(WHO, '^Anyone with the link');
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'public'});
    client.setPageVisibility.mockClear();
    await choose(WHO, '^Members of this library');
    expect(screen.getByText('3 pages under it stay shared as they are now and are kept separate from this page.')).toBeTruthy();
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    await act(async () => {fireEvent.click(screen.getByRole('button', {name: 'Change access'}));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'inherit', usual: 'members'});
    expect(screen.queryByText(/kept separate/)).toBeNull();
  });

  it('has other words where they are still for invited people only', async () => {
    await dialog({settings: {visibility: 'public', under: false, underVisibility: 'restricted'}});
    expect(screen.getByText('The pages under it are still open only to people who were invited.')).toBeTruthy();
    expect(screen.queryByText(/still shared with/)).toBeNull();
    expect(screen.queryByRole('button', {name: 'Stop sharing them'})).toBeNull();
  });

  it('says so too where the page counts as shared alone because of one person', async () => {
    await dialog({settings: {visibility: 'public', under: true}, grants: [grant('bo@example.com')]});
    expect(what()).toBe(ONLY);
    expect(screen.getByText('The pages under it are still shared with: Anyone with the link.')).toBeTruthy();
  });

  it('puts it back only with what was shown', async () => {
    const above = {visibility: 'members' as 'members' | 'public', page: {id: 'top', name: 'Handbook'}};
    const client = await dialog({settings: {ownAccess: true, above}, sharing: {apartFrom: {names: ['ann@example.com'], more: 0}}});
    above.visibility = 'public'; // in another window; the settings that were read are not this object
    await act(async () => {fireEvent.click(screen.getByText('Share with them too'));});
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/^Someone changed who can open this page/);
    await act(async () => {fireEvent.click(screen.getByText('Share with them too'));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {ownAccess: false, usual: 'public', reach: {names: ['ann@example.com'], more: 0}});
  });

  it('asks no longer about something that was read again', async () => {
    const keeps: PageSharing['keeps'] = {only: {separate: 1, same: true, setting: 0, atLeast: false}};
    await dialog({settings: {visibility: 'public', under: true, underVisibility: 'public'}, sharing: {keeps}});
    await choose(WHAT, ONLY);
    expect(screen.getByText('Change to “This page only”?')).toBeTruthy();
    await add('ann@example.com');
    expect(screen.queryByText('Change to “This page only”?')).toBeNull();
    // Nor does it go on hiding what holds.
    expect(screen.getByText('Pages added under it later are included too.')).toBeTruthy();
  });

  it('shows who reaches the page from above, and can keep it separate', async () => {
    const client = await dialog({
      settings: {above: {visibility: 'public', page: {id: 'top', name: 'Handbook'}}},
      sharing: {above: [{subject: null, email: 'ann@example.com', level: 'write', page: {id: 'top', name: 'Handbook'}}, {subject: null, email: 'bo@example.com', level: 'read', page: {id: 'top', name: 'Handbook'}}], moreAbove: 2, apartFrom: {names: ['ann@example.com', 'bo@example.com'], more: 2}},
    });
    expect(held(WHO)).toMatch(/^Anyone with the linkSame as “.?Handbook.?”/);
    const list = () => screen.queryByRole('list', {name: 'People with access'});
    expect(list()!.textContent).toMatch(/ann@example\.comFrom “.?Handbook.?”.*bo@example\.comFrom “.?Handbook.?”.*2 peopleFrom a page above/);
    await act(async () => {fireEvent.click(screen.getByText('Keep this page separate'));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {ownAccess: true});
    await waitFor(() => expect(plain(/^Kept separate from the pages above it.*ann@example\.com, bo@example\.com, 2 people/)).toBeTruthy());
    expect(list()).toBeNull();
    expect(plain(/If you share with them too, the pages under this one are included\.$/)).toBeTruthy();
    await act(async () => {fireEvent.click(screen.getByText('Share with them too'));});
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {ownAccess: false, usual: 'public', reach: {names: ['ann@example.com', 'bo@example.com'], more: 2}});
  });
});
