import * as Y from 'yjs';
import {act, cleanup, configure, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {COVER_PROPERTY_ID, getServerUrlOverride, OWNER_PROPERTY_ID, PageRevisionConflictError, setIdentityToken, setServerUrlOverride, type DataClient, type PageInput, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {sharesHistory} from '@/blockeditor/jsonSeed';
import {blockText, createDoc, decodeSnapshot, docToJSON, encodeSnapshot, rootBlocks, type BlockDocSnapshot, type NewBlock} from '@/blockeditor/model';
import {PageAppearanceHost} from '@/components/PageAppearanceHost';
import {ToastHost} from '@/components/ui/toast';
import {DataProvider} from '@/data';
import {readPageCover, writePageCover} from '@/lib/pageCover';
import {saveWhenPageCloses} from '@/lib/leaveBrowserPage';
import {anyPageSavePending, openPageIds, pageHasUnsavedEdits} from '@/lib/pageSaveStatus';
import {personLeft} from '@/lib/person';
import {saveBeforeLeaving} from '@/lib/saveBeforeLeaving';
import {ConfirmProvider, I18nProvider, PreferencesProvider, ThemeProvider} from '@/providers';
import {NavigationProvider, useNavigation, type NavigationContextValue} from '@/providers/NavigationProvider';
import {PaneDocument} from '../PaneDocument';

// A busy computer can take this long.
vi.setConfig({testTimeout: 30_000});
configure({asyncUtilTimeout: 8000});

const docOf = (page: StoredPage) => decodeSnapshot(page.data.blockdoc as BlockDocSnapshot);

/** A library in memory that takes and refuses changes as the server does (`store.ts`: upsertPageTx, applyPageUpdate). */
function library() {
  const pages = new Map<string, StoredPage>();
  /** What it answers to a change, and when page `a` is read. */
  let writes: number | 'lost' | 'silent' | 'ok' = 'ok', reads: number | 'silent' | 'ok' = 'ok';
  const sent: string[] = [];
  /** Every name that was sent, with a title or with the text. */
  const names: (string | null)[] = [];
  /** How long each of the next properties is on its way. */
  const delays: number[] = [];
  const unanswered: (() => void)[] = [];
  const say = (status: number) => { throw Object.assign(new Error(`OpenBook request failed (${status})`), {status}); };
  const snapshot = (doc: Y.Doc) => ({editorjs: {blocks: []}, values: [], names: [], editor: 'blocks', blockdoc: encodeSnapshot(doc)}) as unknown as PageSnapshot;
  const put = (id: string, name: string | null, blocks: NewBlock[]) => {
    const page = {id, name, data: snapshot(createDoc(blocks)), rev: 1, contentEpoch: 1, updatedAt: '2026-01-01', properties: {}, parentId: null, hostedDatabaseId: null} as unknown as StoredPage;
    pages.set(id, page);
    return page;
  };
  const text = (line: string, more?: Partial<NewBlock>): NewBlock => ({id: line, type: 'paragraph', text: line, ...more});
  put('a', 'A', [text('first'), text('second')]);
  put('b', 'B', [text('other')]);
  put('c', 'C', [text('third page')]);
  const change = (id: string, edit: (doc: Y.Doc) => void) => {
    const page = pages.get(id)!, doc = docOf(page);
    edit(doc);
    pages.set(id, {...page, data: snapshot(doc), rev: page.rev! + 1});
    return pages.get(id)!;
  };
  /** Every change goes through here. */
  const write = async <T, >(what: string, id: string | undefined, work: () => T): Promise<T> => {
    sent.push(what);
    if (writes === 'silent') return new Promise((_, fail) => { unanswered.push(() => fail(new Error('timed out'))); });
    if (typeof writes === 'number') say(writes);
    if (id && !pages.has(id)) say(404);
    const answer = work();
    if (writes === 'lost') { writes = 'ok'; say(502); }
    return answer;
  };
  /** One change to the text. It is refused if it builds on something that the page doesn't have. */
  const merge = (id: string, update: Uint8Array) => change(id, (doc) => {
    Y.applyUpdate(doc, update);
    if (doc.store.pendingStructs || doc.store.pendingDs) say(409);
  });
  const bytes = (update: string) => Uint8Array.from(atob(update), (c) => c.charCodeAt(0));
  let count = 0;
  const methods: Partial<Record<keyof DataClient, unknown>> = {
    connectionBaseUrl: 'https://books.example',
    listPages: async () => [...pages.values()],
    getInstanceInfo: async () => ({claimed: true, youRole: 'owner', you: {name: 'Me', subject: 'me', verifiedVia: 'local'}}),
    getMyPageAccess: undefined,
    getPage: async (id: string) => { if (id === 'a' && reads === 'silent') await new Promise<void>((done) => { unanswered.push(done); }); if (typeof reads === 'number' && id === 'a') say(reads); return pages.get(id) ?? null; },
    setPageProperties: async (id: string, properties: object) => {
      const arrive = () => {
        const page = pages.get(id)!;
        if (page.deletedAt) say(409);
        pages.set(id, {...page, properties: {...page.properties, ...properties}});
        return pages.get(id)!;
      };
      const delay = delays.shift();
      return delay ? write('properties', id, () => {}).then(() => new Promise((done) => { setTimeout(done, delay); })).then(arrive) : write('properties', id, arrive);
    },
    renamePage: async (id: string, name: string | null) => write('title', id, () => { names.push(name); pages.set(id, {...pages.get(id)!, name}); return pages.get(id)!; }),
    applyPageUpdate: async (id: string, update: string) => write('text', id, () => { merge(id, bytes(update)); return true; }),
    savePage: async (input: PageInput & {expectedRev?: number}) => write(input.id ? 'page' : 'new', input.id, () => {
      if (!input.id) { const id = `p${++count}`; put(id, input.name ?? null, [text('')]); return pages.get(id)!; }
      const page = pages.get(input.id)!;
      const {update} = input.data.blockdoc as {update: string};
      // An older revision is merged, but not one from before the page was replaced.
      if (input.expectedRev !== undefined && input.expectedRev < page.contentEpoch!) throw new PageRevisionConflictError(page);
      if (!sharesHistory(docOf(page), bytes(update))) throw new PageRevisionConflictError(page, 'foreign-history');
      names.push(input.name ?? null);
      merge(input.id, bytes(update));
      pages.set(input.id, {...pages.get(input.id)!, name: input.name ?? null});
      return pages.get(input.id)!;
    }),
  };
  const client = new Proxy(methods, {
    get: (all, key: string) => key in all ? all[key as keyof DataClient]
      : /^(subscribe|on)/.test(key) ? () => () => {} : key === 'then' ? undefined : async () => /^list/.test(key) ? [] : null,
    has: (all, key) => key in all,
  }) as unknown as DataClient;
  return {
    client, pages, put, text, change, sent, names, delays,
    answers: (next: typeof writes, alsoReads: typeof reads = 'ok') => { writes = next; reads = alsoReads; unanswered.splice(0).forEach((end) => end()); },
    lines: (id: string) => linesOf(docToJSON(docOf(pages.get(id)!))),
  };
}
const linesOf = (blocks: {text?: {t: string}[]}[]) => blocks.map(({text}) => (text ?? []).map(({t}) => t).join(''));

let nav: NavigationContextValue;
let books: ReturnType<typeof library>;
const Panes = () => {
  nav = useNavigation();
  return <>{nav.panes.map((pane) => <section key={pane.id}><PaneDocument pageId={pane.pageId} /></section>)}<PageAppearanceHost /><ToastHost /></>;
};
const Library = () => (
  <DataProvider key={getServerUrlOverride() ?? 'local'} client={books.client}><I18nProvider><PreferencesProvider><ThemeProvider><ConfirmProvider><NavigationProvider><Panes /></NavigationProvider></ConfirmProvider></ThemeProvider></PreferencesProvider></I18nProvider></DataProvider>
);
let view: ReturnType<typeof render>;
const lines = () => [...document.querySelectorAll('[data-block-text]')].map((el) => el.textContent);
const title = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Page title"]')!;
const go = async (id: string) => {
  await act(async () => nav.selectPage(id));
  await waitFor(() => expect(lines()).toContain({a: 'second', b: 'other', c: 'third page'}[id]));
};
const settle = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
/** Types at the start of a line, as a browser does. */
const type = async (line: string, text: string) => {
  const el = [...document.querySelectorAll<HTMLElement>('[data-block-text]')].find((one) => one.textContent === line)!;
  fireEvent.pointerDown(el); fireEvent.mouseDown(el); act(() => el.focus()); getSelection()!.collapse(el, 0); fireEvent.pointerUp(el);
  for (const data of text) await act(async () => { document.activeElement!.dispatchEvent(new InputEvent('beforeinput', {inputType: 'insertText', data, bubbles: true, cancelable: true})); });
};
const name = (text: string) => fireEvent.change(title(), {target: {value: text}});
/** The library can be reached again. */
const again = async () => { books.answers('ok'); await act(async () => { window.dispatchEvent(new Event('online')); }); };
const signIn = (sub: string | null) => act(async () => { setIdentityToken(null); personLeft(); if (sub) setIdentityToken(`${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`); });
/** What closing the window does: the browser asks by its own event, the Mac app when a page still has something unsaved. */
const closing = () => {
  const [browser, app] = [!window.dispatchEvent(new Event('beforeunload', {cancelable: true})), openPageIds().some(pageHasUnsavedEdits)].map((asks) => asks ? 'asks' : 'closes');
  return browser === app ? browser : `browser ${browser}, app ${app}`;
};
const allStored = () => waitFor(() => expect(closing()).toBe('closes'));
/** Waits for a message and follows it. */
const show = async (message: string) => {
  const text = await screen.findByText(message);
  await act(async () => { fireEvent.click(within(text.parentElement!).getByRole('button', {name: 'Show'})); });
};
/** It fades out. */
const nothingSaid = () => waitFor(() => expect(screen.queryByText(/saved yet|couldn’t be saved/)).toBeNull());
const copyShown = async () => { await show('Some of your text couldn’t be saved'); await screen.findByRole('button', {name: 'Save as a new page'}); };
const discard = async () => {
  fireEvent.click(screen.getByRole('button', {name: 'Discard'}));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Discard'}));
  await allStored();
};

let stop: () => void;
beforeEach(async () => {
  books = library();
  stop = saveWhenPageCloses();
  view = render(<Library />);
  await waitFor(() => expect(nav.pages.length).toBeGreaterThan(1));
  await go('a');
  books.sent.length = 0;
});
afterEach(async () => {
  await again();
  await allStored(); // nothing of one test is left for the next one
  await nothingSaid();
  cleanup(); stop();
  await signIn(null);
  setServerUrlOverride(null); localStorage.clear(); sessionStorage.clear(); history.replaceState(null, '', '/');
});

it('keeps what was typed before leaving, says so after a moment, and stores it once it can', async () => {
  books.answers(503, 503);
  await type('second', 'my ');
  name('Plan');
  await go('b');
  await settle(1000);
  expect(screen.queryByText(/saved yet/)).toBeNull(); // it can settle by itself
  expect(closing()).toBe('asks');
  expect(anyPageSavePending()).toBe(true);
  await screen.findByText('“Plan” isn’t saved yet');
  await again();
  await allStored();
  expect(books.lines('a')).toEqual(['first', 'my second']);
  expect(books.pages.get('a')!.name).toBe('Plan');
  await nothingSaid();
  expect(anyPageSavePending()).toBe(false);
});

it('sends only what is missing, once, also if the answer was lost', async () => {
  books.answers(503);
  await type('second', 'my ');
  await go('b');
  books.change('a', (doc) => blockText(rootBlocks(doc).get(0))!.insert(0, 'their '));
  books.pages.set('a', {...books.pages.get('a')!, name: 'Theirs'});
  await settle();
  books.sent.length = 0;
  books.answers('lost');
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await allStored();
  expect(books.sent).toEqual(['text']);
  expect(books.lines('a')).toEqual(['their first', 'my second']);
  expect(books.pages.get('a')!.name).toBe('Theirs');
});

it('stores what was typed in several places at once', async () => {
  books.answers(503);
  await type('second', 'my ');
  await type('first', 'very ');
  await go('b');
  await again();
  await allStored();
  expect(books.lines('a')).toEqual(['very first', 'my second']);
});

it.each([['can’t be reached', 503 as const], ['can be read', 'ok' as const]])('shows it when the page is opened again while the library %s', async (_, reads) => {
  books.answers(503, reads);
  await type('second', 'my ');
  name('Plan');
  await go('b');
  await act(async () => nav.selectPage('a'));
  await waitFor(() => expect(lines()).toEqual(['first', 'my second']));
  expect(title().value).toBe('Plan');
  expect(closing()).toBe('asks');
  await type('my second', 'all ');
  await go('b');
  expect(closing()).toBe('asks');
  await again();
  await allStored();
  expect(books.lines('a')).toEqual(['first', 'all my second']);
  expect(books.pages.get('a')!.name).toBe('Plan');
});

/** On a good connection the browser gets a last request, and the Mac app waits for the save. */
const QUIET = 'browser closes, app asks';

it('doesn’t ask in the browser right after typing, on the page or after leaving it, and sends what is missing', async () => {
  expect(closing()).toBe('closes');
  await type('second', 'my ');
  name('Plan');
  expect(closing()).toBe(QUIET);
  await go('b');
  if (openPageIds().some(pageHasUnsavedEdits)) expect(closing()).toBe(QUIET);
  await allStored();
  expect(books.lines('a')).toEqual(['first', 'my second']);
  expect(books.pages.get('a')!.name).toBe('Plan');

  await act(async () => nav.selectPage('a'));
  await waitFor(() => expect(lines()).toEqual(['first', 'my second']));
  await type('my second', 'all ');
  expect(closing()).toBe(QUIET);
  books.sent.length = 0;
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  expect(books.sent).toContain('text');
  expect(books.lines('a')).toEqual(['first', 'all my second']);
});

it('sends a title at once when the page is left, so that closing right after that can’t lose it', async () => {
  name('Plan');
  await act(async () => nav.selectPage('b'));
  expect(books.sent).toContain('title');
});

it.each(['on the page', 'after leaving it'])('asks when a save gets no answer for two seconds: %s', async (where) => {
  books.answers('silent');
  await type('second', 'my ');
  if (where === 'on the page') await waitFor(() => expect(books.sent).toContain('page'));
  else await go('b');
  expect(closing()).toBe(QUIET);
  await settle(2200);
  expect(closing()).toBe('asks');
});

it('asks when a title gets no answer for two seconds', async () => {
  books.answers('silent');
  name('Plan');
  await waitFor(() => expect(books.sent).toContain('title'));
  expect(closing()).toBe(QUIET);
  await settle(2200);
  expect(closing()).toBe('asks');
});

it('asks at once when the browser is offline, and only if something is unsaved', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  try {
    expect(closing()).toBe('closes');
    await type('second', 'my ');
    expect(closing()).toBe('asks');
  } finally { online.mockRestore(); }
  expect(closing()).toBe(QUIET);
});

it('asks once a save has failed, until it is stored', async () => {
  books.answers(503);
  await type('second', 'my ');
  name('Plan');
  await waitFor(() => expect(books.sent).toContain('page'));
  await waitFor(() => expect(closing()).toBe('asks'));
  await type('my second', 'all '); // that isn't sent yet, and still depends on the same connection
  expect(closing()).toBe('asks');
  books.answers('ok');
  await allStored();
  expect(books.lines('a')).toEqual(['first', 'all my second']);
});

it('answers the Mac app only when everything is stored', async () => {
  await type('second', 'my ');
  await expect(act(() => saveBeforeLeaving())).resolves.toBe('saved');
  expect(books.lines('a')).toEqual(['first', 'my second']);
  books.answers(503);
  await type('my second', 'all ');
  await go('b');
  await expect(act(() => saveBeforeLeaving())).resolves.toBe('failed');
  books.answers('ok');
  await expect(act(() => saveBeforeLeaving())).resolves.toBe('saved');
  expect(books.lines('a')).toEqual(['first', 'all my second']);
});

it('sends the text but not the title when the window closes anyway', async () => {
  books.answers(503);
  await type('second', 'my ');
  name('Plan');
  await go('b');
  await settle();
  books.answers('ok');
  books.sent.length = 0;
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  expect(books.sent).toContain('text');
  expect(books.sent).not.toContain('title');
});

const replaced = () => books.pages.set('a', {...books.put('a', 'A', [books.text('all new')]), rev: 9, contentEpoch: 9});
it.each<[string, () => unknown]>([
  ['the line was deleted', () => books.change('a', (doc) => rootBlocks(doc).delete(1, 1))],
  ['the page was replaced', replaced],
  ['the page is gone', () => books.pages.delete('a')],
  ['the page is in the Trash', () => books.pages.set('a', {...books.pages.get('a')!, deletedAt: '2026-01-02'})],
  ['they may only read it now', () => books.pages.set('a', {...books.pages.get('a')!, access: {edit: false}} as StoredPage)],
  ['the change is refused', () => books.answers(403)],
])('offers it as a copy when %s', async (_, happens) => {
  books.answers(503);
  await type('second', 'my ');
  await go('b');
  happens();
  const [before, refused] = [books.pages.get('a') && books.lines('a'), _ === 'the change is refused'];
  if (!refused) books.answers('ok');
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await copyShown();
  expect(lines()).toEqual(['my second']);
  screen.getByText('“A” can’t take this any more. What you wrote is still here.');
  expect(closing()).toBe('asks');
  expect(books.pages.get('a') && books.lines('a')).toEqual(before);
  const requests = books.sent.length;
  await settle(1500);
  expect(books.sent.length).toBe(requests); // it isn't tried again
  books.answers('ok');
  fireEvent.click(screen.getByRole('button', {name: 'Save as a new page'}));
  await waitFor(() => expect(books.pages.get('p1') && books.lines('p1')).toEqual(['my second']));
  await allStored();
});

it('offers a line of somebody else that only got a tick, or lost a word', async () => {
  books.put('a', 'A', [books.text('second', {type: 'todo'}), books.text('two words'), books.text('not this')]);
  await go('b'); await go('a');
  books.answers(503);
  await act(async () => { fireEvent.click(document.querySelector('[role="checkbox"], input[type="checkbox"]')!); });
  await type('two words', '');
  const el = document.activeElement!;
  getSelection()!.setBaseAndExtent(el.firstChild!.firstChild ?? el.firstChild!, 0, el.firstChild!.firstChild ?? el.firstChild!, 4);
  await act(async () => { el.dispatchEvent(new InputEvent('beforeinput', {inputType: 'deleteContentBackward', bubbles: true, cancelable: true})); });
  expect(lines()[1]).toBe('words');
  await go('b');
  replaced();
  await again();
  await copyShown();
  expect(lines()).toEqual(['second', 'words']);
  await discard();
});

it('keeps it from everybody else, and stores it when its writer is back', async () => {
  await signIn('mira');
  await go('b'); await go('a');
  books.answers(503);
  await type('second', 'my ');
  await go('b');
  await screen.findByText('“A” isn’t saved yet');
  await signIn('noor');
  // Closing still asks, so it says why, without what or whose.
  const reason = await screen.findByText('Changes from another account aren’t saved yet');
  expect(within(reason.parentElement!).queryByRole('button', {name: 'Show'})).toBeNull();
  await waitFor(() => expect(screen.queryByText('“A” isn’t saved yet')).toBeNull());
  expect(closing()).toBe('asks');
  await again();
  await go('a');
  expect(lines()).toEqual(['first', 'second']);
  await signIn(null);
  await settle(1200);
  expect(books.lines('a')).toEqual(['first', 'second']);
  await signIn('mira');
  await waitFor(() => expect(books.lines('a')).toEqual(['first', 'my second']));
  await allStored();
});

it('waits for its own library', async () => {
  books.answers(503);
  await type('second', 'my ');
  await go('b');
  const first = books;
  const change = (to: string | null, next: typeof books) => act(async () => { setServerUrlOverride(to); books = next; view.rerender(<Library />); });
  await change('https://second.example', library());
  first.answers('ok');
  await act(async () => nav.selectPage('a'));
  await waitFor(() => expect(lines()).toEqual(['first', 'second']));
  expect(first.lines('a')).toEqual(['first', 'second']);
  await show('A page isn’t saved yet');
  expect(getServerUrlOverride()).toBeNull();
  await change(null, first);
  await waitFor(() => expect(lines()).toEqual(['first', 'my second']));
  await allStored();
  expect(first.lines('a')).toEqual(['first', 'my second']);
});

it('leaves a title alone that somebody else has given since, and offers the typed one', async () => {
  books.answers(503);
  name('Mine');
  await go('b');
  books.pages.set('a', {...books.pages.get('a')!, name: 'Theirs'});
  await again();
  await copyShown();
  expect(title().value).toBe('Mine');
  screen.getByText('“Theirs” can’t take this any more. What you wrote is still here.');
  expect(books.pages.get('a')!.name).toBe('Theirs');
  await discard();
});

it.each(['stays open', 'is left again', 'is closed'])('doesn’t put a title that came back while the library was away over a newer one: the page %s', async (then) => {
  books.answers(503, 503);
  name('Mine');
  await go('b');
  books.pages.set('a', {...books.pages.get('a')!, name: 'Theirs'});
  await show('“Mine” isn’t saved yet');
  await waitFor(() => expect(title().value).toBe('Mine'));
  expect(closing()).toBe('asks');
  books.sent.length = 0;
  if (then === 'is left again') await go('b');
  books.answers('ok');
  if (then === 'is closed') await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  else await act(async () => { window.dispatchEvent(new Event('online')); });
  await copyShown();
  expect(title().value).toBe('Mine');
  expect(books.pages.get('a')!.name).toBe('Theirs');
  expect(books.sent).not.toContain('title');
  await discard();
  await act(async () => nav.selectPage('a'));
  await waitFor(() => expect(title().value).toBe('Theirs'));
});

it('stores a title that came back while the library was away, if nobody has given another', async () => {
  books.answers(503, 503);
  name('Mine');
  await go('b');
  await act(async () => nav.selectPage('a'));
  await waitFor(() => expect(title().value).toBe('Mine'));
  name('Mine too');
  books.answers('ok');
  await allStored();
  expect(books.pages.get('a')!.name).toBe('Mine too');
});

it('leaves out of a copy what was saved already', async () => {
  await type('first', '1');
  const el = document.activeElement!;
  const erase = () => act(async () => { el.dispatchEvent(new InputEvent('beforeinput', {inputType: 'deleteContentForward', bubbles: true, cancelable: true})); });
  await erase(); // the f, and that is saved
  await waitFor(() => expect(books.lines('a')).toEqual(['1irst', 'second']));
  await allStored();
  books.answers(503);
  await type('second', 'my ');
  await go('b');
  replaced();
  await again();
  await copyShown();
  expect(lines()).toEqual(['my second']);
  await discard();
});

it('has one message for several pages, and shows the one that was left last', async () => {
  books.answers(503);
  await type('second', 'my ');
  await go('b');
  name('Bee');
  await go('c');
  await show('2 pages aren’t saved yet');
  await waitFor(() => expect(title().value).toBe('Bee'));
  await screen.findByText('“A” isn’t saved yet');
  await again();
  await waitFor(() => expect(books.pages.get('b')!.name).toBe('Bee'));
  await allStored();
  expect(books.lines('a')).toEqual(['first', 'my second']);
});

/** Page properties: the owner above the title, and what a page looks like. */
const owner = () => within(document.querySelector<HTMLElement>('section')!).queryByText(/^(Kim|Lee|Noor)$/)?.textContent;
const setOwner = async (person: string) => {
  const now = owner();
  const button = now ? screen.getByText(now).closest('button')! : await screen.findByText('Set owner').then((label) => label.closest('button')!);
  await act(async () => { fireEvent.keyDown(button, {key: 'Enter'}); });
  const field = within(await screen.findByRole('menu')).getByRole('textbox');
  fireEvent.change(field, {target: {value: person}});
  await act(async () => { fireEvent.keyDown(field, {key: 'Enter'}); });
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
};
const COVER = {kind: 'gradient', css: 'linear-gradient(red, blue)'} as const;
const setCover = () => act(async () => writePageCover('a', COVER));
const stored = (id: string = OWNER_PROPERTY_ID) => books.pages.get('a')!.properties?.[id];
const theyChange = (properties: object) => books.pages.set('a', {...books.pages.get('a')!, properties: {...books.pages.get('a')!.properties, ...properties}});
const NOT_SAVED = 'A change to “A” couldn’t be saved';

it('saves a property with one request, and has nothing to say or ask then', async () => {
  await setOwner('Kim');
  expect(books.sent).toEqual(['properties']);
  expect(closing()).toBe('closes');
  expect(owner()).toBe('Kim');
});

it('keeps properties until they are saved, also after the page was left, and shows them there', async () => {
  books.answers(503);
  await setOwner('Kim');
  await setCover();
  expect(owner()).toBe('Kim');
  expect(closing()).toBe('asks');
  const message = await screen.findByText('“A” isn’t saved yet');
  expect(within(message.parentElement!).queryByRole('button', {name: 'Show'})).toBeNull(); // it is open
  await go('b');
  await show('“A” isn’t saved yet');
  await waitFor(() => expect(owner()).toBe('Kim'));
  expect(readPageCover('a')).toEqual(COVER);
  await setOwner('Lee');
  await again();
  await allStored();
  expect([stored(), stored(COVER_PROPERTY_ID)]).toEqual(['Lee', COVER]);
  expect(owner()).toBe('Lee');
  await nothingSaid();
});

it('counts a page once, whatever isn’t saved on it', async () => {
  books.answers(503);
  await setOwner('Kim');
  await type('second', 'my ');
  await go('b');
  await settle(3500);
  screen.getByText('“A” isn’t saved yet');
});

it('doesn’t send a property again if only the answer was lost', async () => {
  books.answers('lost');
  await setOwner('Kim');
  await allStored();
  expect(books.sent).toEqual(['properties']);
  expect(stored()).toBe('Kim');
});

it('asks when a property gets no answer for two seconds', async () => {
  books.answers('silent');
  await setOwner('Kim');
  await settle(2200);
  expect(closing()).toBe('asks');
});

it('answers the Mac app only when the properties are saved', async () => {
  books.answers(503);
  await setOwner('Kim');
  await expect(act(() => saveBeforeLeaving())).resolves.toBe('failed');
  books.answers('ok');
  await expect(act(() => saveBeforeLeaving())).resolves.toBe('saved');
  expect(stored()).toBe('Kim');
});

it('leaves a property alone that somebody else has changed since, and offers the other one', async () => {
  books.answers(503);
  await setOwner('Kim');
  await setCover();
  theyChange({[OWNER_PROPERTY_ID]: 'Noor'});
  await again();
  const message = await screen.findByText(NOT_SAVED);
  await allStored();
  expect([stored(), stored(COVER_PROPERTY_ID)]).toEqual(['Noor', COVER]);
  await waitFor(() => expect(owner()).toBe('Noor'));
  await act(async () => { fireEvent.click(within(message.parentElement!).getByRole('button', {name: 'Try again'})); });
  await allStored();
  expect(stored()).toBe('Kim');
  expect(owner()).toBe('Kim');
});

it('doesn’t offer a property any more once another was chosen', async () => {
  books.answers(503);
  await setOwner('Kim');
  theyChange({[OWNER_PROPERTY_ID]: 'Noor'});
  await again();
  await screen.findByText(NOT_SAVED);
  await waitFor(() => expect(owner()).toBe('Noor'));
  await setOwner('Lee');
  await nothingSaid();
  expect(stored()).toBe('Lee');
});

it.each<[string, boolean, () => unknown]>([
  ['the change is refused', true, () => books.answers(403)],
  ['the change is too large', true, () => books.answers(413)],
  ['they may only read the page now', true, () => books.pages.set('a', {...books.pages.get('a')!, access: {edit: false}} as StoredPage)],
  ['the page is in the Trash', false, () => books.pages.set('a', {...books.pages.get('a')!, deletedAt: '2026-01-02'})],
  ['the page is gone', false, () => books.pages.delete('a')],
])('says so when %s, and doesn’t go on trying', async (_, canTry, happens) => {
  books.answers(503);
  await setCover();
  await go('b');
  if (!_.startsWith('the change')) books.answers('ok');
  happens();
  await act(async () => { window.dispatchEvent(new Event('online')); });
  const message = await screen.findByText(NOT_SAVED);
  await allStored();
  expect(!!within(message.parentElement!).queryByRole('button', {name: 'Try again'})).toBe(canTry);
  if (canTry) expect(readPageCover('a')).toBeNull();
  const requests = books.sent.length;
  await settle(1500);
  expect(books.sent.length).toBe(requests);
  expect(screen.getAllByText(NOT_SAVED)).toHaveLength(1);
  fireEvent.click(within(message.closest<HTMLElement>('[data-toast-id]')!).getByRole('button', {name: 'Close'}));
});

it('keeps properties from everybody else, and saves them when their person is back', async () => {
  await signIn('mira');
  books.answers(503);
  await setOwner('Kim');
  await setCover();
  await signIn('noor');
  await screen.findByText('Changes from another account aren’t saved yet');
  await waitFor(() => expect(owner()).toBeUndefined());
  expect(readPageCover('a')).toBeNull();
  await again();
  await settle(1200);
  expect(books.pages.get('a')!.properties).toEqual({});
  await signIn('mira');
  await allStored();
  expect([stored(), stored(COVER_PROPERTY_ID)]).toEqual(['Kim', COVER]);
  await waitFor(() => expect(owner()).toBe('Kim'));
});

it('offers a property only to the person who chose it', async () => {
  await signIn('mira');
  books.answers(403);
  await setOwner('Kim');
  await screen.findByText(NOT_SAVED);
  await signIn('noor');
  await nothingSaid();
  await signIn('mira');
  const message = await screen.findByText(NOT_SAVED);
  fireEvent.click(within(message.closest<HTMLElement>('[data-toast-id]')!).getByRole('button', {name: 'Close'}));
});

it('saves properties only in their own library', async () => {
  books.answers(503);
  await setCover();
  const first = books;
  const change = (to: string | null, next: typeof books) => act(async () => { setServerUrlOverride(to); books = next; view.rerender(<Library />); });
  await change('https://second.example', library());
  first.answers('ok');
  await act(async () => nav.selectPage('a'));
  await waitFor(() => expect(readPageCover('a')).toBeNull());
  await settle(1200);
  expect([books, first].map(({pages}) => pages.get('a')!.properties)).toEqual([{}, {}]);
  await change(null, first);
  await allStored();
  expect(stored(COVER_PROPERTY_ID)).toEqual(COVER);
});

it('says nothing about an old cover that only this device had', async () => {
  books.answers(403);
  localStorage.setItem('openbook.cover.c', JSON.stringify(COVER));
  await go('c');
  await waitFor(() => expect(books.sent).toEqual(['properties']));
  await settle(300);
  expect(screen.queryByText(/couldn’t be saved/)).toBeNull();
  expect(closing()).toBe('closes');
});

/** Title and text come back to the page while the library is away, and somebody has renamed it since. */
const bringBackBoth = async () => {
  books.answers(503, 503);
  await type('second', 'my ');
  name('Mine');
  await go('b');
  books.pages.set('a', {...books.pages.get('a')!, name: 'Theirs'});
  await show('“Mine” isn’t saved yet');
  await waitFor(() => expect([title().value, ...lines()]).toEqual(['Mine', 'first', 'my second']));
  books.sent.length = books.names.length = 0;
};
const online = () => act(async () => { window.dispatchEvent(new Event('online')); });
it.each<[string, () => unknown]>([
  ['the page stays open', async () => { books.answers('ok'); await online(); }],
  ['more is typed', async () => { books.answers('ok'); await type('my second', 'all '); }],
  ['looking takes long', async () => {
    books.answers('ok', 'silent');
    await type('my second', 'all ');
    await settle(2500);
    expect(books.names).not.toContain('Mine');
    books.answers('ok');
  }],
  ['the page is left at once', async () => { books.answers('ok'); await go('b'); }],
  ['the page is left while looking', async () => { books.answers('ok', 'silent'); await online(); await go('b'); await settle(300); books.answers('ok'); }],
  ['the window closes', async () => {
    books.answers('ok');
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(books.sent).toContain('text');
  }],
])('sends no title that came back before it has looked, not with the text either: %s', async (_, happens) => {
  await bringBackBoth();
  await happens();
  await copyShown();
  expect(title().value).toBe('Mine');
  expect(books.names).not.toContain('Mine');
  expect(books.pages.get('a')!.name).toBe('Theirs');
  await discard();
  expect(books.lines('a')[1]).toMatch(/my second$/);
});

it('doesn’t save text under an old name after the library was away', async () => {
  books.answers(503);
  await type('second', 'my ');
  await waitFor(() => expect(books.sent).toContain('page'));
  books.pages.set('a', {...books.pages.get('a')!, name: 'Theirs'});
  books.answers('ok');
  await online();
  await allStored();
  expect(books.lines('a')).toEqual(['first', 'my second']);
  expect(books.pages.get('a')!.name).toBe('Theirs');
  await waitFor(() => expect(title().value).toBe('Theirs'));
});

it('leaves a newer name alone when a title is typed on an open page while the library is away', async () => {
  books.answers(503);
  name('Mine');
  await waitFor(() => expect(books.sent).toContain('title'));
  books.pages.set('a', {...books.pages.get('a')!, name: 'Theirs'});
  books.answers('ok');
  await copyShown();
  expect(books.pages.get('a')!.name).toBe('Theirs');
  await discard();
});

it('knows a title of its own that arrived with the text', async () => {
  books.answers('lost');
  await type('second', 'my ');
  name('Plan');
  await waitFor(() => expect(books.pages.get('a')!.name).toBe('Plan'));
  books.answers(503);
  name('Plan B');
  await settle(1000);
  books.answers('ok');
  await allStored();
  expect(books.pages.get('a')!.name).toBe('Plan B');
  await nothingSaid();
});

it('saves the last of two quick changes of a property, however long the first one takes', async () => {
  books.delays.push(700, 0);
  await setOwner('Kim');
  await setOwner('Lee');
  expect(closing()).toBe(QUIET);
  await allStored();
  await settle(900);
  expect(stored()).toBe('Lee');
  expect(owner()).toBe('Lee');
});

it('saves the last change of a property also if the first one arrives very late', async () => {
  books.delays.push(4500, 0);
  await setOwner('Kim');
  await setOwner('Lee');
  await settle(2500);
  await allStored();
  await settle(2500);
  expect(stored()).toBe('Lee');
});

it('sends the last change of a property when the window closes before the first is answered', async () => {
  books.delays.push(700, 0);
  await setOwner('Kim');
  await setOwner('Lee');
  books.sent.length = 0;
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  expect(books.sent).toEqual(['properties']);
});

it('doesn’t go on showing a cover that was refused when the page can’t be read any more either', async () => {
  books.answers(403, 403);
  await setCover();
  const message = await screen.findByText(NOT_SAVED);
  expect(readPageCover('a')).toBeNull();
  fireEvent.click(within(message.closest<HTMLElement>('[data-toast-id]')!).getByRole('button', {name: 'Close'}));
});
