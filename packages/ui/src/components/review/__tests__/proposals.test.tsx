/** Cards for new pages, rows and databases: what they say, and what they send back. */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import type {ProposalShown, StoredComment, StoredProposal} from '@book.dev/sdk';
import {I18nProvider} from '@/providers';

const {client, selectPage} = vi.hoisted(() => ({
  client: {listSuggestions: vi.fn(), listComments: vi.fn(), listProposals: vi.fn(), getProposal: vi.fn(), acceptProposal: vi.fn(), rejectProposal: vi.fn(), deleteComment: vi.fn()},
  selectPage: vi.fn(),
}));
vi.mock('@/data', async (original) => ({...await original<object>(), useData: () => client}));
vi.mock('@/providers', async (original) => ({
  ...await original<object>(), usePreferences: () => ({preferences: {profile: {}}}), useNavigation: () => ({selectPage, pageLabel: (id: string) => id === 'up' ? 'Shelf' : id}),
}));

import {setReviewTarget} from '@/lib/reviewPane';
import {ReviewPaneBody} from '../ReviewPaneBody';

const shown: ProposalShown = {name: 'Plan', lines: ['First line'], also: [], opensTo: 'members', sharedAround: false, fits: true};
const proposal = (over: Partial<StoredProposal> = {}, about: Partial<ProposalShown> = {}): StoredProposal => ({
  id: 'p1', pageId: 'up', kind: 'page', status: 'open', sender: {name: 'Claude (agent)', app: true, removed: false}, createdAt: '2026-12-30T00:00:00.000Z', decidedAt: null,
  shown: {...shown, ...about}, fingerprint: 'print', canAccept: true, ...over,
});
const show = async (...proposals: StoredProposal[]) => {
  client.listProposals.mockResolvedValue({canDecide: true, proposals});
  await act(async () => { render(<I18nProvider><ReviewPaneBody /></I18nProvider>); });
};
const press = (name: string, where = screen as Pick<typeof screen, 'getByRole'>) => act(async () => { fireEvent.click(where.getByRole('button', {name})); });

beforeEach(() => {
  client.listSuggestions.mockResolvedValue([]);
  client.listComments.mockResolvedValue([]);
  client.acceptProposal.mockResolvedValue({pageId: 'made'});
  client.rejectProposal.mockResolvedValue(undefined);
  setReviewTarget('up');
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('a new page that waits', () => {
  it('says what would be made, where and for whom', async () => {
    await show(proposal());
    const card = document.querySelector('[data-proposal]')!.textContent!.replace(/[\u2068\u2069]/g, '');
    for (const part of ['Claude (agent)', 'New page', 'Plan', 'First line', 'under “Shelf”', 'Every member', 'Rejecting deletes the proposed content.']) expect(card).toContain(part);
    expect(card).not.toContain('More people');
    expect(screen.getByText('Open suggestions · 1')).toBeTruthy();
  });

  it.each([
    ['page', {opensTo: 'invited', sharedAround: true}, ['New page', 'Only the owner, admins and people invited', 'More people can open the page it goes under, but not this one until you share it.']],
    ['page', {sharedAround: true}, ['Every member', 'not this one until you share it or open this library to more people.']],
    ['row', {database: 'Tasks', opensTo: 'invited', sharedAround: true}, ['New row', 'to “Tasks”', 'More people can open the database, but not this row until you share it.']],
    ['row', {database: 'Tasks', sharedAround: true}, ['not this row until you share it or open this library to more people.']],
    ['database', {}, ['New database', 'under “Shelf”']],
  ] as const)('says so for a %s', async (kind, about, parts) => {
    await show(proposal({kind}, about));
    const card = document.querySelector('[data-proposal]')!.textContent!.replace(/[\u2068\u2069]/g, '');
    for (const part of parts) expect(card).toContain(part);
  });

  it('sends back what was shown when it is accepted, and opens the page', async () => {
    await show(proposal());
    await press('Accept');
    expect(client.acceptProposal.mock.calls).toEqual([['p1', 'print']]);
    expect(selectPage).toHaveBeenCalledWith('made');
  });

  it('looks again and says so when it was refused', async () => {
    await show(proposal());
    client.acceptProposal.mockRejectedValue(new Error('409'));
    client.listProposals.mockClear();
    await press('Accept');
    expect(within(document.querySelector<HTMLElement>('[data-proposal]')!).getByRole('alert').textContent).toMatch(/couldn’t be accepted/);
    expect(client.listProposals).toHaveBeenCalled();
    expect(selectPage).not.toHaveBeenCalled();
  });

  it('says on the card that rejecting failed, until it is tried again', async () => {
    await show(proposal(), proposal({id: 'p2'}));
    client.rejectProposal.mockRejectedValueOnce(new Error('offline'));
    await press('Reject', within(document.querySelector<HTMLElement>('[data-proposal=p2]')!));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(document.querySelector('[data-proposal=p2]')!.textContent).toMatch(/couldn’t be rejected/);
    await press('Reject', within(document.querySelector<HTMLElement>('[data-proposal=p2]')!));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says what it leaves out, and names the properties, in one line each', async () => {
    const card = (what: string) => document.querySelector(`[data-proposal] [data-proposal-${what}]`)?.textContent?.replace(/[\u2068\u2069]/g, '');
    await show(proposal());
    expect([card('also'), card('properties')]).toEqual([undefined, undefined]);
    cleanup();
    await show(proposal({}, {also: [{part: 'formula', count: 1}, {part: 'embed', count: 1}]}));
    expect(card('also')).toBe('Also has a formula and an embed.');
    cleanup();
    await show(proposal({}, {also: [{part: 'text', count: 1}, {part: 'image', count: 3}, {part: 'link', count: 2}]}));
    expect(card('also')).toBe('Also has more text, 3 pictures, and 2 links.');
    cleanup();
    await show(proposal({}, {also: [{part: 'image', count: 1}, {part: 'file', count: 1}]}));
    expect(card('also')).toBe('Also has a picture and a file.');
    cleanup();
    await show(proposal({kind: 'database'}, {lines: [], columns: [{name: 'Genre', type: 'multi_select', options: ['Novel']}, {name: 'Rat\u202Eing', type: 'rating'}]}));
    expect(card('properties')).toBe('Genre, Rat\uFFFDing');
    cleanup();
    await show(proposal({kind: 'row'}, {values: [{name: 'Colour', type: 'select', value: 'Red'}, {name: 'Cost', type: 'number', value: '5'}]}));
    expect(card('properties')).toBe('Colour: Red, Cost: 5');
  });

  it('leads to the page that was made under its present name, and says nothing about one that can\'t be opened', async () => {
    const decided = {status: 'accepted' as const, decidedAt: '2026-12-30T01:00:00.000Z', shown: undefined, fingerprint: undefined};
    await show(proposal({...decided, made: {pageId: 'made', name: 'Renamed'}}));
    await act(async () => { fireEvent.click(screen.getByRole('button', {name: /Renamed/})); });
    expect(selectPage).toHaveBeenCalledWith('made');
    cleanup();
    await show(proposal(decided));
    expect(document.querySelectorAll('[data-proposal] button')).toHaveLength(0);
    expect(screen.getByText('Accepted')).toBeTruthy();
  });

  it('marks the name that a visitor gave themselves', async () => {
    const text = () => document.querySelector('[data-proposal]')!.textContent!.replace(/[\u2068\u2069]/g, '');
    await show(proposal({sender: {name: 'Eliot (visitor)', visitor: 'Eliot', app: false, removed: false}}));
    expect(document.querySelector('[data-author-mark]')!.textContent).toBe('visitor');
    expect(text()).toContain('Eliot');
    expect(text()).not.toContain('Eliot (visitor)');
    cleanup();
    await show(proposal({sender: {name: 'Visitor', visitor: '', app: false, removed: false}}));
    expect(text()).toMatch(/^Visitor/);
    expect(document.querySelector('[data-author-mark]')).toBeNull();
    cleanup();
    // An app that nobody signed in for.
    await show(proposal({sender: {name: 'Visitor', visitor: '', app: true, removed: false}}));
    expect(text()).toMatch(/^An app/);
    expect(document.querySelector('[data-author-mark]')!.textContent).toBe('visitor');
    cleanup();
    await show(proposal());
    expect(document.querySelector('[data-author-mark]')).toBeNull();
  });

  it('says who can accept it to somebody who can\'t, and has no button for it', async () => {
    for (const canAccept of [false, undefined]) {
      client.getProposal.mockResolvedValue(proposal({canAccept}));
      await show(proposal({canAccept}));
      expect(screen.queryByRole('button', {name: 'Accept'})).toBeNull();
      expect(screen.getByText(/Only the owner and admins can accept this/)).toBeTruthy();
      await press('Show everything');
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.queryByRole('button', {name: 'Accept'})).toBeNull();
      expect(dialog.getByText(/Only the owner and admins can accept this/)).toBeTruthy();
      await press('Reject', dialog);
      expect(client.rejectProposal).toHaveBeenLastCalledWith('p1');
      cleanup();
    }
    await show(proposal({kind: 'database', canAccept: false}));
    expect(screen.getByText('Only the owner and admins can accept this, because it adds a database to the library.')).toBeTruthy();
    expect(screen.getByText(/^Accepting makes this database under/)).toBeTruthy();
    cleanup();
    await show(proposal());
    expect(screen.queryByText(/Only the owner and admins can accept this/)).toBeNull();
  });

  it('shows what was said about it before, without room for more', async () => {
    const comment: StoredComment = {id: 'c1', pageId: 'up', suggestionId: null, blockId: null, authorName: 'Ann', body: [{t: 'Good idea'}], createdAt: '2026-12-29T00:00:00.000Z'};
    for (const status of ['open', 'accepted', 'rejected'] as const) {
      await show(proposal({kind: 'database', status, ...(status === 'open' ? {} : {shown: undefined}), comments: [comment]}));
      const card = document.querySelector<HTMLElement>('[data-proposal]')!;
      expect(card.textContent).toContain('1 comment');
      expect(card.textContent).toContain('Ann');
      expect(card.textContent).toContain('Good idea');
      expect(document.querySelector('[contenteditable=true], textarea')).toBeNull();
      expect(screen.queryByRole('button', {name: 'Comment'})).toBeNull();
      cleanup();
    }
  });

  it('is rejected without making anything', async () => {
    await show(proposal());
    await press('Reject');
    expect(client.rejectProposal.mock.calls).toEqual([['p1']]);
    expect(client.acceptProposal).not.toHaveBeenCalled();
  });

  it('can\'t be accepted when the row no longer fits', async () => {
    await show(proposal({kind: 'row'}, {fits: false}));
    expect(screen.getByText(/no longer fits/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Accept'}).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Reject'}).disabled).toBe(false);
  });

  it('shows characters that hide, and text that would reorder the card', async () => {
    await show(proposal({}, {name: 'Pl\u202Ean', lines: ['a\u200Bb']}));
    const card = document.querySelector('[data-proposal]')!.textContent!;
    expect(card).toContain('Pl\uFFFDan');
    expect(card).toContain('a\uFFFDb');
  });

  it('says that the app was removed, and who sent it when it has no name', async () => {
    await show(proposal({sender: {name: '', app: true, removed: true}}));
    expect(screen.getByText('An app')).toBeTruthy();
    expect(screen.getByText('App removed')).toBeTruthy();
    cleanup();
    await show(proposal({sender: {name: '', app: false, removed: false}}));
    expect(screen.getByText('Unknown sender')).toBeTruthy();
  });

  it('has only the fact left once it is decided', async () => {
    await show(proposal({status: 'rejected', decidedAt: '2026-12-30T01:00:00.000Z', shown: undefined, fingerprint: undefined}));
    expect(screen.getByText('Resolved · 1')).toBeTruthy();
    expect(screen.getByText('Rejected')).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Accept'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Show everything'})).toBeNull();
  });

  it('keeps the way to the new page plain to see and easy to tap', async () => {
    await show(proposal({status: 'accepted', shown: undefined, made: {pageId: 'made', name: 'Plan'}}));
    const row = document.querySelector<HTMLElement>('[data-proposal-made]')!;
    expect(row.className).toMatch(/\bob-compact\b.*\btext-foreground\b/);
    expect(row.closest('.opacity-70')).toBeNull();
    expect(screen.getByText('Accepted').closest('.opacity-70')).toBeTruthy();
  });

  it('is left out where the library doesn\'t know proposals', async () => {
    client.listProposals.mockRejectedValue(new Error('404'));
    await act(async () => { render(<I18nProvider><ReviewPaneBody /></I18nProvider>); });
    expect(screen.getByText('No suggestions or comments yet.')).toBeTruthy();
  });
});

describe('show everything', () => {
  const words = ['Heading words', 'link words', 'https://example.org/hidden', '1 + secretCell', 'fetch(\'https://example.org/code\')', 'deep words', 'Colour', 'Red', 'Cost', 'photo.png', 'nested setting'];
  const whole = proposal({kind: 'row'}, {
    values: [{name: 'Colour', type: 'select', value: 'Red'}, {name: 'Cost', type: 'number', value: '5'}],
    blocks: [
      {id: '1', type: 'heading', text: [{t: 'Heading words'}], props: {level: 2}},
      {id: '2', type: 'paragraph', text: [{t: 'See '}, {t: 'link words', a: {a: 'https://example.org/hidden'}}]},
      {id: '3', type: 'formula', props: {source: '1 + secretCell'}},
      {id: '4', type: 'htmlArtifact', props: {html: '<img src=x onerror="fetch(\'https://example.org/code\')"><script>1</script>'}},
      {id: '5', type: 'columns', children: [{id: '6', type: 'column', children: [{id: '7', type: 'paragraph', text: [{t: 'deep words'}]}, {id: '8', type: 'image', props: {src: 'photo.png', more: {of: ['nested setting']}}}]}]},
    ],
  });

  it('names the columns of a new database in plain words', async () => {
    const database = proposal({kind: 'database'}, {columns: [{name: 'Tags', type: 'multi_select', options: ['Red', 'Blue']}, {name: 'Cost', type: 'number'}]});
    client.getProposal.mockResolvedValue(database);
    await show(database);
    await press('Show everything');
    expect(screen.getByRole('region', {name: 'Show everything'}).textContent).toContain('TagsMulti-select: Red, BlueCostNumber');
  });

  it('has every word of it as text, and none of it as an element', async () => {
    client.getProposal.mockResolvedValue(whole);
    await show(proposal({kind: 'row'}));
    await press('Show everything');
    expect(client.getProposal.mock.calls).toEqual([['p1']]);
    const content = document.querySelector('[data-proposal-content]')!;
    for (const word of words) expect(content.textContent).toContain(word);
    expect(content.querySelectorAll('img, a, script, iframe, input, button')).toHaveLength(0);
  });

  it('shows a heading, a list item and a quote as their text with only the kind above, unless a setting says more', async () => {
    const texts = (blocks: ProposalShown['blocks']) => proposal({}, {blocks});
    const content = async (blocks: ProposalShown['blocks']) => {
      client.getProposal.mockResolvedValue(texts(blocks));
      await show(proposal());
      await press('Show everything');
      const items = [...document.querySelectorAll('[data-proposal-content] li')].map((li) => li.textContent);
      cleanup();
      return items;
    };
    expect(await content([
      {id: '1', type: 'heading', text: [{t: 'Day one'}], props: {level: 2, bg: 'blue'}}, {id: '2', type: 'list', text: [{t: 'Milk'}], props: {kind: 'number'}}, {id: '3', type: 'quote', text: [{t: 'So be it'}]}, {id: '4', type: 'paragraph', text: [{t: 'Plain'}], props: {bg: 'red'}},
    ])).toEqual(['HeadingDay one', 'ListMilk', 'QuoteSo be it', 'Plain']);
    expect(await content([
      {id: '1', type: 'heading', text: [{t: 'Day one'}], props: {level: 'a whole sentence that nobody sees'}}, {id: '2', type: 'quote', text: [{t: 'x'}], props: {onclick: 'run()'}}, {id: '3', type: 'todo', text: [{t: 'Pay'}], props: {checked: true}},
    ])).toEqual(['Headinglevel: a whole sentence that nobody seesDay one', 'Quoteonclick: run()x', 'Todochecked: truePay']);
    // A run of list items says it once, and again after something else.
    const item = (id: string, props: Record<string, unknown> = {}) => ({id, type: 'list', text: [{t: id}], props});
    expect(await content([item('Milk'), item('Eggs'), item('Tea', {note: 'green'}), {id: '4', type: 'paragraph', text: [{t: 'Plain'}]}, item('Nails')])).toEqual(['ListMilk', 'Eggs', 'note: greenTea', 'Plain', 'ListNails']);
  });

  it('shows a long name in full before it is accepted', async () => {
    const name = `Start ${'x'.repeat(300)} the middle that matters ${'y'.repeat(300)} end`;
    client.getProposal.mockResolvedValue(proposal({}, {name}));
    await show(proposal({}, {name}));
    expect(document.querySelector('[data-proposal]')!.textContent).not.toContain('the middle that matters');
    await press('Show everything');
    expect(document.querySelector('[data-proposal-content]')!.textContent).toContain(name);
  });

  it('accepts what it showed, not what the card said before', async () => {
    client.getProposal.mockResolvedValue({...whole, fingerprint: 'print of the whole'});
    await show(proposal({kind: 'row'}));
    await press('Show everything');
    await press('Accept', within(screen.getByRole('dialog')));
    expect(client.acceptProposal.mock.calls).toEqual([['p1', 'print of the whole']]);
  });

  it('says so when it can\'t be shown', async () => {
    client.getProposal.mockRejectedValue(new Error('offline'));
    await show(proposal());
    await press('Show everything');
    expect(screen.getByText(/couldn’t be shown/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
