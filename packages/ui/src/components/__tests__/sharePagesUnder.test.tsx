// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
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
const select = (name: string) => screen.getByRole('combobox', {name});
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
    getPageVisibility: async () => now,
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
  await waitFor(() => expect(select('Who can access').hasAttribute('disabled')).toBe(false));
  return client;
}
const what = () => select('What to share').textContent;
const choose = async (name: string, option: string) => {
  fireEvent.click(select(name));
  await act(async () => {fireEvent.click(screen.getByRole('option', {name: new RegExp(option)}));});
};
const add = async (email: string) => {
  fireEvent.change(screen.getByLabelText('Invite people'), {target: {value: email}});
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
    await choose('What to share', ONLY);
    expect(screen.queryByText(/^Includes/)).toBeNull();
    await add('ann@example.com');
    expect(client.sharePage).toHaveBeenCalledWith('p1', 'ann@example.com', 'read', false);
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    await choose('Who can access', '^Public|^Anyone');
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'public'});
  });

  it('leaves an older share at this page, and asks before it opens more', async () => {
    const client = await dialog({grants: [grant('ann@example.com')]});
    expect(what()).toBe(ONLY);
    await choose('What to share', ALL);
    expect(plain('Includes Plans, Budget, 3 database rows.')).toBeTruthy();
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Cancel'));
    expect(what()).toBe(ONLY);

    await choose('What to share', ALL);
    await act(async () => {fireEvent.click(screen.getByText('Include them'));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {underForAll: true});
    await waitFor(() => expect(what()).toBe(ALL));
  });

  it('counts the page as shared alone while any of its shares is', async () => {
    await dialog({grants: [grant('ann@example.com', {under: true}), grant('bo@example.com')]});
    expect(what()).toBe(ONLY);
    expect(screen.getByText('Can view · and pages under it')).toBeTruthy();
  });

  it('offers only this page to somebody who can’t change them all', async () => {
    const client = await dialog({sharing: {people: under({allowed: false})}});
    expect(what()).toBe(ONLY);
    fireEvent.click(select('What to share'));
    expect(screen.getByRole('option', {name: ALL}).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('option', {name: ONLY}));
    expect(screen.getByText(/^You can’t change every page under this one/)).toBeTruthy();
    await add('ann@example.com');
    expect(client.sharePage).toHaveBeenCalledWith('p1', 'ann@example.com', 'read', false);
  });

  it('says nothing of it on a server that shares pages one by one', async () => {
    const client = await dialog({sharing: null});
    expect(screen.queryByLabelText('What to share')).toBeNull();
    await add('ann@example.com');
    expect(client.sharePage).toHaveBeenCalledWith('p1', 'ann@example.com', 'read');
  });

  it('counts people it may not name, and says where a setting differs from its page', async () => {
    await dialog({
      settings: {above: {visibility: 'restricted', page: {id: 'top', name: 'Handbook'}, differs: true}}, sharing: {moreAbove: 1},
      grants: [grant('ann@example.com', {level: 'write', under: true, underLevel: 'read'})],
    });
    expect(select('Who can access').textContent).toMatch(/^From “.?Handbook.?”/);
    expect(screen.getByTestId('share-from-above').textContent).toBe('1 personFrom a page above');
    expect(screen.getByText('Can edit · can view pages under it')).toBeTruthy();
  });

  it('says so when a page goes back to the library’s setting', async () => {
    const client = await dialog({settings: {visibility: 'public', under: true}});
    await choose('Who can access', 'Library default');
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'inherit', under: true});
  });

  it('says what the pages under it still have, and can end that', async () => {
    const client = await dialog({settings: {visibility: 'public', under: false, underVisibility: 'authenticated'}});
    expect(what()).toBe(ONLY);
    expect(screen.getByText('The pages under it are still shared with: Anyone signed in.')).toBeTruthy();
    // Another setting for the page alone says nothing of them.
    await choose('Who can access', 'Only people invited');
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {visibility: 'restricted'});
    await act(async () => {fireEvent.click(screen.getByRole('button', {name: 'Stop sharing them'}));});
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {underForAll: false});
  });

  it('says how many pages a change for this page alone keeps separate, before it is made', async () => {
    const client = await dialog({settings: {visibility: 'restricted', under: true}, sharing: {keeps: {only: {separate: 2, same: false, setting: 0, atLeast: false}}}});
    await choose('What to share', ONLY);
    expect(screen.getByText('2 pages under it will be kept separate.')).toBeTruthy();
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(what()).toBe(ALL);
    expect(screen.queryByText(/kept separate/)).toBeNull();
    await choose('What to share', ONLY);
    await act(async () => {fireEvent.click(screen.getByRole('button', {name: ONLY}));});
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
      public: kept({setting: 2}), authenticated: kept({separate: 1, setting: 1, atLeast: true}), inherit: kept({setting: 1, atLeast: true}),
    }}});
    await act(async () => {fireEvent.click(screen.getByText('More options'));});
    for (const [option, text] of [
      ['^Anyone with the link', '2 pages under it will keep their current setting.'],
      ['^Anyone signed in', 'At least 1 page under it will be kept separate, and 1 will keep its current setting.'],
      ['^Library default', 'At least 1 page under it will keep its current setting.'],
    ]) {
      await choose('Who can access', option);
      expect(screen.getByText(text)).toBeTruthy();
    }
  });

  it('says so to somebody who could no longer open those pages', async () => {
    const kept = (over: Partial<SharingKept>): SharingKept => ({separate: 0, same: false, setting: 0, atLeast: false, ...over});
    await dialog({settings: {visibility: 'members', under: false}, sharing: {keeps: {
      public: kept({separate: 1, lose: 1}), authenticated: kept({separate: 2, setting: 1, lose: 2}), inherit: kept({separate: 2, atLeast: true, lose: 2}), restricted: kept({lose: 3}),
    }}});
    await act(async () => {fireEvent.click(screen.getByText('More options'));});
    for (const [option, text] of [
      ['^Anyone with the link', '1 page under it will be kept separate. You will no longer be able to open 1 of the pages under it.'],
      ['^Anyone signed in', '2 pages under it will be kept separate, and 1 will keep its current setting. You will no longer be able to open 2 of the pages under it.'],
      ['^Library default', 'At least 2 pages under it will be kept separate. You will no longer be able to open 2 of the pages under it.'],
      ['Only people invited', 'You will no longer be able to open 3 of the pages under it.'],
    ]) {
      await choose('Who can access', option);
      expect(screen.getByText(text)).toBeTruthy();
    }
  });

  it('has no other link beside a question about who can open the page', async () => {
    await dialog({settings: {visibility: 'restricted', under: false}, sharing: {keeps: {inherit: {separate: 1, same: false, setting: 0, atLeast: false}}}});
    expect(screen.getByText('More options')).toBeTruthy();
    await choose('Who can access', 'Library default');
    expect(screen.queryByText('More options')).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(screen.getByText('More options')).toBeTruthy();
  });

  it('has everybody in a row of the same kind, wherever they were added', async () => {
    await dialog({
      settings: {above: {visibility: 'public', page: {id: 'top', name: 'Handbook'}}}, grants: [grant('cy@example.com', {level: 'write', under: true})],
      sharing: {above: [{subject: null, email: 'ann@example.com', level: 'write', page: {id: 'top', name: 'Handbook'}}], moreAbove: 2},
    });
    const rows = [...document.querySelectorAll('[data-share-person]')];
    expect(rows.map((row) => row.textContent!.match(/cy@|ann@|2 people/)?.[0])).toEqual(['cy@', 'ann@', '2 people']);
    // The styles in tableCells.css are for a name and one note in each.
    for (const row of rows) expect((row.matches('[data-share-name]') ? row : row.querySelector(':scope > [data-share-name]'))?.children).toHaveLength(2);
    const css = readFileSync('src/lib/tableCells.css', 'utf8');
    expect(css).toMatch(/min-width: 30\.01rem\) \{\s*html\.ob-app \[data-share-person\] \{ min-height/);
  });

  it('shows only a setting that the page has, or is asked about', async () => {
    const client = await dialog({settings: {visibility: 'restricted', under: false}, sharing: {keeps: {inherit: {separate: 3, same: true, setting: 0, atLeast: false}}}});
    await choose('Who can access', 'Library default');
    expect(select('Who can access').textContent).toMatch(/^Library default/);
    await choose('What to share', ALL);
    expect(select('Who can access').textContent).toBe('Only people invited');
    expect(screen.queryByText(/kept separate/)).toBeNull();
    await act(async () => {fireEvent.click(screen.getByText('Include them'));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {underForAll: true});
    expect(select('Who can access').textContent).toBe('Only people invited');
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
    await choose('Who can access', '^Public|^Anyone');
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'public'});
    client.setPageVisibility.mockClear();
    await choose('Who can access', 'Library default');
    expect(screen.getByText('3 pages under it stay shared as they are now and are kept separate from this page.')).toBeTruthy();
    expect(client.setPageVisibility).not.toHaveBeenCalled();
    await act(async () => {fireEvent.click(screen.getByRole('button', {name: 'Library default'}));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {visibility: 'inherit'});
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

  it('shows who reaches the page from above, and can keep it separate', async () => {
    const client = await dialog({
      settings: {above: {visibility: 'public', page: {id: 'top', name: 'Handbook'}}},
      sharing: {above: [{subject: null, email: 'ann@example.com', level: 'write', page: {id: 'top', name: 'Handbook'}}, {subject: null, email: 'bo@example.com', level: 'read', page: {id: 'top', name: 'Handbook'}}], moreAbove: 2, apartFrom: {names: ['ann@example.com', 'bo@example.com'], more: 2}},
    });
    expect(select('Who can access').textContent).toMatch(/Same as “.?Handbook.?”/);
    expect(screen.getByTestId('share-from-above').textContent).toMatch(/ann@example\.com.*From “.?Handbook.?”.*bo@example\.com.*From “.?Handbook.?”.*\+ 2 people.*From a page above/);
    expect(screen.queryByText('No one invited yet.')).toBeNull();
    await act(async () => {fireEvent.click(screen.getByText('Keep this page separate'));});
    expect(client.setPageVisibility).toHaveBeenCalledWith('p1', {ownAccess: true});
    await waitFor(() => expect(plain(/^Kept separate from the pages above it.*ann@example\.com, bo@example\.com, 2 people/)).toBeTruthy());
    expect(screen.queryByTestId('share-from-above')).toBeNull();
    expect(plain(/If you share with them too, the pages under this one are included\.$/)).toBeTruthy();
    await act(async () => {fireEvent.click(screen.getByText('Share with them too'));});
    expect(client.setPageVisibility).toHaveBeenLastCalledWith('p1', {ownAccess: false});
  });
});
