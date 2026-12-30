import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {I18nProvider} from '@/providers';
import {markNetworkViewOnly, setServerUrlOverride, type DataClient} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import type {TextRun} from '@/blockeditor/model';
import {CommentThread} from '../CommentThread';
vi.mock('@/lib/useCanWrite', async (original) => ({...await original<object>(), useInstanceAnswer: () => ({info: null, said: true})}));

vi.mock('@/blockeditor/RichTextEditor', () => ({
  RichTextEditor: ({value, onChange}: {value: TextRun[]; onChange: (runs: TextRun[]) => void}) =>
    <textarea value={value.map((run) => run.t).join('')} onChange={(e) => onChange([{t: e.target.value}])} />,
  RichTextView: () => null,
  runsHaveText: (runs: TextRun[]) => runs.some((run) => run.t.trim()),
}));
const account = vi.hoisted(() => ({id: null as string | null}));
vi.mock('@/providers', async (original) => ({...await original<object>(), useOptionalAccount: () => ({activeAccountId: account.id})}));
afterEach(() => { cleanup(); localStorage.clear(); account.id = null; });

it('an unsent comment is back after the app was gone, on its own block, until it is posted', async () => {
  const onPost = vi.fn();
  const open = (blockId: string) => {
    cleanup();
    render(<I18nProvider><CommentThread comments={[]} newComment={{pageId: 'p', blockId}} authorName="Me" onPost={onPost} onDelete={vi.fn()} /></I18nProvider>);
    return screen.getByRole<HTMLTextAreaElement>('textbox');
  };
  fireEvent.change(open('a'), {target: {value: 'half a thought'}});
  expect(open('b').value).toBe('');
  expect(open('a').value).toBe('half a thought');
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(''));
  expect(onPost).toHaveBeenCalledWith(expect.objectContaining({blockId: 'a', body: [{t: 'half a thought'}]}));
  expect(open('a').value).toBe('');
});

it('belongs to one person in one library, and whoever signs in while writing goes on writing', () => {
  const thread = () => <I18nProvider><CommentThread comments={[]} newComment={{pageId: 'p', blockId: 'a'}} authorName="Me" onPost={vi.fn()} onDelete={vi.fn()} /></I18nProvider>;
  const {rerender} = render(thread());
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox');
  const as = (id: string | null) => { account.id = id; rerender(thread()); return box().value; };
  fireEvent.change(box(), {target: {value: 'from Ada'}});
  expect(as('ada')).toBe('from Ada');
  expect(as('bea')).toBe('');
  expect(as(null)).toBe('');
  expect(as('ada')).toBe('from Ada');
  setServerUrlOverride('https://other.example');
  expect(as('ada')).toBe('');
  setServerUrlOverride(null);
  expect(as('ada')).toBe('from Ada');

  // Signing in while writing loses neither text, on screen or on the device.
  as(null);
  fireEvent.change(box(), {target: {value: 'new'}});
  expect(as('ada')).toBe('new\n\nfrom Ada');
  expect(as(null)).toBe('');
  expect(as('ada')).toBe('new\n\nfrom Ada');
});

it('says before anything is written that a library is view only, and keeps what was written until then', async () => {
  const client = {} as DataClient;
  const onPost = vi.fn();
  render(<I18nProvider><DataProvider client={client}><CommentThread comments={[]} newComment={{pageId: 'p', blockId: 'a'}} authorName="Me" onPost={onPost} onDelete={vi.fn()} /></DataProvider></I18nProvider>);
  const box = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(box, {target: {value: 'half a thought'}});
  act(() => markNetworkViewOnly(client));
  expect(screen.getByText('Comments can only be added from the library’s web address.')).toBeTruthy();
  expect(box.value).toBe('half a thought');
  expect(screen.getByRole<HTMLButtonElement>('button').disabled).toBe(true);
  fireEvent.change(box, {target: {value: ''}});
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(onPost).not.toHaveBeenCalled();
});
