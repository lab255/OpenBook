import {afterEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {I18nProvider} from '@/providers';
import type {TextRun} from '@/blockeditor/model';
import {CommentThread} from '../CommentThread';

vi.mock('@/blockeditor/RichTextEditor', () => ({
  RichTextEditor: ({value, onChange}: {value: TextRun[]; onChange: (runs: TextRun[]) => void}) =>
    <textarea value={value.map((run) => run.t).join('')} onChange={(e) => onChange([{t: e.target.value}])} />,
  RichTextView: () => null,
  runsHaveText: (runs: TextRun[]) => runs.some((run) => run.t.trim()),
}));
afterEach(() => { cleanup(); localStorage.clear(); });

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
