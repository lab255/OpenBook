import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import type {DataClient, StoredComment, StoredPage, StoredSuggestion} from '@book.dev/sdk';
import {blockText, createDoc, encodeSnapshot, findBlock} from '@/blockeditor/model';
import {DataProvider} from '@/data';
import {registerBlockEditorDoc} from '@/lib/aiBridge';
import {I18nProvider} from '@/providers';

const {copyText} = vi.hoisted(() => ({copyText: vi.fn(async () => true)}));

vi.mock('@/lib/pageActions', () => ({copyText}));
vi.mock('@/lib/useCanWrite', async (original) => ({...await original<object>(), useInstanceAnswer: () => ({info: null, said: true})}));
vi.mock('@/blockeditor/RichTextEditor', () => ({
  RichTextEditor: ({ariaLabel}: {ariaLabel: string}) => <textarea aria-label={ariaLabel} />,
  RichTextView: ({runs}: {runs: Array<{t: string}>}) => <p>{runs.map((run) => run.t).join('')}</p>,
  runsHaveText: () => false,
}));

import {MENU_DESTRUCTIVE_CLASS} from '@/components/ui/menu-components';
import {CommentThread} from '../CommentThread';
import {SuggestionCard} from '../SuggestionCard';

const suggestion: StoredSuggestion = {
  id: 'suggestion-1',
  pageId: 'page-1',
  authorKind: 'human',
  authorName: 'Reviewer',
  kind: 'replace-text',
  target: {blockId: 'block-1'},
  before: 'old words',
  after: 'new words',
  status: 'open',
  payload: {summary: 'Replace the words', blockId: 'block-1', text: 'what it would really say'},
  createdAt: '2026-08-11T00:00:00.000Z',
  updatedAt: '2026-08-11T00:00:00.000Z',
};

const comment: StoredComment = {
  id: 'comment-1',
  pageId: 'page-1',
  suggestionId: null,
  blockId: 'block-1',
  authorName: 'Reviewer',
  body: [{t: 'quoted comment'}],
  createdAt: '2026-08-11T00:00:00.000Z',
};

const page = {id: 'page-1', name: 'Garden diary', databaseId: 'db-1', properties: {},
  data: {blockdoc: encodeSnapshot(createDoc([{id: 'block-1', type: 'paragraph', text: 'what it says'}]))}} as unknown as StoredPage;
const getPage = vi.fn(async () => page);
const client = {getPage} as unknown as DataClient;
const card = (s: StoredSuggestion, onAccept = vi.fn(), onReject = vi.fn()) => (
  <I18nProvider>
    <DataProvider client={client}>
      <SuggestionCard suggestion={s} comments={[]} authorName="Reviewer" edits onAccept={onAccept} onReject={onReject} onPostComment={vi.fn()} onDeleteComment={vi.fn()} />
    </DataProvider>
  </I18nProvider>
);

/** Every card is in view, unless a test says otherwise. */
let inView = true;
beforeEach(() => {
  inView = true;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly tell: (entries: Array<{isIntersecting: boolean}>) => void) {}
    observe() { this.tell([{isIntersecting: inView}]); }
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('review context menus', () => {
  it('says itself what accepting does when that lets others see a row', async () => {
    render(card({...suggestion, payload: {applyKind: 'show_row', summary: 'Fix a typo'}}));
    expect(await screen.findByText('Make this row visible to everyone who can see its database.')).toBeTruthy();
    expect(screen.queryByText(/old words|new words|Replace text/)).toBeNull();
  });

  it('shows what would change, not what came with it', async () => {
    render(card({...suggestion, kind: 'delete'}));
    expect(await screen.findByText('what it would really say')).toBeTruthy();
    expect(screen.getByText('what it says')).toBeTruthy();
    expect(screen.getByText(/Garden diary/)).toBeTruthy();
    expect(screen.queryByText(/old words|new words|Replace|Delete/)).toBeNull();
  });

  it('can only reject one that is about another page', async () => {
    const onReject = vi.fn();
    render(card({...suggestion, payload: {...suggestion.payload, pageId: 'page-2'}}, vi.fn(), onReject));
    expect(await screen.findByText(/something that isn’t on this page/)).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Accept'})).toBeNull();
    expect(screen.queryByText('Replace text')).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Reject'}));
    expect(onReject).toHaveBeenCalled();
  });

  it('is dismissed, not rejected, when nothing is left to change', async () => {
    render(card({...suggestion, payload: {...suggestion.payload, blockId: 'gone'}}));
    expect(await screen.findByRole('button', {name: 'Dismiss'})).toBeTruthy();
    expect(screen.queryByRole('button', {name: /Accept|Reject/})).toBeNull();
  });

  it('says whose words are left once it is settled', () => {
    render(card({...suggestion, status: 'accepted'}));
    expect(screen.getByText(/Reviewer.* wrote:/)).toBeTruthy();
    expect(screen.getByText('new words')).toBeTruthy();
  });

  it('renders suggestion actions and reuses the accept handler', async () => {
    const onAccept = vi.fn();
    render(card(suggestion, onAccept));
    await screen.findByText('what it would really say');

    fireEvent.contextMenu(document.querySelector('[data-suggestion="suggestion-1"]')!);

    const reject = screen.getByRole('menuitem', {name: 'Reject suggestion'});
    for (const className of MENU_DESTRUCTIVE_CLASS.split(' ')) {
      expect(reject.className.split(' ')).toContain(className);
    }
    expect(screen.getByRole('menuitem', {name: 'Copy'})).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', {name: 'Accept suggestion'}));

    await waitFor(() => expect(onAccept).toHaveBeenCalledWith(suggestion));
  });

  it('accepts only what it shows: when that has changed, it shows it anew and waits', async () => {
    const onAccept = vi.fn();
    render(card(suggestion, onAccept));
    await screen.findByText('what it says');
    getPage.mockResolvedValue({...page, data: {blockdoc: encodeSnapshot(createDoc([{id: 'block-1', type: 'paragraph', text: 'something new'}]))}} as unknown as StoredPage);
    try {
      fireEvent.click(screen.getByRole('button', {name: 'Accept'}));
      expect(await screen.findByText('something new')).toBeTruthy();
      expect(screen.getByRole('status').textContent).toContain('changed since');
      expect(onAccept).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', {name: 'Accept'}));
      await waitFor(() => expect(onAccept).toHaveBeenCalledTimes(1));
    } finally { getPage.mockResolvedValue(page); }
  });

  it('keeps up with a page that is opened after it', async () => {
    render(card(suggestion));
    await screen.findByText('what it says');
    const doc = createDoc([{id: 'block-1', type: 'paragraph', text: 'what it says'}]);
    let close = () => {};
    act(() => { close = registerBlockEditorDoc('page-1', doc); });
    try {
      act(() => blockText(findBlock(doc, 'block-1')!.block)!.insert(0, 'Now '));
      expect(await screen.findByText('Now what it says')).toBeTruthy();
    } finally { act(close); }
  });

  it('is only worked out where it can be seen, and reads the page once with the others', async () => {
    inView = false;
    render(<>{card(suggestion)}{card({...suggestion, id: 'suggestion-2'})}</>);
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    expect(getPage).not.toHaveBeenCalled();
    cleanup();
    inView = true;
    render(<>{card(suggestion)}{card({...suggestion, id: 'suggestion-2'})}</>);
    await waitFor(() => expect(screen.getAllByText('what it says')).toHaveLength(2));
    expect(getPage).toHaveBeenCalledTimes(1);
  });

  it('does not keep the others waiting for one that gets no answer, and still takes that answer', async () => {
    vi.useFakeTimers();
    try {
      let answer!: (value: StoredPage) => void;
      getPage.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
      render(<>{card(suggestion)}{card({...suggestion, id: 'suggestion-2'})}</>);
      const shown = (): Array<string | null> => screen.queryAllByText('what it says').map((line) => line.closest('[data-suggestion]')!.getAttribute('data-suggestion'));
      await act(() => vi.advanceTimersByTimeAsync(2900));
      expect(shown()).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(shown()).toEqual(['suggestion-2']);
      answer(page);
      await act(() => vi.advanceTimersByTimeAsync(10));
      expect(shown()).toEqual(['suggestion-1', 'suggestion-2']);
    } finally { vi.useRealTimers(); }
  });

  it('keeps the sign of a line to itself, whatever breaks the text has, and says how much is folded', async () => {
    const lines = Array.from({length: 12}, (_, i) => ({type: 'paragraph', text: i ? `line ${i}` : 'one\n+ two'}));
    render(card({...suggestion, authorName: `Ana\u202E${'a'.repeat(200)}`, payload: {applyKind: 'append_blocks', blocks: lines}}));
    const text = await screen.findByText(/^one/);
    expect(text.textContent).toBe('one\n+ two');
    expect(text.previousElementSibling!.textContent).toBe('+');
    expect(screen.queryByText('line 9')).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'and 4 more'}));
    expect(screen.getByText('line 9')).toBeTruthy();
    expect(screen.getByText(/^\u2068Ana/).textContent!.length).toBeLessThan(90);
  });

  it('copies the text of an individual comment card', () => {
    render(
      <I18nProvider>
        <CommentThread
          comments={[comment]}
          newComment={{pageId: 'page-1', blockId: 'block-1', suggestionId: null}}
          authorName="Reviewer"
          onPost={vi.fn()}
          onDelete={vi.fn()}
        />
      </I18nProvider>,
    );

    fireEvent.contextMenu(screen.getByText('quoted comment').closest('li')!);
    fireEvent.click(screen.getByRole('menuitem', {name: 'Copy'}));

    expect(copyText).toHaveBeenCalledWith('quoted comment');
  });

  it('deletes an individual comment from its destructive context-menu action', () => {
    const onDelete = vi.fn();
    render(
      <I18nProvider>
        <CommentThread
          comments={[comment]}
          newComment={{pageId: 'page-1', blockId: 'block-1', suggestionId: null}}
          authorName="Reviewer"
          onPost={vi.fn()}
          onDelete={onDelete}
        />
      </I18nProvider>,
    );

    fireEvent.contextMenu(screen.getByText('quoted comment').closest('li')!);

    const deleteComment = screen.getByRole('menuitem', {name: 'Delete comment'});
    for (const className of MENU_DESTRUCTIVE_CLASS.split(' ')) {
      expect(deleteComment.className.split(' ')).toContain(className);
    }
    fireEvent.click(deleteComment);

    expect(onDelete).toHaveBeenCalledWith('comment-1');
  });

  it('keeps composer context-menu events inside the draft', () => {
    const onContextMenu = vi.fn();
    render(
      <div onContextMenu={onContextMenu}>
        <I18nProvider>
          <CommentThread
            comments={[]}
            newComment={{pageId: 'page-1', blockId: 'block-1', suggestionId: null}}
            authorName="Reviewer"
            onPost={vi.fn()}
            onDelete={vi.fn()}
          />
        </I18nProvider>
      </div>,
    );

    fireEvent.contextMenu(screen.getByRole('textbox', {name: 'Comment body'}));

    expect(onContextMenu).not.toHaveBeenCalled();
  });
});
