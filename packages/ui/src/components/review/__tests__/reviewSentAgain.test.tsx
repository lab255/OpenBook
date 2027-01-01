/** A comment or a suggestion that is sent again, because nothing came back, is there once. */
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {DataClient} from '@book.dev/sdk';
import type {TextRun} from '@/blockeditor/model';
import {t, type TKey} from '@/i18n';
import {DataProvider} from '@/data';
import {setReviewTarget} from '@/lib/reviewPane';
import {requestSuggestEdit} from '@/lib/suggestBridge';
import {I18nProvider} from '@/providers';
import {ReviewPaneBody} from '../ReviewPaneBody';
import {SuggestHost} from '../SuggestHost';

vi.mock('@/providers', async (original) => ({
  ...await original<object>(),
  useNavigation: () => ({pageLabel: () => 'Garden diary', openInSplit: () => {}}),
  usePreferences: () => ({preferences: {profile: {name: 'Ada'}}}),
}));
vi.mock('@/blockeditor/RichTextEditor', () => ({
  RichTextEditor: ({value, onChange}: {value: TextRun[]; onChange: (runs: TextRun[]) => void}) =>
    <textarea value={value.map((run) => run.t).join('')} onChange={(e) => onChange([{t: e.target.value}])} />,
  RichTextView: () => null,
  runsHaveText: (runs: TextRun[]) => runs.some((run) => run.t.trim()),
}));

type Sent = {id: string; text: string; status: string};
let there: Sent[];
/** `lost` is stored and never answered, `failed` doesn't arrive, `refused` is answered with no. */
let next: ('lost' | 'failed' | 'refused')[];
/** An older library says only that the id is taken. */
let older: boolean;
/** Visitors can't list what there is. */
let list: () => Promise<never[]>;
let client: DataClient;
const store = async (id: string, text: string) => {
  const happens = next.shift();
  if (happens === 'refused') throw new Error('OpenBook request failed (403 Forbidden): no');
  const before = there.find((one) => one.id === id);
  if (happens !== 'failed' && before && older) throw new Error('OpenBook request failed (409 Conflict): a conflicting record already exists');
  if (happens !== 'failed' && !before) there.push({id, text, status: 'open'});
  if (happens) throw new TypeError('Failed to fetch');
  return {...there.find((one) => one.id === id), pageId: 'p'};
};
beforeEach(() => {
  there = [];
  next = [];
  older = false;
  list = async () => [];
  client = {
    listSuggestions: () => list(), listComments: () => list(),
    createComment: ({id, body}: {id: string; body: TextRun[]}) => store(id, body[0].t),
    createSuggestion: ({id, after}: {id: string; after: string}) => store(id, after),
  } as unknown as DataClient;
});
afterEach(() => { cleanup(); localStorage.clear(); });

const show = (ui: React.ReactNode) => render(<I18nProvider><DataProvider client={client}>{ui}</DataProvider></I18nProvider>);
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox');
const write = (value: string) => fireEvent.change(field(), {target: {value}});
const press = async (name: string) => {
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', {name}).disabled).toBe(false));
  await act(async () => { fireEvent.click(screen.getByRole('button', {name})); });
};
const says = async (key: TKey) => expect((await screen.findByRole('alert')).textContent).toBe(t(key));
const texts = () => there.map(({text}) => text);

it.each(['lost', 'failed'] as const)('a comment (%s)', async (how) => {
  setReviewTarget('p', {blockId: 'b'});
  show(<ReviewPaneBody />);
  next = [how, how];
  write('Nice');
  await press('Comment');
  await says('review.notSent');
  expect(field().value).toBe('Nice');
  await press('Comment');
  await says('review.notSent');
  // The app is opened again, and the text is still in the field.
  cleanup();
  client = {...client};
  show(<ReviewPaneBody />);
  expect(field().value).toBe('Nice');
  await press('Comment');
  await waitFor(() => expect(field().value).toBe(''));
  expect(texts()).toEqual(['Nice']);

  // The same words once more, and then others, are meant.
  write('Nice');
  await press('Comment');
  await waitFor(() => expect(field().value).toBe(''));
  expect(texts()).toEqual(['Nice', 'Nice']);
  next = [how];
  write('Good');
  await press('Comment');
  await says('review.notSent');
  write('Better');
  await press('Comment');
  await waitFor(() => expect(field().value).toBe(''));
  expect(texts()).toEqual(['Nice', 'Nice', ...(how === 'lost' ? ['Good'] : []), 'Better']);
});

it.each(['lost', 'failed'] as const)('a suggestion (%s)', async (how) => {
  show(<SuggestHost />);
  const suggest = async () => {
    act(() => requestSuggestEdit({pageId: 'p', blockId: 'b', before: 'old'}));
    await screen.findByRole('textbox');
    write('new');
  };
  await suggest();
  next = [how];
  await press('Suggest');
  await says('review.notSent');
  await press('Suggest');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(texts()).toEqual(['new']);
  await suggest();
  await press('Suggest');
  await waitFor(() => expect(texts()).toEqual(['new', 'new']));
});

it('two windows with the same comment send it once', async () => {
  setReviewTarget('p', {blockId: 'b'});
  const one = show(<ReviewPaneBody />);
  write('Nice');
  const inWindow = async (view: ReturnType<typeof show>) => {
    const button = within(view.container).getByRole<HTMLButtonElement>('button', {name: 'Comment'});
    await waitFor(() => expect(button.disabled).toBe(false));
    await act(async () => { fireEvent.click(button); });
  };
  const text = (view: ReturnType<typeof show>) => within(view.container).getByRole<HTMLTextAreaElement>('textbox').value;
  client = {...client};
  const two = show(<ReviewPaneBody />);
  expect(text(two)).toBe('Nice');
  next = ['lost'];
  await inWindow(one);
  await says('review.notSent');
  await inWindow(two);
  await waitFor(() => expect(text(two)).toBe(''));
  expect(text(one)).toBe('Nice');
  await inWindow(one);
  await waitFor(() => expect(text(one)).toBe(''));
  expect(texts()).toEqual(['Nice']);
});

it('also if the other window has sent it and goes on writing', async () => {
  setReviewTarget('p', {blockId: 'b'});
  const one = within(show(<ReviewPaneBody />).container);
  write('Nice');
  client = {...client};
  const two = within(show(<ReviewPaneBody />).container);
  const post = async (view: typeof one) => {
    const button = view.getByRole<HTMLButtonElement>('button', {name: 'Comment'});
    await waitFor(() => expect(button.disabled).toBe(false));
    await act(async () => { fireEvent.click(button); });
  };
  next = ['lost'];
  await post(two);
  await says('review.notSent');
  fireEvent.change(two.getByRole('textbox'), {target: {value: 'Nicer'}});
  await post(one);
  expect(texts()).toEqual(['Nice']);
  await post(two);
  expect(texts()).toEqual(['Nice', 'Nicer']);
});

it('nothing stays on the device of a text that was changed', async () => {
  setReviewTarget('p', {blockId: 'b'});
  show(<ReviewPaneBody />);
  next = ['lost'];
  write('A secret');
  await press('Comment');
  await says('review.notSent');
  const kept = () => Object.entries(localStorage).find(([key]) => key.endsWith('.sending'))?.[1] as string;
  const {id, of} = JSON.parse(kept()) as {id: string; of: string};
  write('Nice');
  expect(kept()).not.toContain(id);
  expect(kept()).not.toContain(of);
  expect(JSON.stringify({...localStorage})).not.toContain('secret');
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each(['comment', 'suggestion'])('a visitor’s %s that can’t be looked up says so, and is sent as a new one', async (kind) => {
  list = async () => { throw new Error('OpenBook request failed (403 Forbidden): shown only to members'); };
  older = true;
  next = ['lost'];
  if (kind === 'comment') {
    setReviewTarget('p', {blockId: 'b'});
    show(<ReviewPaneBody />);
  } else {
    show(<SuggestHost />);
    act(() => requestSuggestEdit({pageId: 'p', blockId: 'b', before: 'old'}));
    await screen.findByRole('textbox');
  }
  const button = kind === 'comment' ? 'Comment' : 'Suggest';
  write('Nice');
  await press(button);
  await says('review.notSent');
  await press(button);
  await says('review.unsure');
  await press(button);
  await waitFor(() => expect(texts()).toEqual(['Nice', 'Nice']));
  expect(await screen.findByText(t('review.sent'))).toBeTruthy();
});

it.each(['accepted', 'rejected', 'withdrawn'])('a suggestion that was %s since is made again', async (status) => {
  show(<SuggestHost />);
  act(() => requestSuggestEdit({pageId: 'p', blockId: 'b', before: 'old'}));
  await screen.findByRole('textbox');
  write('new');
  next = ['lost'];
  await press('Suggest');
  await says('review.notSent');
  if (status === 'withdrawn') there = [];
  else there[0].status = status;
  await press('Suggest');
  await waitFor(() => expect(there.filter((one) => one.status === 'open')).toHaveLength(1));
  expect(there).toHaveLength(status === 'withdrawn' ? 1 : 2);
});

it('says so when sending isn’t allowed', async () => {
  setReviewTarget('p', {blockId: 'b'});
  show(<ReviewPaneBody />);
  next = ['refused'];
  write('Nice');
  await press('Comment');
  await says('rights.refused');
});
