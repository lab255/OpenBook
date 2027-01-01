import React from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {HttpDataClient, setIdentityToken, type DatabaseProperty, type DatabaseRow, type DatabaseView} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {ConfirmProvider, I18nProvider} from '@/providers';
import {ReadOnlyHere} from '@/lib/readOnlyHere';
import {useFolds} from '@/lib/printing';
import {saveBeforeLeaving} from '@/lib/saveBeforeLeaving';
import {sendUnsavedEdits} from '@/lib/pageSaveStatus';
import {personLeft} from '@/lib/person';
import {ViewBody} from '../DatabaseView';
import {useDatabase} from '../useDatabase';

const navigation = vi.hoisted(() => ({
  setPageHint: () => {}, renamePage: () => {}, openInSplit: () => {}, openInNew: () => {}, setActiveViewParam: () => {},
  pages: [], primaryPageId: 'p', activeViewParam: null,
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/providers', async () => ({
  ...(await vi.importActual<typeof import('@/providers')>('@/providers')),
  useNavigation: () => navigation,
}));
vi.mock('@/lib/useCopyPageLink', () => ({useCopyPageLink: () => () => {}}));
vi.mock('@/components/ui/toast', () => ({showToast: toast, dismissToast: () => {}, isToastOpen: () => false}));

const status = {
  id: 'status', name: 'Status', type: 'status',
  options: [{id: 'todo', label: 'Todo', color: 'gray'}, {id: 'done', label: 'Done', color: 'green'}],
} as unknown as DatabaseProperty;
const table = {id: 'v', name: 'Table', type: 'table', filters: [], sorts: []} as unknown as DatabaseView;
const row = (id: string, name: string | null, properties: Record<string, unknown> = {}): DatabaseRow =>
  ({id, name, properties, exports: {}, parentId: null, createdAt: '', updatedAt: ''}) as unknown as DatabaseRow;

/** A library that answers over HTTP, kept in memory. */
class Library {
  rows: DatabaseRow[] = [];
  /** What was asked for with POST, whether or not it was answered. */
  posted: {name: string | null; properties?: unknown; key: string | null}[] = [];
  deleted: string[] = [];
  renamed: (string | null)[] = [];
  /** Names it doesn't take now. `lost`: it does, but the answer never arrives. */
  refuses = new Set<string>();
  lost = new Set<string>();
  hold: Promise<void> | undefined;
  /** Reading a row, or giving it a name, takes this long. */
  holdRead: Promise<void> | undefined;
  holdRename: Promise<void> | undefined;
  /** It has this name at once, and only the answer takes so long. */
  slowAnswer = new Map<string, Promise<void>>();
  /** What was asked for with PATCH, whether or not it was answered. */
  asked: (string | null)[] = [];
  private made = new Map<string, DatabaseRow>();

  readonly client = new HttpDataClient('http://library.test', undefined, {
    fetchImpl: ((input: string, init: RequestInit = {}) => this.answer(input, init)) as never,
    createLiveSource: () => ({addEventListener: () => {}, close: () => {}}),
  });

  /** Somebody else changes the rows. */
  change: (rows: DatabaseRow[]) => void = () => {};

  constructor(rows: DatabaseRow[], private readonly view: DatabaseView) {
    this.rows = rows;
    this.client.subscribeRows = (_id, show) => {
      this.change = (next) => { this.rows = next; show(next); };
      return () => {};
    };
  }

  private async answer(input: string, init: RequestInit): Promise<Response> {
    const method = init.method ?? 'GET';
    const id = input.split('/').pop()!;
    if (method === 'POST' && input.endsWith('/rows')) {
      const body = JSON.parse(String(init.body)) as {name: string | null; properties?: Record<string, unknown>};
      const key = new Headers(init.headers).get('Idempotency-Key');
      this.posted.push({name: body.name, properties: body.properties, key});
      if (body.name !== null) await this.hold;
      if (this.refuses.has(body.name ?? '')) throw new TypeError('Failed to fetch');
      const made = (key && this.made.get(key)) || row(`row-${this.posted.length}`, body.name, body.properties);
      if (!this.rows.some((r) => r.id === made.id)) this.rows = [...this.rows, made];
      if (key) this.made.set(key, made);
      if (this.lost.delete(body.name ?? '')) throw new TypeError('Failed to fetch');
      return Response.json(made);
    }
    if (method === 'PATCH') {
      const patch = JSON.parse(String(init.body)) as Partial<DatabaseRow>;
      this.asked.push(patch.name ?? null);
      await this.holdRename;
      if (this.refuses.has(patch.name ?? '')) throw new TypeError('Failed to fetch');
      if (!this.rows.some((r) => r.id === id)) return Response.json({error: 'row not found'}, {status: 404});
      this.renamed.push(patch.name ?? null);
      this.rows = this.rows.map((r) => (r.id === id ? {...r, ...patch} : r));
      await this.slowAnswer.get(patch.name ?? '');
      return Response.json(this.rows.find((r) => r.id === id));
    }
    if (method === 'DELETE') {
      this.deleted.push(id);
      this.rows = this.rows.filter((r) => r.id !== id);
      return new Response(null, {status: 204});
    }
    if (input.endsWith('/rows')) return Response.json(this.rows);
    if (input.includes('/pages/')) {
      await this.holdRead;
      const page = this.rows.find((r) => r.id === id);
      return page ? Response.json(page) : Response.json({error: 'page not found'}, {status: 404});
    }
    return Response.json({id: 'db', pageId: 'p', name: 'Tasks', schema: {properties: [status], views: [this.view]}, rev: 1, createdAt: '', updatedAt: ''});
  }

  names = () => this.rows.map((r) => r.name);
}

const Table: React.FC = () => {
  const db = useDatabase('p', 'db');
  const folds = useFolds();
  if (!db.database || !db.activeView) return null;
  return <ViewBody db={db} view={db.activeView} columns={[status]} schema={[status]} folds={folds} />;
};
const page = (library: Library, shown = true, readOnly = false) => (
  <DataProvider client={library.client}><I18nProvider><ConfirmProvider>
    <button>Elsewhere</button>
    {shown && <ReadOnlyHere.Provider value={readOnly}><Table /></ReadOnlyHere.Provider>}
  </ConfirmProvider></I18nProvider></DataProvider>
);

async function setup({rows = [], view = table}: {rows?: DatabaseRow[]; view?: DatabaseView} = {}) {
  const library = new Library(rows, view);
  const {rerender} = render(page(library));
  await screen.findAllByRole('button', {name: /^New/});
  if (rows.length) await waitFor(() => expect(title(rows[0].id)).toBeTruthy());
  return {library, show: (shown: boolean, readOnly?: boolean) => rerender(page(library, shown, readOnly))};
}

const title = (id: string) => document.querySelector<HTMLInputElement>(`[data-row-title="${id}"]`)!;
const focused = () => document.activeElement as HTMLInputElement;
const type = (value: string) => act(() => { focused().value = value; });
const press = (key: string, more = {}) => fireEvent.keyDown(focused(), {key, ...more});
const enter = (value: string) => { type(value); press('Enter'); };
const newRow = (name = 'New row') => screen.getAllByRole('button', {name})[0];
const isDraft = () => !focused().dataset.rowTitle && focused().tagName === 'INPUT';
/** What the table says wasn't saved. */
const unsaved = () => [...document.querySelectorAll('[data-unsaved-name] [title]:not(button)')].map((e) => e.textContent);
/** The button is there twice, for a wide and for a narrow table. The stylesheet shows one. */
const tryAgain = (which = 0) => fireEvent.click(screen.getAllByRole('button', {name: /^(Not saved\. )?Try again$/})[which]);
/** Click "New row" and wait for the cursor in its name. */
async function start(name?: string) {
  fireEvent.click(newRow(name));
  await waitFor(() => expect(focused().dataset.rowTitle).toBeTruthy());
}

let libraries: Library[] = [];
beforeEach(() => { toast.mockClear(); libraries = []; });
afterEach(() => { cleanup(); libraries.forEach((library) => library.refuses.clear()); });

describe('adding rows from the keyboard', () => {
  it('starts the next row on Enter, and the one after that', async () => {
    const {library} = await setup();
    await start();
    enter('First');
    expect(isDraft()).toBe(true);
    enter('Second');
    enter('Third');
    expect(isDraft()).toBe(true);
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second', 'Third']));
    await waitFor(() => expect(document.querySelectorAll('[data-row-title]')).toHaveLength(3));
  });

  it('keeps what is typed while the library is slow, and the order', async () => {
    let answer = () => {};
    const {library} = await setup();
    library.hold = new Promise((done) => { answer = done; });
    await start();
    enter('First');
    enter('Second');
    enter('Third');
    type('Fou');
    await waitFor(() => expect(library.names()).toEqual(['First']));
    await act(async () => answer());
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second', 'Third']));
    expect(focused().value).toBe('Fou');
  });

  it.each(['Enter', 'Escape'])('ends on %s in an empty row and leaves none behind', async (key) => {
    const {library} = await setup({rows: [row('a', 'Old')]});
    await start();
    press(key);
    expect(document.activeElement).toBe(newRow());
    await waitFor(() => expect(library.names()).toEqual(['Old']));
    expect(library.deleted).toHaveLength(1);

    await start();
    enter('New');
    press(key);
    expect(document.activeElement).toBe(newRow());
    await waitFor(() => expect(library.names()).toEqual(['Old', 'New']));
    expect(library.posted).toHaveLength(2);
    expect(library.deleted).toHaveLength(1);
  });

  it('keeps a nameless row that somebody else has filled meanwhile', async () => {
    const {library} = await setup({view: {...table, groupByPropertyId: 'status'} as DatabaseView, rows: [row('a', 'Old', {status: 'todo'})]});
    const mine = (properties: Record<string, unknown>) => library.rows.map((r) => (r.id === 'a' ? r : {...r, properties: {...r.properties, ...properties}}));
    await start('New');
    act(() => library.change(mine({notes: 'Call Ana'})));
    press('Escape');
    await act(async () => {});
    expect(document.activeElement).toBe(newRow('New'));
    expect(library.deleted).toEqual([]);

    // The group it was made in doesn't count.
    library.change([library.rows[0]]);
    await start('New');
    press('Escape');
    await waitFor(() => expect(library.deleted).toHaveLength(1));
  });

  it('adds a named row when it is left', async () => {
    const {library} = await setup();
    await start();
    enter('First');
    type('Second');
    press('Escape');
    expect(document.activeElement).toBe(newRow());
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second']));
  });

  it('goes from a name to the row’s next cell on Tab', async () => {
    const {library} = await setup();
    await start();
    enter('First');
    type('Second');
    press('Tab');
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second']));
    await waitFor(() => expect(focused().closest('[data-row-anchor]')?.getAttribute('data-row-anchor')).toBe('row-2'));
    expect(focused().dataset.rowTitle).toBeUndefined();
  });

  it('leaves Enter and Escape to an input method while it composes', async () => {
    const {library} = await setup();
    await start();
    press('Enter', {isComposing: true});
    press('Escape', {keyCode: 229});
    expect(focused().dataset.rowTitle).toBe('row-1');
    enter('会議');
    type('資料');
    press('Enter', {isComposing: true});
    await waitFor(() => expect(library.names()).toEqual(['会議']));
    expect(library.deleted).toEqual([]);
  });

  it('stays in the group where it started', async () => {
    const {library} = await setup({rows: [row('a', 'Old', {status: 'todo'})], view: {...table, groupByPropertyId: 'status'} as DatabaseView});
    await start('New');
    enter('First');
    enter('Second');
    await waitFor(() => expect(library.names()).toEqual(['Old', 'First', 'Second']));
    expect(library.posted.map((p) => p.properties)).toEqual([{status: 'todo'}, {status: 'todo'}]);
  });

  it('keeps the cursor in the name of an older row, and never removes that row', async () => {
    const {library} = await setup({rows: [row('a', 'Old'), row('b', null)]});
    title('a').focus();
    enter('Older');
    await waitFor(() => expect(library.names()[0]).toBe('Older'));
    await waitFor(() => expect(document.activeElement).toBe(title('a')));
    title('b').focus();
    press('Enter');
    press('Escape');
    expect(library.deleted).toEqual([]);
    expect(library.names()).toEqual(['Older', null]);
  });
});

describe('a typed name that isn’t saved', () => {
  async function failing(...names: string[]) {
    const all = await setup();
    libraries.push(all.library);
    names.forEach((name) => all.library.refuses.add(name));
    await start();
    enter('First');
    return all;
  }

  it.each([
    ['Escape', () => press('Escape')],
    ['Tab', () => press('Tab')],
    ['a click elsewhere', () => act(() => screen.getByRole('button', {name: 'Elsewhere'}).focus())],
  ])('is shown after %s, and can be tried again', async (_how, leave) => {
    const {library} = await failing('Second');
    type('Second');
    leave();
    await waitFor(() => expect(unsaved()).toEqual(['Second']));
    expect(screen.getByRole('alert').textContent).toContain('Not saved');
    expect(toast).not.toHaveBeenCalled();

    library.refuses.clear();
    tryAgain();
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second']));
    await waitFor(() => expect(unsaved()).toEqual([]));
  });

  it('is shown while the next one is being typed, which stays as it is', async () => {
    const {library} = await failing('Second');
    enter('Second');
    type('Third');
    await waitFor(() => expect(unsaved()).toEqual(['Second']));
    expect(isDraft()).toBe(true);
    expect(focused().value).toBe('Third');
    press('Enter');
    await waitFor(() => expect(library.names()).toEqual(['First', 'Third']));
    fireEvent.click(screen.getAllByRole('button', {name: 'Discard “Second”'})[0]);
    expect(unsaved()).toEqual([]);
    expect(await saveBeforeLeaving()).toBe('saved');
  });

  it('becomes one row, even if only the answer was lost', async () => {
    const {library} = await failing();
    library.lost.add('Second');
    enter('Second');
    await waitFor(() => expect(unsaved()).toEqual(['Second']));
    tryAgain();
    await waitFor(() => expect(unsaved()).toEqual([]));
    expect(library.names()).toEqual(['First', 'Second']);
    const keys = library.posted.filter((p) => p.name === 'Second').map((p) => p.key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('is said in a message where no table shows it, and is there when one does', async () => {
    const {library, show} = await failing('Second');
    enter('Second');
    show(false);
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast.mock.calls[0][0].message).toBe('“Second” wasn’t saved');
    show(true);
    await waitFor(() => expect(unsaved()).toEqual(['Second']));
    library.refuses.clear();
    await act(async () => toast.mock.calls[0][0].onAction());
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second']));
    expect(unsaved()).toEqual([]);
  });

  it('is said again when trying again from the message fails too', async () => {
    const {library, show} = await failing('Second');
    enter('Second');
    show(false);
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    await act(async () => toast.mock.calls[0][0].onAction());
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
    expect(toast.mock.calls[1][0].message).toBe('“Second” wasn’t saved');
    // Nobody asked this time, and it has been said.
    await act(async () => { await saveBeforeLeaving(); });
    expect(toast).toHaveBeenCalledTimes(2);
    library.refuses.clear();
    await act(async () => toast.mock.calls[1][0].onAction());
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second']));
  });

  it('keeps to the columns, with both ways to try again', async () => {
    const {library} = await failing('Second');
    enter('Second');
    await waitFor(() => expect(unsaved()).toEqual(['Second']));
    const [name, rest, ...more] = document.querySelector<HTMLTableRowElement>('[data-unsaved-name]')!.cells;
    expect(more).toEqual([]);
    expect(1 + rest.colSpan).toBe(document.querySelector('thead tr:last-child')!.children.length);
    const before = (cell: Element) => cell.querySelectorAll('.w-3\\.5.shrink-0').length;
    expect(before(name)).toBe(before(focused().closest('td')!));
    expect(name.textContent).toBe('📄Second');
    expect(rest.textContent).toContain('Not saved');
    library.refuses.clear();
    tryAgain(1);
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second']));
  });

  it('stays to be seen once the table can only be read', async () => {
    const {show} = await failing('Second');
    enter('Second');
    show(true, true);
    await waitFor(() => expect(unsaved()).toEqual(['Second']));
  });

  it.each([
    ['the table goes away', (show: (shown: boolean, readOnly?: boolean) => void) => show(false)],
    ['the table can only be read', (show: (shown: boolean, readOnly?: boolean) => void) => show(true, true)],
  ])('doesn’t happen because %s with the cursor in it', async (_what, leave) => {
    const {library, show} = await failing();
    type('Second');
    leave(show);
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second']));
  });

  describe('when the window closes', () => {
    const slowly = (library: Library) => {
      Object.defineProperty(library, 'hold', {get: () => new Promise((done) => { setTimeout(done, 100); })});
    };

    it('is waited for, with all the others and the one in the field', async () => {
      const {library} = await failing();
      slowly(library);
      enter('Second');
      enter('Third');
      type('Fourth');
      let answer: string | undefined;
      await act(async () => { answer = await saveBeforeLeaving(); });
      expect(answer).toBe('saved');
      expect(library.names()).toEqual(['First', 'Second', 'Third', 'Fourth']);
    });

    it('keeps the window from going quietly', async () => {
      const {library} = await failing('Second');
      enter('Second');
      await waitFor(() => expect(unsaved()).toEqual(['Second']));
      let answer: string | undefined;
      await act(async () => { answer = await saveBeforeLeaving(); });
      expect(answer).toBe('failed');
      expect(unsaved()).toEqual(['Second']);
      const leave = new Event('beforeunload', {cancelable: true});
      window.dispatchEvent(leave);
      expect(leave.defaultPrevented).toBe(true);

      library.refuses.clear();
      await act(async () => { answer = await saveBeforeLeaving(); });
      expect(answer).toBe('saved');
      const again = new Event('beforeunload', {cancelable: true});
      window.dispatchEvent(again);
      expect(again.defaultPrevented).toBe(false);
    });

    it('is sent at once when a browser tab closes, without waiting for the ones before', async () => {
      const {library} = await failing();
      await waitFor(() => expect(library.names()).toEqual(['First']));
      let arrive = () => {};
      library.hold = new Promise((done) => { arrive = done; });
      enter('Second');
      enter('Third');
      type('Fourth');
      act(() => { focused().blur(); sendUnsavedEdits(); });
      await waitFor(() => expect(library.posted.map((p) => p.name)).toEqual([null, 'Second', 'Third', 'Fourth']));
      await act(async () => arrive());
    });
  });
});

it('shows a row without a name where it was added when it isn’t saved, and adds it when asked', async () => {
  const {library} = await setup({view: {...table, groupByPropertyId: 'status'} as unknown as DatabaseView, rows: [row('a', 'Old', {status: 'done'})]});
  library.refuses.add('');
  await act(async () => { fireEvent.click(title('a').closest('tbody')!.querySelector('[data-new-row]')!); });
  const waiting = await waitFor(() => document.querySelector<HTMLElement>('[data-unsaved-name]')!);
  expect(waiting.textContent).toContain('Untitled');
  library.refuses.clear();
  await act(async () => { fireEvent.click(within(waiting).getAllByRole('button', {name: /Try again/})[0]); });
  await waitFor(() => expect(library.rows[library.rows.length - 1]).toMatchObject({name: null, properties: {status: 'done'}}));
  expect(document.querySelector('[data-unsaved-name]')).toBeNull();
});

describe('a new name for a row that isn’t saved', () => {
  const rename = async (id: string, name: string) => {
    act(() => title(id).focus());
    type(name);
    await act(async () => { title(id).blur(); });
  };
  /** Which rows' own names say so. */
  const marked = () => [...document.querySelectorAll('[data-row-title][aria-invalid]')].map((e) => (e as HTMLInputElement).value);
  async function failing(...names: string[]) {
    const all = await setup({rows: [row('one', 'Old'), row('two', 'Other')]});
    libraries.push(all.library);
    names.forEach((name) => all.library.refuses.add(name));
    return all;
  }

  it('stays where it was typed, and can be tried again', async () => {
    const {library} = await failing('New');
    await rename('one', 'New');
    await waitFor(() => expect(marked()).toEqual(['New']));
    expect(within(title('one').closest('td')!).getByRole('alert').textContent).toBe('Not saved');
    expect(toast).not.toHaveBeenCalled();
    library.refuses.clear();
    tryAgain();
    await waitFor(() => expect(library.names()).toEqual(['New', 'Other']));
    await waitFor(() => expect(marked()).toEqual([]));
    expect(title('one').value).toBe('New');
  });

  it('can be given up, for the name the library has', async () => {
    const {library} = await failing('New');
    await rename('one', 'New');
    await waitFor(() => expect(marked()).toEqual(['New']));
    fireEvent.click(screen.getByRole('button', {name: 'Keep “Old”'}));
    expect(marked()).toEqual([]);
    expect(title('one').value).toBe('Old');
    expect(focused()).toBe(title('one'));
    expect(await saveBeforeLeaving()).toBe('saved');
    expect(library.renamed).toEqual([]);
  });

  it('gives way to the next one', async () => {
    const {library} = await failing('New');
    await rename('one', 'New');
    await waitFor(() => expect(marked()).toEqual(['New']));
    await rename('one', 'Newer');
    await waitFor(() => expect(library.names()).toEqual(['Newer', 'Other']));
    expect(marked()).toEqual([]);
    expect(await saveBeforeLeaving()).toBe('saved');
    expect(library.renamed).toEqual(['Newer']);
  });

  it('is kept for the first new row too', async () => {
    const {library} = await failing('First');
    await start();
    type('First');
    act(() => screen.getByRole('button', {name: 'Elsewhere'}).focus());
    await waitFor(() => expect(marked()).toEqual(['First']));
    library.refuses.clear();
    tryAgain();
    await waitFor(() => expect(library.names()).toEqual(['Old', 'Other', 'First']));
  });

  it.each([
    ['goes away', (show: (shown: boolean, readOnly?: boolean) => void) => show(false)],
    ['can only be read', (show: (shown: boolean, readOnly?: boolean) => void) => { show(true, true); act(() => focused().blur()); }],
  ])('is saved when the table %s with the cursor in it', async (_what, leave) => {
    const {library, show} = await failing();
    act(() => title('one').focus());
    type('New');
    leave(show);
    await waitFor(() => expect(library.names()).toEqual(['New', 'Other']));
  });

  it('is said in a message where its row isn’t shown', async () => {
    const {library, show} = await failing('New');
    act(() => title('one').focus());
    type('New');
    show(false);
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast.mock.calls[0][0].message).toBe('“New” wasn’t saved');
    show(true);
    await waitFor(() => expect(marked()).toEqual(['New']));
    library.refuses.clear();
    await act(async () => toast.mock.calls[0][0].onAction());
    await waitFor(() => expect(library.names()).toEqual(['New', 'Other']));
    await waitFor(() => expect(title('one').value).toBe('New'));
  });

  it('is only said, not kept, when the row is gone', async () => {
    const {library} = await failing();
    library.rows = library.rows.filter((r) => r.id !== 'one');
    await rename('one', 'New');
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast.mock.calls[0][0]).toEqual({message: '“New” wasn’t saved'});
    expect(marked()).toEqual([]);
    expect(await saveBeforeLeaving()).toBe('saved');
  });

  it('is part of what closing the window saves', async () => {
    const {library} = await failing('New');
    act(() => title('one').focus());
    type('New');
    let answer: string | undefined;
    await act(async () => { answer = await saveBeforeLeaving(); });
    expect(answer).toBe('failed');
    const leave = new Event('beforeunload', {cancelable: true});
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    library.refuses.clear();
    await act(async () => { answer = await saveBeforeLeaving(); });
    expect(answer).toBe('saved');
    expect(library.names()).toEqual(['New', 'Other']);
  });

  it('replaces what somebody else called the row since only if a person says so', async () => {
    const {library} = await failing('New');
    await rename('one', 'New');
    await waitFor(() => expect(marked()).toEqual(['New']));
    library.refuses.clear();
    await act(async () => library.change([row('one', 'Theirs'), row('two', 'Other')]));
    expect(title('one').value).toBe('New');
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(await saveBeforeLeaving()).toBe('failed');
    expect(library.names()).toEqual(['Theirs', 'Other']);
    expect(marked()).toEqual(['New']);
    tryAgain();
    await waitFor(() => expect(library.names()).toEqual(['New', 'Other']));
  });

  it('isn’t lost to a name from somebody else while it is typed', async () => {
    const {library} = await failing();
    act(() => title('one').focus());
    await act(async () => library.change([row('one', 'Theirs'), row('two', 'Other')]));
    expect(focused().value).toBe('Theirs');
    type('New');
    await act(async () => library.change([row('one', 'Theirs again'), row('two', 'Other')]));
    expect(focused().value).toBe('New');
    await act(async () => { focused().blur(); });
    await waitFor(() => expect(library.names()).toEqual(['New', 'Other']));
  });
});

/** Something that takes until it is let go. */
const held = () => {
  let go = () => {};
  const until = new Promise<void>((done) => { go = done; });
  return {until, letGo: () => act(async () => go())};
};
const token = (sub: string) => `${btoa('{"alg":"none"}')}.${btoa(JSON.stringify({iss: 'https://a', sub, exp: 4102444800}))}.x`;
const signIn = (sub: string | null) => act(async () => { setIdentityToken(null); personLeft(); if (sub) setIdentityToken(token(sub)); });

describe('a new name while an earlier one is still on its way', () => {
  afterEach(() => signIn(null));
  const rename = async (name: string) => {
    act(() => title('one').focus());
    type(name);
    await act(async () => { title('one').blur(); });
  };
  const online = () => act(async () => { window.dispatchEvent(new Event('online')); });
  const mark = () => title('one').getAttribute('aria-invalid');
  /** "First" couldn't be saved, and the library is back. */
  async function failed() {
    const {library} = await setup({rows: [row('one', 'Old')]});
    libraries.push(library);
    library.refuses.add('First');
    await rename('First');
    await waitFor(() => expect(mark()).toBe('true'));
    library.refuses.clear();
    library.asked = [];
    return library;
  }

  it('is saved when the window closes while the row is being looked up', async () => {
    const library = await failed();
    const read = held();
    library.holdRead = read.until;
    await online();
    await rename('Second');
    let answer: string | undefined;
    const closing = act(async () => { answer = await saveBeforeLeaving(); });
    await read.letGo();
    await closing;
    expect(answer).toBe('saved');
    expect(library.names()).toEqual(['Second']);
    expect(library.asked).toEqual(['Second']);
  });

  it('is asked about, and sent at once, when a browser tab closes while the earlier one hangs', async () => {
    const library = await failed();
    const save = held();
    library.holdRename = save.until;
    tryAgain();
    await waitFor(() => expect(library.asked).toEqual(['First']));
    await rename('Second');
    expect(library.asked).toEqual(['First']);
    const leave = new Event('beforeunload', {cancelable: true});
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    act(() => sendUnsavedEdits());
    expect(library.asked).toEqual(['First', 'Second']);
    await save.letGo();
    await waitFor(() => expect(library.names()).toEqual(['Second']));
  });

  it('waits however many names were typed before it, and is the one that stays', async () => {
    const library = await failed();
    const save = held();
    library.holdRename = save.until;
    tryAgain();
    await waitFor(() => expect(library.asked).toEqual(['First']));
    await rename('Second');
    await rename('Third');
    expect(library.asked).toEqual(['First']);
    const leave = new Event('beforeunload', {cancelable: true});
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    await save.letGo();
    await waitFor(() => expect(library.asked).toEqual(['First', 'Third']));
    expect(await saveBeforeLeaving()).toBe('saved');
    expect(library.names()).toEqual(['Third']);
    expect(title('one').value).toBe('Third');
  });

  it('is sent again when it went ahead of an earlier one and the window stayed after all', async () => {
    const library = await failed();
    const save = held();
    const answer = held();
    library.holdRename = save.until;
    tryAgain();
    await waitFor(() => expect(library.asked).toEqual(['First']));
    await rename('Second');
    library.holdRename = undefined;
    library.slowAnswer.set('Second', answer.until);
    act(() => sendUnsavedEdits());
    await waitFor(() => expect(library.names()).toEqual(['Second']));
    await save.letGo();
    await waitFor(() => expect(library.names()).toEqual(['First']));
    await answer.letGo();
    await waitFor(() => expect(library.names()).toEqual(['Second']));
    expect(await saveBeforeLeaving()).toBe('saved');
    expect(title('one').value).toBe('Second');
  });

  it('stays on screen when only the answer to the earlier one is slow', async () => {
    const {library} = await setup({rows: [row('one', 'Old')]});
    libraries.push(library);
    const answer = held();
    library.slowAnswer.set('First', answer.until);
    await rename('First');
    await rename('Second');
    await answer.letGo();
    await waitFor(() => expect(library.names()).toEqual(['Second']));
    expect(await saveBeforeLeaving()).toBe('saved');
    expect(title('one').value).toBe('Second');
  });

  it('waits for one that was discarded while it was being tried', async () => {
    const library = await failed();
    const save = held();
    library.holdRename = save.until;
    tryAgain();
    await waitFor(() => expect(library.asked).toEqual(['First']));
    fireEvent.click(screen.getByRole('button', {name: 'Keep “Old”'}));
    await rename('Second');
    expect(library.asked).toEqual(['First']);
    await save.letGo();
    await waitFor(() => expect(library.names()).toEqual(['Second']));
    expect(title('one').value).toBe('Second');
  });

  it('waits for one that somebody else typed, and isn’t replaced by it on screen', async () => {
    await signIn('ana');
    const library = await failed();
    const save = held();
    library.holdRename = save.until;
    library.refuses.add('Second');
    tryAgain();
    await waitFor(() => expect(library.asked).toEqual(['First']));
    await signIn('ben');
    await rename('Second');
    expect(library.asked).toEqual(['First']);
    await save.letGo();
    await waitFor(() => expect(mark()).toBe('true'));
    expect(library.names()).toEqual(['First']);
    expect(title('one').value).toBe('Second');
    expect(screen.getByRole('button', {name: 'Keep “First”'})).toBeTruthy();
    library.refuses.clear();
    await online();
    await waitFor(() => expect(library.names()).toEqual(['Second']));
    expect(await saveBeforeLeaving()).toBe('saved');
  });

  it('knows that the earlier one arrived, and doesn’t take it for somebody else’s', async () => {
    const library = await failed();
    const save = held();
    library.holdRename = save.until;
    library.refuses.add('Second');
    tryAgain();
    await waitFor(() => expect(library.asked).toEqual(['First']));
    await rename('Second');
    await save.letGo();
    await waitFor(() => expect(library.names()).toEqual(['First']));
    await waitFor(() => expect(mark()).toBe('true'));
    expect(title('one').value).toBe('Second');
    library.refuses.clear();
    await online();
    await waitFor(() => expect(library.names()).toEqual(['Second']));
  });

  it('isn’t saved any more once it was discarded', async () => {
    const library = await failed();
    const read = held();
    library.holdRead = read.until;
    await online();
    fireEvent.click(screen.getByRole('button', {name: 'Keep “Old”'}));
    await read.letGo();
    expect(await saveBeforeLeaving()).toBe('saved');
    expect(library.asked).toEqual([]);
    expect(library.names()).toEqual(['Old']);
  });

  it('stays with who typed it when somebody else signs in before it fails', async () => {
    await signIn('ana');
    const {library} = await setup({rows: [row('one', 'Old')]});
    libraries.push(library);
    const save = held();
    library.holdRename = save.until;
    library.refuses.add('First');
    await rename('First');
    await signIn('ben');
    await save.letGo();
    await waitFor(() => expect(title('one').value).toBe('Old'));
    expect(mark()).toBeNull();
    library.refuses.clear();
    library.asked = [];
    await online();
    expect(await saveBeforeLeaving()).toBe('failed');
    expect(library.asked).toEqual([]);
    await signIn('ana');
    await waitFor(() => expect(library.names()).toEqual(['First']));
  });

  it.each([
    ['the row is being looked up', async (library: Library, until: Promise<void>) => { library.holdRead = until; await online(); }, [] as string[]],
    ['it waits for an earlier one', async (library: Library, until: Promise<void>) => { library.holdRename = until; tryAgain(); await waitFor(() => expect(library.asked).toEqual(['First'])); await rename('Second'); }, ['First']],
  ])('isn’t sent for somebody who signs in while %s', async (_what, start, sent) => {
    await signIn('ana');
    const library = await failed();
    const wait = held();
    await start(library, wait.until);
    await signIn('ben');
    await wait.letGo();
    await online();
    expect(library.asked).toEqual(sent);
    expect(mark()).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Names typed with another account aren’t saved. Sign in with that account to save them.');
  });
});

describe('several names that aren’t saved', () => {
  async function failing() {
    const all = await setup({rows: [row('one', 'Old')]});
    libraries.push(all.library);
    ['New', 'Second', 'Third'].forEach((name) => all.library.refuses.add(name));
    act(() => title('one').focus());
    type('New');
    act(() => title('one').blur());
    await start();
    enter('First');
    enter('Second');
    enter('Third');
    press('Escape');
    await waitFor(() => expect(unsaved()).toEqual(['Second', 'Third']));
    return all;
  }
  const saved = ['New', 'First', 'Second', 'Third'];

  it('are all tried again with one button', async () => {
    const {library} = await failing();
    library.refuses.clear();
    // The rows only say so. One line at the table's foot has the button.
    expect(screen.getByRole('status').textContent).toBe('3 names not saved');
    expect(screen.getAllByRole('button', {name: /Try again/})).toHaveLength(1);
    tryAgain();
    await waitFor(() => expect(library.names()).toEqual(saved));
    await waitFor(() => expect(document.querySelectorAll('[data-row-title]')).toHaveLength(4));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('leave the row being typed alone when they are tried', async () => {
    await failing();
    await start();
    enter('Fourth');
    type('Fifth');
    // The browser moves the cursor away on press, unless the button says no.
    expect(fireEvent.mouseDown(screen.getByRole('button', {name: 'Try again'}))).toBe(false);
    expect(focused().value).toBe('Fifth');
  });

  it('stay in sight while they are tried', async () => {
    const {library} = await failing();
    let arrive = () => {};
    library.refuses.clear();
    library.hold = new Promise((done) => { arrive = done; });
    tryAgain();
    await waitFor(() => expect(library.names()[0]).toBe('New'));
    expect(unsaved()).toEqual(['Second', 'Third']);
    const button = screen.getByRole('button', {name: 'Try again'});
    expect(button.getAttribute('aria-disabled')).toBe('true');
    const posted = library.posted.length;
    fireEvent.click(button);
    expect(library.posted).toHaveLength(posted);
    await act(async () => arrive());
    await waitFor(() => expect(library.names()).toEqual(saved));
  });

  it.each([
    ['the connection returns', () => window.dispatchEvent(new Event('online'))],
    ['another name is saved', async () => { await start(); enter('Fourth'); enter('Fifth'); press('Escape'); }],
  ])('are tried again by themselves when %s', async (_what, happens) => {
    const {library} = await failing();
    library.refuses.clear();
    await happens();
    await waitFor(() => expect([...library.names()].sort()).toEqual(expect.arrayContaining([...saved].sort())));
    await waitFor(() => expect(unsaved()).toEqual([]));
  });

  it('don’t take the cursor from a new row when they are all saved at once', async () => {
    const {library} = await failing();
    library.refuses.clear();
    // The rows are read again for each of them. The first answer is out of date when it comes.
    let read = 0;
    const list = library.client.listRows.bind(library.client);
    library.client.listRows = async (id) => { await new Promise((done) => setTimeout(done, read++ ? 1200 : 100)); return list(id); };
    fireEvent.click(newRow());
    await waitFor(() => expect(library.rows).toHaveLength(5));
    const made = library.rows.find((one) => one.name === null)!.id;
    await waitFor(() => expect(document.activeElement).toBe(title(made)), {timeout: 4000});
  });

  it('are tried again after a while when nothing says that the library is back', async () => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true});
    try {
      const {library} = await failing();
      const posted = library.posted.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(library.posted).toHaveLength(posted + 2);
      expect(unsaved()).toEqual(['Second', 'Third']);
      library.refuses.clear();
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(library.names()[0]).toBe('Old');
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      await waitFor(() => expect(library.names()).toEqual(saved));
    } finally { vi.useRealTimers(); }
  });

  it('are said in one message where nothing shows them', async () => {
    const {library, show} = await failing();
    show(false);
    library.refuses.clear();
    ['New', 'Second'].forEach((name) => library.refuses.add(name));
    await act(async () => { await saveBeforeLeaving(); });
    expect(toast.mock.lastCall![0].message).toBe('2 names weren’t saved');
    library.refuses.clear();
    await act(async () => toast.mock.lastCall![0].onAction());
    await waitFor(() => expect([...library.names()].sort()).toEqual([...saved].sort()));
  });
});

describe('a name typed by somebody who isn’t here any more', () => {
  afterEach(() => signIn(null));

  it('says why the window stays, and never shows or saves the name for somebody else', async () => {
    await signIn('ana');
    const {library} = await setup();
    libraries.push(library);
    library.refuses.add('Second');
    await start();
    enter('First');
    enter('Second');
    press('Escape');
    await waitFor(() => expect(unsaved()).toEqual(['Second']));

    await signIn('ben');
    expect(unsaved()).toEqual([]);
    expect(screen.getByRole('status').textContent).toBe('Names typed with another account aren’t saved. Sign in with that account to save them.');
    library.refuses.clear();
    let answer: string | undefined;
    await act(async () => { answer = await saveBeforeLeaving(); });
    expect(answer).toBe('failed');
    expect(toast.mock.lastCall![0]).toEqual({message: 'Names typed with another account aren’t saved. Sign in with that account to save them.'});
    expect(library.names()).toEqual(['First']);

    // Back again, it is saved without being asked.
    await signIn('ana');
    await waitFor(() => expect(library.names()).toEqual(['First', 'Second']));
  });

  it('can be discarded, after a question', async () => {
    await signIn('ana');
    const {library} = await setup();
    libraries.push(library);
    library.refuses.add('Second');
    await start();
    enter('First');
    enter('Second');
    press('Escape');
    await waitFor(() => expect(unsaved()).toEqual(['Second']));
    await signIn('ben');
    fireEvent.click(screen.getByRole('button', {name: 'Discard'}));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Discard'}));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(await saveBeforeLeaving()).toBe('saved');
    await signIn('ana');
    expect(library.names()).toEqual(['First']);
  });
});
