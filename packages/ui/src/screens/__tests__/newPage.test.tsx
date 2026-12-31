import {act, cleanup, configure, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {getServerUrlOverride, PageRevisionConflictError, setIdentityToken, setServerUrlOverride, type DataClient, type PageInput, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {blockText, createDoc, decodeSnapshot, docToJSON, encodeSnapshot, rootBlocks, type BlockDocSnapshot, type NewBlock} from '@/blockeditor/model';
import {rowNames} from '@/components/database/rowNames';
import {DataProvider} from '@/data';
import {changeNewPage, isNewPage} from '@/lib/newPage';
import {setIconPersister, writePageIcon} from '@/lib/pageIcon';
import {pageLinks} from '@/lib/pageLinks';
import {openPageIds, pageHasUnsavedEdits} from '@/lib/pageSaveStatus';
import {personLeft} from '@/lib/person';
import {saveBeforeLeaving} from '@/lib/saveBeforeLeaving';
import {unsavedPage} from '@/lib/unsavedPages';
import {ConfirmProvider, I18nProvider, PreferencesProvider, ThemeProvider} from '@/providers';
import {NavigationProvider, useNavigation, type NavigationContextValue} from '@/providers/NavigationProvider';
import {PaneDocument} from '../PaneDocument';

// A busy computer can take this long.
vi.setConfig({testTimeout: 20_000});
configure({asyncUtilTimeout: 5000});

const showToast = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/toast', async (original) => ({...await original<object>(), showToast}));

/** A library in memory. `hold` keeps back every answer to `make` or `load` until `go`. */
function library() {
  const pages = new Map<string, StoredPage & {key?: string}>();
  const waiting: {what: string; go: () => void}[] = [];
  const held = new Set<string>();
  const pause = (what: string) => held.has(what) ? new Promise<void>((go) => { waiting.push({what, go}); }) : Promise.resolve();
  const put = (id: string, name: string | null, blocks?: NewBlock[]): StoredPage => {
    const data = {editorjs: {blocks: []}, values: [], names: [], ...blocks && {editor: 'blocks', blockdoc: encodeSnapshot(createDoc(blocks))}} as unknown as PageSnapshot;
    const page = {id, name, data, rev: 1, contentEpoch: 0, updatedAt: '2026-01-01', properties: {}, parentId: null, hostedDatabaseId: null} as unknown as StoredPage;
    pages.set(id, page);
    return page;
  };
  put('old', 'Old', [{id: 'o', type: 'paragraph', text: 'old text'}]);
  put('other', 'Other', [{id: 't', type: 'paragraph', text: 'other text'}]);
  let failures = 0, loses = 0, losesStored = 0, count = 0, saves = 0, readable = true, reachable = true, writable = true;
  const trashed: string[] = [], rows: object[] = [];
  const methods: Partial<Record<keyof DataClient, unknown>> = {
    connectionBaseUrl: 'https://books.example',
    listPages: async () => [...pages.values()],
    getInstanceInfo: async () => ({claimed: true, youRole: 'owner', you: {name: 'Me', subject: 'me', verifiedVia: 'local'}}),
    getMyPageAccess: undefined,
    getPage: async (id: string) => { await pause('load'); if (!readable && id !== 'other') throw new Error('offline'); return pages.get(id) ?? null; },
    deletePage: async (id: string) => { if (!reachable) throw new Error('offline'); trashed.push(id); return pages.delete(id); },
    listRows: async () => rows,
    renamePage: async (id: string, name: string | null) => { if (!writable) throw new Error('offline'); return Object.assign(pages.get(id)!, {name}); },
    savePage: async (input: PageInput & {expectedRev?: number}) => {
      if (input.id) {
        const page = pages.get(input.id)!;
        if (input.expectedRev !== undefined && input.expectedRev !== page.rev) throw new PageRevisionConflictError(page, 'stale-base');
        await pause('store');
        saves++;
        if (!writable) throw new Error('offline');
        Object.assign(page, {data: input.data, name: input.name, rev: page.rev! + 1});
        if (losesStored-- > 0) throw new Error('the answer was lost');
        return page;
      }
      await pause('make');
      if (failures-- > 0) throw new Error('offline');
      const known = [...pages.values()].find(({key}) => key && key === input.idempotencyKey);
      const page = known ?? Object.assign(put(`p${++count}`, input.name ?? null), {key: input.idempotencyKey, parentId: input.parentId ?? null});
      if (loses-- > 0) throw new Error('the answer was lost');
      return page;
    },
  };
  const client = new Proxy(methods, {
    get: (all, key: string) => key in all ? all[key as keyof DataClient]
      : /^(subscribe|on)/.test(key) ? () => () => {} : key === 'then' ? undefined : async () => /^list/.test(key) ? [] : null,
    has: (all, key) => key in all,
  }) as unknown as DataClient;
  return {
    client, pages, put, trashed, rows,
    reach: (can: boolean) => { reachable = can; },
    hold: (what: string) => held.add(what),
    go: async (what: string) => {
      held.delete(what);
      await act(async () => { for (const one of waiting.splice(0)) { if (one.what === what) one.go(); else waiting.push(one); } });
    },
    fail: (times = 1) => { failures = times; },
    lose: () => { loses = 1; },
    loseStored: (times = 1) => { losesStored = times; },
    saves: () => saves,
    read: (can: boolean) => { readable = can; },
    write: (can: boolean) => { writable = can; },
    text: (id: string) => texts(docToJSON(decodeSnapshot(pages.get(id)!.data.blockdoc as BlockDocSnapshot))),
    made: () => [...pages.keys()].filter((id) => id.startsWith('p')),
  };
}
const texts = (blocks: {text?: {t: string}[]}[]) => blocks.map(({text}) => (text ?? []).map(({t}) => t).join(''));

let nav: NavigationContextValue;
let books: ReturnType<typeof library>;
const Panes = () => {
  nav = useNavigation();
  return <>{nav.panes.map((pane) => <section key={pane.id} aria-label={pane.id}><PaneDocument pageId={pane.pageId} /></section>)}<input aria-label="search" /></>;
};
const Library = () => (
  <DataProvider key={getServerUrlOverride() ?? 'local'} client={books.client}><I18nProvider><PreferencesProvider><ThemeProvider><ConfirmProvider><NavigationProvider><Panes /></NavigationProvider></ConfirmProvider></ThemeProvider></PreferencesProvider></I18nProvider></DataProvider>
);
let view: ReturnType<typeof render>;
const open = async () => {
  view = render(<Library />);
  await waitFor(() => expect(nav.pages.length).toBeGreaterThan(1));
  await act(async () => nav.selectPage('old'));
  await waitFor(() => expect(lines()).toEqual(['old text']));
};
const settle = (ms = 20) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const start = async (make = () => nav.createPage()) => {
  await act(async () => { void make(); }); // as a button does: the page itself says what fails
  await settle();
};
const title = (pane = 'primary') => screen.getByRole('region', {name: pane}).querySelector<HTMLTextAreaElement>('[aria-label="Page title"]')!;
const lines = (pane = 'primary') => {
  const root = screen.getByRole('region', {name: pane});
  return [...(root.querySelector('[data-new-page]') ?? root).querySelectorAll('[data-block-text]')].map((el) => el.textContent);
};
const standIn = () => document.querySelector('[data-new-page]');
const focused = () => document.activeElement as HTMLElement;
/** Types in the text that has the cursor, as a browser does. */
const type = async (text: string) => {
  for (const data of text) {
    const key = data === '\n' ? {inputType: 'insertParagraph'} : {inputType: 'insertText', data};
    await act(async () => { focused().dispatchEvent(new InputEvent('beforeinput', {...key, bubbles: true, cancelable: true})); });
  }
};
const name = (text: string) => fireEvent.change(title(), {target: {value: text}});

beforeEach(() => { books = library(); showToast.mockClear(); });
afterEach(async () => {
  cleanup();
  // The window is gone, and with it what a page that was still open had to store.
  await Promise.resolve();
  for (const id of ['old', 'other', ...books.made()]) unsavedPage(id)?.take();
  setIconPersister(null); localStorage.clear(); sessionStorage.clear(); history.replaceState(null, '', '/');
});

it('is there at once, and hands title, text and cursor to the page when that has loaded', async () => {
  await open();
  books.hold('make'); books.hold('load');
  await start();
  expect(focused()).toBe(title());
  name('Shopping');
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk\neg');
  await books.go('make');
  await settle();
  expect(nav.currentPageId).toBeNull(); // nothing can act on it yet
  await type('gs');
  expect(lines()).toEqual(['milk', 'eggs']);
  await books.go('load');
  await waitFor(() => expect(standIn()).toBeNull());
  expect(nav.currentPageId).toBe('p1');
  expect(title().value).toBe('Shopping');
  expect(lines()).toEqual(['milk', 'eggs']);
  expect(focused().textContent).toBe('eggs');
  await type('!');
  expect(lines()).toEqual(['milk', 'eggs!']);
  await waitFor(() => expect(books.text('p1')).toEqual(['milk', 'eggs!']), {timeout: 10_000});
  await waitFor(() => expect(books.pages.get('p1')!.name).toBe('Shopping'));
  expect(books.text('old')).toEqual(['old text']);
});

/** What closing the window does now: the browser asks by its own event, the Mac app when a page here still has something unsaved (`saveBeforeLeaving`). */
const closing = () => {
  const [browser, app] = [!window.dispatchEvent(new Event('beforeunload', {cancelable: true})), openPageIds().some(pageHasUnsavedEdits)]
    .map((asks) => asks ? 'asks' : 'closes');
  return browser === app ? browser : `browser ${browser}, app ${app}`;
};
const newPageIds = () => nav.panes.map(({pageId}) => pageId).filter(isNewPage);
const ready = () => waitFor(() => expect(standIn()).toBeNull());
const textOf = (line: string) => [...document.querySelectorAll<HTMLElement>('[data-block-text]')].find((el) => el.textContent === line)!;
const click = (el: HTMLElement) => { fireEvent.pointerDown(el); fireEvent.mouseDown(el); act(() => el.focus()); getSelection()!.collapse(el, 0); fireEvent.pointerUp(el); };
const stored = (id: string, text: string[]) => waitFor(() => expect(books.text(id)).toEqual(text), {timeout: 10_000});

// The four cases of the review.
it('gives the text of the page that you went back to its own keys, and the new page what was typed there', async () => {
  await open();
  books.hold('make');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('for the new one');
  await act(async () => nav.goBack());
  await waitFor(() => expect(lines()).toEqual(['old text']));
  click(textOf('old text'));
  await type('hello ');
  expect(lines()).toEqual(['hello old text']);
  await books.go('make');
  await stored('p1', ['for the new one']);
  await stored('old', ['hello old text']);
  expect(nav.currentPageId).toBe('old'); // not taken to the new page any more
  expect(nav.canGoForward).toBe(false);
  await act(async () => nav.selectPage('p1'));
  await waitFor(() => expect(lines()).toEqual(['for the new one']));
});

it('waits for the text of a page only as long as that page is open', async () => {
  await open();
  books.hold('load');
  await act(async () => nav.selectPage('other'));
  act(() => title().focus());
  fireEvent.keyDown(title(), {key: 'Enter'});
  expect(focused()).toBe(document.body); // takes nothing yet, and shows it
  await act(async () => nav.goBack());
  await books.go('load');
  await waitFor(() => expect(lines()).toEqual(['old text']));
  click(textOf('old text'));
  await type('hello ');
  expect(lines()).toEqual(['hello old text']);
  await act(async () => nav.selectPage('other'));
  await waitFor(() => expect(lines()).toEqual(['other text']));
  expect(focused()).toBe(document.body);
});

it('gives the cursor to the text of a page after Enter in its title, once it is there', async () => {
  await open();
  books.hold('load');
  await act(async () => nav.selectPage('other'));
  act(() => title().focus());
  fireEvent.keyDown(title(), {key: 'Enter'});
  await books.go('load');
  await waitFor(() => expect(focused().textContent).toBe('other text'));
});

it.each([['at once', 0], ['after more than ten seconds', 11_000]])('goes on where you left off when you come back to the text %s', async (_, ms) => {
  await open();
  books.hold('make');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk ');
  act(() => screen.getByLabelText('search').focus());
  if (ms) {
    vi.useFakeTimers({shouldAdvanceTime: true});
    await act(() => vi.advanceTimersByTimeAsync(ms));
    vi.useRealTimers();
  }
  const text = textOf('milk ');
  act(() => text.focus());
  getSelection()!.collapse(text.firstChild, 5);
  await type('eggs');
  await books.go('make');
  await ready();
  expect(lines()).toEqual(['milk eggs']);
});

// Leaving.
it('takes the cursor also when the library answers before the screen is drawn', async () => {
  await open();
  await act(async () => { // which draws at its end
    void nav.createPage();
    await new Promise((done) => setTimeout(done, 30));
    expect(books.made()).toEqual(['p1']);
    expect(standIn()).toBeNull();
  });
  await ready();
  expect(nav.currentPageId).toBe('p1');
  expect(focused()).toBe(title());
});

it('takes the cursor to the text of a page that is still empty', async () => {
  await open();
  books.hold('load');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await books.go('load');
  await ready();
  await type('milk');
  expect(lines()).toEqual(['milk']);
});

it('leaves the cursor with somebody who went elsewhere', async () => {
  await open();
  books.hold('load');
  await start();
  name('Plan');
  act(() => screen.getByLabelText('search').focus());
  await books.go('load');
  await ready();
  expect(focused()).toBe(screen.getByLabelText('search'));
  expect(title().value).toBe('Plan');
});

it('ends when you open another page, also while its own page loads', async () => {
  await open();
  books.hold('load');
  await start();
  name('Plan');
  await act(async () => nav.selectPage('other'));
  await books.go('load');
  await waitFor(() => expect(lines()).toEqual(['other text']));
  await waitFor(() => expect(books.pages.get('p1')!.name).toBe('Plan'));
  expect(title().value).toBe('Other');
  await act(async () => nav.goBack());
  await waitFor(() => expect(nav.currentPageId).toBe('old'));
});

it('goes back with the browser too, and from there one page at a time', async () => {
  await open();
  await act(async () => nav.selectPage('other'));
  await waitFor(() => expect(lines()).toEqual(['other text']));
  books.hold('make');
  await start();
  name('Plan');
  history.back();
  await waitFor(() => expect(nav.currentPageId).toBe('other'));
  await settle(50);
  expect(location.search).toContain('page=other');
  history.back();
  await waitFor(() => expect(nav.currentPageId).toBe('old'));
  await settle(50);
  expect(location.search).toContain('page=old');
  await books.go('make');
  await waitFor(() => expect(books.pages.get('p1')!.name).toBe('Plan'));
  expect(nav.currentPageId).toBe('old');
});

it('goes back also from the first page of this browser tab, and forward leads nowhere from a new page', async () => {
  history.replaceState(null, '', '/?page=old');
  await open();
  await act(async () => nav.selectPage('other'));
  await waitFor(() => expect(lines()).toEqual(['other text']));
  await act(async () => nav.goBack());
  await waitFor(() => expect(nav.currentPageId).toBe('old'));
  books.hold('make');
  await start();
  await act(async () => nav.goForward());
  await settle(50);
  expect(standIn()).toBeTruthy();
  await act(async () => nav.goBack());
  await waitFor(() => expect(nav.currentPageId).toBe('old'));
});

it('takes one step back from the page that was opened from a new page', async () => {
  await open();
  books.hold('make');
  await start();
  await act(async () => nav.selectPage('other'));
  await waitFor(() => expect(lines()).toEqual(['other text']));
  await settle(50);
  history.back();
  await waitFor(() => expect(nav.currentPageId).toBe('old'));
  await settle(50);
  expect(location.search).toContain('page=old');
});

it('takes nothing from the page beside it, and stores what it has when its pane closes', async () => {
  await open();
  await act(async () => nav.openInSplit('other'));
  await waitFor(() => expect(lines('secondary')).toEqual(['other text']));
  books.hold('make');
  await start();
  expect(focused()).toBe(title('secondary'));
  fireEvent.keyDown(title('secondary'), {key: 'Enter'});
  await type('new');
  click(textOf('old text'));
  await type('A ');
  expect(lines()).toEqual(['A old text']);
  expect(lines('secondary')).toEqual(['new']);
  await act(async () => nav.closeSplit());
  await books.go('make');
  await stored('p1', ['new']);
  expect(nav.panes.map(({pageId}) => pageId)).toEqual(['old']);
});

it('keeps two pages made in a row apart', async () => {
  await open();
  books.hold('make');
  await start();
  name('First');
  await start();
  name('Second');
  await books.go('make');
  await ready();
  await waitFor(() => expect(books.made().map((id) => books.pages.get(id)!.name)).toEqual(['First', 'Second']));
  expect(title().value).toBe('Second');
});

it('leaves an empty page behind without a word', async () => {
  await open();
  books.hold('make');
  await start();
  await act(async () => nav.goBack());
  await books.go('make');
  await settle();
  expect(books.made()).toEqual(['p1']);
  expect(books.pages.get('p1')!.rev).toBe(1);
  expect(showToast).not.toHaveBeenCalled();
});

// Failures.
it('stays with its text when the page can’t be made, and tries again without making a second one', async () => {
  await open();
  books.lose();
  await start();
  name('Plan');
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  expect(screen.getByRole('alert').textContent).toContain('What you wrote is still here');
  expect(lines()).toEqual(['milk']);
  books.fail();
  fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
  await settle();
  expect(screen.getByRole('alert')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
  await ready();
  expect(lines()).toEqual(['milk']);
  await stored('p1', ['milk']);
  expect(books.made()).toEqual(['p1']);
});

it('says so when the page is made but can’t be opened, and opens it on trying again', async () => {
  await open();
  books.hold('load');
  await start();
  name('Plan');
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  books.read(false);
  await books.go('load');
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('What you wrote is still here'));
  await type(' and tea');
  books.read(true);
  fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
  await ready();
  expect(title().value).toBe('Plan');
  await stored('p1', ['milk and tea']);
  expect(books.made()).toEqual(['p1']);
});

it('offers the text again if the page fails after you left', async () => {
  await open();
  books.hold('make');
  books.fail();
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  await act(async () => nav.goBack());
  await books.go('make');
  // Nothing but "Show" ends the message, and closing the window asks.
  await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.objectContaining({message: 'A new page couldn’t be saved', durationMs: Infinity, keep: true})));
  expect(closing()).toBe('asks');
  await act(async () => showToast.mock.lastCall![0].onAction());
  expect(lines()).toEqual(['milk']);
  fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
  await ready();
  await stored('p1', ['milk']);
  await waitFor(() => expect(closing()).toBe('closes'));
});

it('stores the title when you go on right after the page took over', async () => {
  await open();
  books.hold('load');
  await start();
  name('Plan');
  fireEvent.keyDown(title(), {key: 'Enter'});
  await books.go('load');
  await ready();
  await act(async () => nav.selectPage('other'));
  await settle(50);
  expect(books.pages.get('p1')!.name).toBe('Plan');
});

it.each([
  ['its title and text', 'Plan', 'milk', '', true],
  ['its title', 'Plan', '', '', true],
  ['its text', '', 'milk', '', true],
  ['what was typed after that', 'Plan', 'milk', ' and eggs', true],
  ['all of it, with the library out of reach', 'Plan', 'milk', '', false],
])('keeps %s if you leave right after the page took over and it can’t be saved', async (_, called, text, more, reads) => {
  await open();
  books.hold('load');
  await start();
  if (called) name(called);
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type(text);
  books.write(false);
  await books.go('load');
  await ready();
  await type(more);
  expect(closing()).toBe('asks');
  books.read(reads);
  await act(async () => nav.selectPage('other'));
  await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.objectContaining({message: 'A new page couldn’t be saved', durationMs: Infinity, keep: true})));
  expect(closing()).toBe('asks');
  await act(async () => showToast.mock.lastCall![0].onAction());
  expect(title().value).toBe(called);
  expect(lines()).toEqual([text + more]);
  books.read(true);
  books.write(true);
  fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
  await ready();
  await stored('p1', [text + more]);
  await waitFor(() => expect(books.pages.get('p1')!.name ?? '').toBe(called));
  await waitFor(() => expect(closing()).toBe('closes'));
  expect(books.made()).toEqual(['p1']);
});

/** A new page whose page in the library has just taken over, with all of this still to be stored. */
const takenOver = async (called: string, text: string, writes = true) => {
  await open();
  books.hold('load');
  await start();
  name(called);
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type(text);
  books.write(writes);
  await books.go('load');
  await ready();
};

it('says nothing if you leave right after the page took over and it is saved', async () => {
  await takenOver('Plan', 'milk');
  await act(async () => nav.selectPage('other'));
  await stored('p1', ['milk']);
  await waitFor(() => expect(closing()).toBe('closes'));
  await settle(50);
  expect(books.saves()).toBe(1);
  expect(showToast).not.toHaveBeenCalled();
});

it('asks on closing the window until the page that took over has stored everything', async () => {
  await takenOver('Plan', 'milk');
  expect(closing()).toBe('asks');
  await stored('p1', ['milk']);
  await waitFor(() => expect(closing()).toBe('closes'));
  await act(async () => nav.selectPage('other'));
  await settle(50);
  expect(showToast).not.toHaveBeenCalled();
});

it.each(['Try again', 'Discard'])('offers the text again if you leave right after the page took over and only the answers are lost: %s', async (then) => {
  await takenOver('Plan', 'milk');
  books.loseStored(2);
  await act(async () => nav.selectPage('other'));
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  expect(books.text('p1')).toEqual(['milk']);
  await act(async () => showToast.mock.lastCall![0].onAction());
  expect(lines()).toEqual(['milk']);
  if (then === 'Discard') {
    await answer('Discard');
    return waitFor(() => expect(books.trashed).toEqual(['p1']));
  }
  act(() => textOf('milk').focus());
  getSelection()!.collapse(textOf('milk').firstChild, 4);
  await type(' and tea');
  fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
  await ready();
  await stored('p1', ['milk and tea']);
  await settle(50);
  expect(lines()).toEqual(['milk and tea']);
  return undefined;
});

/** The page in the library takes nothing but titles and icons, until this is called. */
const refuseText = () => {
  const save = books.client.savePage;
  books.client.savePage = async (input) => { if (input.id) throw new Error('offline'); return save.call(books.client, input); };
  return () => { books.client.savePage = save; };
};
/** Leaves the page that took over, and shows what couldn't be stored. */
const leaveAndShow = async () => {
  await act(async () => nav.selectPage('other'));
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  await act(async () => showToast.mock.lastCall![0].onAction());
};
const tryAgain = () => fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
/** Somebody else puts these lines in the page, in place of what it had. */
const replaceText = (...text: string[]) => {
  const page = books.pages.get('p1')!;
  Object.assign(page, {data: books.put('draft', null, text.map((line) => ({type: 'paragraph', text: line}))).data, rev: page.rev! + 1, contentEpoch: page.contentEpoch! + 1});
};

const storedIcon = () => books.pages.get('p1')!.properties?.sys_icon;
const keepIcons = () => setIconPersister((id, icon) => { Object.assign(books.pages.get(id)!, {icon, properties: {sys_icon: icon}}); });

it.each([['an icon that its page had', false], ['the icon chosen in it', true]])('leaves a newer icon alone when it is stored later, with %s', async (_, chosen) => {
  await open();
  keepIcons();
  books.hold('load');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  if (chosen) act(() => changeNewPage(newPageIds()[0], {icon: '🍎'}));
  await books.go('load');
  await ready();
  if (!chosen) act(() => writePageIcon('p1', '🍎'));
  expect(storedIcon()).toBe('🍎');
  const works = refuseText();
  await leaveAndShow();
  act(() => writePageIcon('p1', '🍐'));
  works();
  tryAgain();
  await ready();
  await stored('p1', ['milk']);
  expect(storedIcon()).toBe('🍐');
});

it.each(['on screen', 'after leaving'])('sends an icon again that the library refused: %s', async (where) => {
  await open();
  let refused = true;
  setIconPersister(async (id, icon) => {
    if (refused) throw new Error('403');
    Object.assign(books.pages.get(id)!, {icon, properties: {sys_icon: icon}});
  });
  books.hold('load');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  act(() => changeNewPage(newPageIds()[0], {icon: '🍎'}));
  await books.go('load');
  await ready();
  const works = refuseText();
  await leaveAndShow();
  expect(storedIcon()).toBeUndefined();
  works();
  refused = false;
  tryAgain();
  if (where === 'after leaving') await act(async () => nav.selectPage('old'));
  await waitFor(() => expect(storedIcon()).toBe('🍎'));
  await stored('p1', ['milk']);
});

it('stores an icon that is chosen when it is offered again', async () => {
  await takenOver('Plan', 'milk');
  keepIcons();
  const works = refuseText();
  await leaveAndShow();
  act(() => changeNewPage(newPageIds()[0], {icon: '🌻'}));
  works();
  tryAgain();
  await ready();
  expect(storedIcon()).toBe('🌻');
});

it.each(['on screen', 'after leaving'])('leaves out a title that was stored already when somebody else has changed it since: %s', async (where) => {
  await takenOver('Plan', 'milk');
  const works = refuseText();
  await leaveAndShow();
  expect(books.pages.get('p1')!.name).toBe('Plan');
  Object.assign(books.pages.get('p1')!, {name: 'Final plan'});
  works();
  if (where === 'after leaving') { books.hold('make'); books.hold('load'); }
  tryAgain();
  if (where === 'after leaving') { await act(async () => nav.goBack()); await books.go('load'); }
  await waitFor(() => expect(closing()).toBe('closes'), {timeout: 10_000});
  expect(books.text('p1')).toEqual(['milk']);
  expect(books.pages.get('p1')!.name).toBe('Final plan');
});

it.each([['as it was', 'Plan'], ['with a change to it', 'Plan, by Mira']])('has a title that the page can’t take in its text once, however often it is stored: %s', async (_, line) => {
  await takenOver('Plan', 'milk', false);
  await leaveAndShow();
  Object.assign(books.pages.get('p1')!, {name: 'Final plan'});
  books.write(true);
  books.loseStored();
  const again = async () => {
    books.hold('load');
    tryAgain();
    await act(async () => nav.goBack());
    await books.go('load');
  };
  showToast.mockClear();
  await again();
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  expect(books.text('p1')).toEqual(['Plan', 'milk']);
  const page = books.pages.get('p1')!, doc = decodeSnapshot(page.data.blockdoc as BlockDocSnapshot);
  blockText(rootBlocks(doc).get(0))!.insert(4, line.slice(4));
  Object.assign(page, {data: {...page.data, blockdoc: encodeSnapshot(doc)}, rev: page.rev! + 1});
  await act(async () => showToast.mock.lastCall![0].onAction());
  await again();
  await waitFor(() => expect(closing()).toBe('closes'));
  expect(books.text('p1')).toEqual([line, 'milk']);
});

it('brings only what was typed here to a page whose text was replaced meanwhile', async () => {
  await open();
  books.hold('load');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  replaceText('theirs', 'hers');
  await books.go('load');
  await ready();
  expect(lines()).toEqual(['milk', 'theirs', 'hers']);
  getSelection()!.collapse(textOf('hers').firstChild, 4);
  act(() => textOf('hers').focus());
  await type(' and mine');
  books.write(false);
  await leaveAndShow();
  expect(lines()).toEqual(['milk', 'theirs', 'hers and mine']);
  replaceText('theirs', 'hers', 'newer');
  books.write(true);
  tryAgain();
  await ready();
  await stored('p1', ['milk', ' and mine', 'theirs', 'hers', 'newer']);
});

it('never puts text of somebody else in the Trash with a page left right after it took over', async () => {
  await open();
  books.hold('load');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  Object.assign(books.pages.get('p1')!, {data: books.put('draft', null, [{type: 'paragraph', text: 'theirs'}]).data});
  await books.go('load');
  await ready();
  books.loseStored(2);
  await act(async () => nav.selectPage('other'));
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  await act(async () => showToast.mock.lastCall![0].onAction());
  await answer('Discard');
  await settle(100);
  expect(books.trashed).toEqual([]);
  expect(books.text('p1')).toContain('theirs');
});

for (const [again, change] of [['as it was', ''], ['with what was typed since', ' and tea']]) {
  it(`has its text once when storing it worked but the answer was lost, ${again}`, async () => {
    await open();
    books.hold('make');
    books.loseStored();
    await start();
    name('Plan');
    fireEvent.keyDown(title(), {key: 'Enter'});
    await type('milk\neggs');
    await act(async () => nav.goBack());
    await books.go('make');
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(books.text('p1')).toEqual(['milk', 'eggs']);
    await act(async () => showToast.mock.lastCall![0].onAction());
    if (change) {
      name('Plan B');
      act(() => textOf('eggs').focus());
      getSelection()!.collapse(textOf('eggs').firstChild, 4);
      await type(change);
    }
    fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
    await ready();
    expect(lines()).toEqual(['milk', `eggs${change}`]);
    await stored('p1', ['milk', `eggs${change}`]);
    await waitFor(() => expect(books.pages.get('p1')!.name).toBe(change ? 'Plan B' : 'Plan'));
  });
}

it('has its text once also when it is stored again without being shown', async () => {
  await open();
  books.hold('make');
  books.loseStored();
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  await act(async () => nav.goBack());
  await books.go('make');
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  await act(async () => showToast.mock.lastCall![0].onAction());
  books.hold('make'); books.hold('load');
  fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
  await act(async () => nav.goBack());
  await books.go('load');
  await waitFor(() => expect(closing()).toBe('closes'));
  expect(books.text('p1')).toEqual(['milk']);
});

it('waits for the dialog that chooses a picture', async () => {
  await open();
  books.hold('load');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  // Where the picture's block has its field.
  const field = Object.assign(document.createElement('input'), {type: 'file'});
  standIn()!.append(field);
  field.click();
  await books.go('load');
  await settle(150);
  expect(standIn()).toBeTruthy();
  act(() => { field.dispatchEvent(new Event('cancel', {bubbles: true})); });
  await ready();
  await stored('p1', ['milk']);
});

it('waits while the cursor is in a field of a menu or a block', async () => {
  await open();
  books.hold('load');
  await start();
  const field = document.createElement('input');
  standIn()!.append(field);
  act(() => field.focus());
  await books.go('load');
  await settle(150);
  expect(focused()).toBe(field);
  act(() => title().focus());
  await ready();
});

it('is the parent of a page made with [[ in it, also before the library has it', async () => {
  await open();
  books.hold('make');
  await start();
  const made = pageLinks.createPage('Child', newPageIds()[0]);
  await books.go('make');
  await act(async () => { await made; });
  expect(books.pages.get('p2')).toMatchObject({name: 'Child', parentId: 'p1'});
});

it.each(['at another moment', 'at that very moment'])('makes the page that you choose with [[ when the list of pages changes %s', async (when) => {
  await open();
  click(document.querySelector<HTMLElement>('[data-block-text]')!);
  fireEvent.keyDown(focused(), {key: 'Enter'});
  await type('[[Child');
  await act(async () => {
    if (when === 'at that very moment') nav.setPageHint('old', 'Renamed');
    fireEvent.keyDown(focused(), {key: 'Enter'});
  });
  await waitFor(() => expect(document.querySelector('.obe-text a')?.textContent).toContain('Child'));
  expect([...books.pages.values()].map(({name}) => name)).toContain('Child');
  expect(document.querySelector('.obe-slash')).toBeNull();
});

it('comes back with its library when another one is open by the time it fails', async () => {
  await open();
  const first = books;
  books.hold('make');
  books.fail();
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  // As the app does on a change of the address.
  const change = (to: string | null, next: typeof books) => act(async () => { setServerUrlOverride(to); books = next; view.rerender(<Library />); });
  await change('https://second.example', library());
  await waitFor(() => expect(nav.pages.length).toBeGreaterThan(1));
  await first.go('make');
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  expect(closing()).toBe('asks');
  await act(async () => showToast.mock.lastCall![0].onAction());
  expect(getServerUrlOverride()).toBeNull();
  await change(null, first);
  await waitFor(() => expect(lines()).toEqual(['milk']));
  fireEvent.click(screen.getByRole('button', {name: 'Try again'}));
  await ready();
  await stored('p1', ['milk']);
  await waitFor(() => expect(closing()).toBe('closes'));
});

const answer = async (button: string) => {
  fireEvent.click(await screen.findByRole('button', {name: 'Discard'}));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: button}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
};

it('gives up what is in a page that can’t be made only when you say so', async () => {
  await open();
  books.fail();
  await start();
  name('Plan');
  await answer('Cancel');
  expect(title().value).toBe('Plan');
  await answer('Discard');
  await waitFor(() => expect(nav.currentPageId).toBe('old'));
  expect(closing()).toBe('closes');
  expect(showToast).not.toHaveBeenCalled();
  expect(books.trashed).toEqual([]);
});

it('asks once when the window closes on a new page and a row’s name that aren’t saved, until neither is left', async () => {
  await open();
  books.fail();
  await start();
  name('Plan');
  await screen.findByRole('button', {name: 'Discard'});
  let reachable = false;
  books.client.updateRow = async () => { if (!reachable) throw new Error('offline'); return {} as never; };
  const names = rowNames(books.client, 'db');
  await act(async () => { await names.rename('other', 'New', 'Other', undefined); });
  expect(closing()).toBe('asks');
  // The Mac app hears one answer for both, and has one question for that.
  vi.useFakeTimers({shouldAdvanceTime: true});
  const heard: string[] = [];
  const leaving = saveBeforeLeaving((state) => heard.push(state));
  await act(() => vi.advanceTimersByTimeAsync(3000));
  vi.useRealTimers();
  expect(await leaving).toBe('failed');
  expect(heard).toEqual(['saving', 'failed']);
  await answer('Discard');
  expect(closing()).toBe('asks'); // for the name
  reachable = true;
  await act(async () => { await names.retry(); });
  expect(closing()).toBe('closes');
});

it('puts the page of a new page you discard in the Trash, with what was sent to it', async () => {
  await open();
  books.hold('make');
  await start();
  name('Plan');
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk');
  await act(async () => nav.selectPage('old'));
  books.loseStored();
  await books.go('make');
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  expect(books.text('p1')).toEqual(['milk']); // it arrived, but not the answer
  await act(async () => showToast.mock.lastCall![0].onAction());
  fireEvent.click(await screen.findByRole('button', {name: 'Discard'}));
  expect((await screen.findByRole('dialog')).textContent).toContain('goes to the Trash');
  expect(screen.getByRole('dialog').textContent).not.toContain('undone');
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Discard'}));
  await waitFor(() => expect(books.trashed).toEqual(['p1']));
  await waitFor(() => expect(nav.pages.map(({id}) => id)).not.toContain('p1'));
});

it.each<[string, () => void]>([
  ['has another name', () => { books.pages.get('p1')!.name = 'Team notes'; }],
  ['has text', () => { Object.assign(books.pages.get('p1')!, {data: books.put('draft', null, [{type: 'paragraph', text: 'theirs'}]).data}); }],
  ['has an icon', () => { books.pages.get('p1')!.properties = {sys_icon: '🌱'} as never; }],
  ['has a page in it', () => { books.put('child', 'Its child').parentId = 'p1'; }],
  ['has rows', () => { books.pages.get('p1')!.hostedDatabaseId = 'db'; books.rows.push({id: 'row'}); }],
  ['can’t be reached', () => { books.reach(false); }],
])('leaves the page of a new page you discard where it is if it %s', async (_, happens) => {
  await open();
  books.read(false);
  await start();
  name('Plan');
  await waitFor(() => expect(books.made()).toEqual(['p1']));
  await screen.findByRole('button', {name: 'Discard'});
  books.read(true);
  happens();
  await answer('Discard');
  await waitFor(() => expect(nav.currentPageId).toBe('old'));
  await settle(100);
  books.reach(true);
  await settle(100);
  expect(books.trashed).toEqual([]);
  expect(books.made()).toEqual(['p1']);
});

it('puts an untouched page in the Trash', async () => {
  await open();
  books.read(false);
  await start();
  name('Plan');
  await screen.findByRole('button', {name: 'Discard'});
  books.read(true);
  await answer('Discard');
  await waitFor(() => expect(books.trashed).toEqual(['p1']));
});

it('is in the lists under the title that was typed', async () => {
  await open();
  books.hold('make'); books.hold('load');
  await start();
  name('Plan');
  await books.go('make');
  const listed = () => nav.pages.find(({id}) => id === 'p1')?.name;
  await waitFor(() => expect(listed()).toBe('Plan'));
  name('Plan B');
  await books.go('load');
  await ready();
  expect(listed()).toBe('Plan B');
  expect(nav.pageLabel('p1')).toBe('Plan B');
});

it('goes back to the page before if making one is refused', async () => {
  await open();
  books.client.savePage = async () => { throw new Error('OpenBook request failed (403 No): {"error":"no"}'); };
  await start();
  expect(nav.currentPageId).toBe('old');
  expect(standIn()).toBeNull();
});

// What the page has already.
it('writes over nothing that somebody else put there meanwhile', async () => {
  await open();
  books.hold('load');
  await start();
  name('Mine');
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('my line');
  Object.assign(books.pages.get('p1')!, {name: 'Theirs', data: books.put('x', null, [{id: 'h', type: 'paragraph', text: 'their line'}]).data});
  await books.go('load');
  await ready();
  expect(title().value).toBe('Theirs');
  expect(lines()).toEqual(['Mine', 'my line', 'their line']);
  expect(focused().textContent).toBe('my line');
});

it('nor when it is stored after you left', async () => {
  await open();
  books.hold('load');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('my line');
  await act(async () => nav.selectPage('other'));
  books.put('x', null, [{id: 'h', type: 'paragraph', text: 'their line'}]);
  const theirs = {...books.pages.get('p1')!, data: books.pages.get('x')!.data, rev: 2, key: books.pages.get('p1')!.key};
  const save = books.client.savePage;
  let first = true;
  books.client.savePage = async (input) => { if (first) { first = false; books.pages.set('p1', theirs); } return save.call(books.client, input); };
  await books.go('load');
  await stored('p1', ['my line', 'their line']);
});

it('is one step to undo, apart from what follows', async () => {
  await open();
  books.hold('load');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  await type('milk\neggs');
  await books.go('load');
  await ready();
  await type('!');
  const undo = () => act(async () => { focused().dispatchEvent(new InputEvent('beforeinput', {inputType: 'historyUndo', bubbles: true, cancelable: true})); });
  await undo();
  expect(lines()).toEqual(['milk', 'eggs']);
  await undo();
  expect(lines()).toEqual(['']);
  expect(nav.currentPageId).toBe('p1');
});

// Paste and input methods.
it('keeps pasted text, and hands nothing over in the middle of a word from an input method', async () => {
  await open();
  books.hold('load');
  await start();
  fireEvent.keyDown(title(), {key: 'Enter'});
  const data = new DataTransfer();
  data.setData('text/plain', 'one\ntwo');
  await act(async () => { focused().dispatchEvent(Object.assign(new InputEvent('beforeinput', {inputType: 'insertFromPaste', bubbles: true, cancelable: true}), {dataTransfer: data})); });
  expect(lines()).toEqual(['one', 'two']);
  const at = focused();
  fireEvent.compositionStart(at);
  await books.go('load');
  await settle(150);
  expect(standIn()).not.toBeNull();
  expect(focused()).toBe(at);
  fireEvent.compositionEnd(at);
  await ready();
  expect(lines()).toEqual(['one', 'two']);
});

it('opens a database with the title typed for it', async () => {
  await open();
  const make = vi.fn(async () => ({}));
  books.client.createDatabase = make as never;
  books.hold('make');
  await start(() => nav.createDatabasePage());
  name('Tasks');
  await books.go('make');
  await ready();
  expect(make).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(books.pages.get('p1')!.name).toBe('Tasks'));
});

it('shows nothing of it to somebody else, and stores it as nobody else', async () => {
  const signIn = (sub: string | null) => act(async () => { setIdentityToken(null); personLeft(); if (sub) setIdentityToken(`${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`); });
  await signIn('mira');
  await open();
  books.hold('load');
  await start();
  name('Secret plan');
  await signIn('noor');
  await books.go('load');
  await settle();
  expect(standIn()).toBeNull();
  expect(document.body.innerHTML).not.toContain('Secret plan');
  expect(books.pages.get('p1')!.name).toBeNull();
  await signIn('mira');
  await ready();
  await waitFor(() => expect(books.pages.get('p1')!.name).toBe('Secret plan'));
  await signIn(null);
});
