import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import type {DataClient, StoredSuggestion} from '@book.dev/sdk';
import type {TextRun} from '@/blockeditor/model';
import {DataProvider} from '@/data';
import {setReviewTarget} from '@/lib/reviewPane';
import {requestSuggestEdit} from '@/lib/suggestBridge';
import {I18nProvider} from '@/providers';
import {ReviewPaneBody} from '../ReviewPaneBody';
import {SuggestHost} from '../SuggestHost';

const openInSplit = vi.hoisted(() => vi.fn());
vi.mock('@/providers', async (original) => ({
  ...await original<object>(),
  useNavigation: () => ({pageLabel: () => 'Garden diary', openInSplit}),
  usePreferences: () => ({preferences: {profile: {name: 'Ada'}}}),
}));
vi.mock('@/blockeditor/RichTextEditor', () => ({
  RichTextEditor: ({value, onChange}: {value: TextRun[]; onChange: (runs: TextRun[]) => void}) =>
    <textarea value={value.map((run) => run.t).join('')} onChange={(e) => onChange([{t: e.target.value}])} />,
  RichTextView: () => null,
  runsHaveText: (runs: TextRun[]) => runs.some((run) => run.t.trim()),
}));
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

const REFUSED = new Error('OpenBook request failed (403 Forbidden): Comments and suggestions are shown only to members');
const BEFORE = /Only members of this library and people this page is shared with will see what you send/;
const SENT = 'Sent to the people who can see comments on this page.';
const show = (ui: React.ReactNode, list: () => Promise<never[]>) => {
  const client = {
    listSuggestions: vi.fn(list), listComments: vi.fn(list),
    createComment: vi.fn(async () => ({})), createSuggestion: vi.fn(async () => ({id: 's', pageId: 'p'}) as StoredSuggestion),
  };
  render(<I18nProvider><DataProvider client={client as unknown as DataClient}>{ui}</DataProvider></I18nProvider>);
  return client;
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', {name});

it('the pane says who sees the comments, before one is written, and afterwards that it was sent', async () => {
  setReviewTarget('p', {blockId: 'b'});
  const client = show(<ReviewPaneBody />, async () => { throw REFUSED; });
  expect(await screen.findByText(BEFORE)).toBeTruthy();
  expect(screen.getByRole('heading', {name: 'Block comments'})).toBeTruthy(); // no number that could be taken for theirs
  fireEvent.change(screen.getByRole('textbox'), {target: {value: 'Nice'}});
  fireEvent.click(button('Comment'));
  expect(await screen.findByText(SENT)).toBeTruthy();
  expect(client.createComment).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole('textbox'), {target: {value: 'And'}});
  expect(screen.queryByText(SENT)).toBeNull();
});

it('sends nothing until it knows who will see it', async () => {
  let refuse: (error: Error) => void = () => {};
  setReviewTarget('p', {blockId: 'b'});
  show(<ReviewPaneBody />, () => new Promise((_, reject) => { refuse = reject; }));
  fireEvent.change(screen.getByRole('textbox'), {target: {value: 'Nice'}});
  expect(button('Comment').disabled).toBe(true);
  await act(async () => refuse(REFUSED));
  expect(screen.getByText(BEFORE)).toBeTruthy();
  expect(button('Comment').disabled).toBe(false);
});

it('without a block, the pane says that there may be comments, not that there are none', async () => {
  setReviewTarget('p');
  show(<ReviewPaneBody />, async () => { throw REFUSED; });
  expect(await screen.findByText(/Comments and suggestions are shown only to members of this library/)).toBeTruthy();
  expect(screen.queryByText('No suggestions or comments yet.')).toBeNull();
});

it.each([['empty', async () => []], ['offline', async () => { throw new Error('Failed to fetch'); }]] as Array<[string, () => Promise<never[]>]>)('says nothing of it to others (%s)', async (_, list) => {
  setReviewTarget('p', {blockId: 'b'});
  show(<ReviewPaneBody />, list);
  fireEvent.change(screen.getByRole('textbox'), {target: {value: 'Nice'}});
  await waitFor(() => expect(button('Comment').disabled).toBe(false));
  expect(screen.queryByText(BEFORE)).toBeNull();
  fireEvent.click(button('Comment'));
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(''));
  expect(screen.queryByText(SENT)).toBeNull();
});

it.each([true, false])('a suggested edit does the same (hidden: %s)', async (hidden) => {
  const client = show(<SuggestHost />, async () => { if (hidden) throw REFUSED; return []; });
  act(() => requestSuggestEdit({pageId: 'p', blockId: 'b', before: 'old'}));
  fireEvent.change(await screen.findByRole('textbox'), {target: {value: 'new'}});
  await waitFor(() => expect(button('Suggest').disabled).toBe(false));
  expect(Boolean(screen.queryByText(BEFORE))).toBe(hidden);
  fireEvent.click(button('Suggest'));
  if (hidden) {
    expect(await screen.findByText(SENT)).toBeTruthy();
    expect(openInSplit).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', {name: 'Close'})[0]);
  } else await waitFor(() => expect(openInSplit).toHaveBeenCalledOnce());
  expect(client.createSuggestion).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('shows what belongs to the page that is open, whichever answers last', async () => {
  const comment = (id: string) => ({id, pageId: id, suggestionId: null, blockId: 'b', authorName: `Author of ${id}`, body: [], createdAt: ''});
  const answers: Record<string, () => void> = {};
  const client = {
    listSuggestions: async () => [],
    listComments: (id: string) => new Promise((resolve) => { answers[id] = () => resolve([comment(id)]); }),
  };
  setReviewTarget('one', {blockId: 'b'});
  render(<I18nProvider><DataProvider client={client as unknown as DataClient}><ReviewPaneBody /></DataProvider></I18nProvider>);
  const answer = (id: string) => act(async () => answers[id]!());
  const shown = () => screen.queryAllByText(/Author of/).map((one) => one.textContent!.match(/Author of \w+/)![0]);
  await answer('one');
  expect(shown()).toEqual(['Author of one']);
  act(() => setReviewTarget('two', {blockId: 'b'}));
  expect(shown()).toEqual([]);
  act(() => setReviewTarget('three', {blockId: 'b'}));
  await answer('three');
  await answer('two');
  expect(shown()).toEqual(['Author of three']);
  fireEvent.change(screen.getByRole('textbox'), {target: {value: 'Nice'}});
  expect(button('Comment').disabled).toBe(false);
});
