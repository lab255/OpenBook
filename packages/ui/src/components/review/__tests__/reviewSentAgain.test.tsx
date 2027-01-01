/** A comment or a suggestion that is sent again, because nothing came back, is there once. */
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterAll, afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';
import type {DataClient} from '@book.dev/sdk';
import type {TextRun} from '@/blockeditor/model';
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

// The buttons leave a failure to whoever watches for them.
type Listener = (error: unknown) => void;
const {process} = globalThis as unknown as {process: {listeners(name: string): Listener[]; removeAllListeners(name: string): void; on(name: string, listener: Listener): void; off(name: string, listener: Listener): void}};
const watching = process.listeners('unhandledRejection');
const failures: string[] = [];
const watch = (error: unknown) => { failures.push(String(error)); };
beforeAll(() => { process.removeAllListeners('unhandledRejection'); process.on('unhandledRejection', watch); });
afterAll(() => { process.off('unhandledRejection', watch); watching.forEach((one) => process.on('unhandledRejection', one)); });

let there: {id: string; text: string}[];
let next: ('lost' | 'failed')[];
let client: DataClient;
const store = async (id: string, text: string) => {
  const happens = next.shift();
  if (happens !== 'failed' && !there.some((one) => one.id === id)) there.push({id, text});
  if (happens) throw new TypeError('Failed to fetch');
  return {id, pageId: 'p'};
};
beforeEach(() => {
  there = [];
  next = [];
  failures.length = 0;
  client = {
    listSuggestions: async () => [], listComments: async () => [],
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
const failed = (times: number) => waitFor(() => expect(failures).toHaveLength(times));
const texts = () => there.map(({text}) => text);

it.each(['lost', 'failed'] as const)('a comment (%s)', async (how) => {
  setReviewTarget('p', {blockId: 'b'});
  show(<ReviewPaneBody />);
  next = [how, how];
  write('Nice');
  await press('Comment');
  await failed(1);
  expect(field().value).toBe('Nice');
  await press('Comment');
  await failed(2);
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
  await failed(3);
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
  await failed(1);
  await press('Suggest');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(texts()).toEqual(['new']);
  await suggest();
  await press('Suggest');
  await waitFor(() => expect(texts()).toEqual(['new', 'new']));
});
