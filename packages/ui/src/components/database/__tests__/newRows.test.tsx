import React, {useState} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import type {DatabaseProperty, DatabaseRow, DatabaseView} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {I18nProvider} from '@/providers';
import {ViewBody} from '../DatabaseView';
import type {UseDatabase} from '../useDatabase';

vi.mock('@/providers', async () => ({
  ...(await vi.importActual<typeof import('@/providers')>('@/providers')),
  useNavigation: () => ({setPageHint: () => {}, renamePage: () => {}, pages: []}),
}));
vi.mock('@/lib/useCopyPageLink', () => ({useCopyPageLink: () => () => {}}));

const status: DatabaseProperty = {
  id: 'status', name: 'Status', type: 'status',
  options: [{id: 'todo', label: 'Todo', color: 'gray'}, {id: 'done', label: 'Done', color: 'green'}],
} as unknown as DatabaseProperty;
const view = {id: 'v', name: 'Table', type: 'table', filters: [], sorts: []} as unknown as DatabaseView;
const row = (id: string, name: string | null, properties: Record<string, unknown> = {}): DatabaseRow => ({id, name, properties, exports: {}, parentId: null}) as unknown as DatabaseRow;

/** A table over rows kept in memory. `hold` makes the library wait before it answers. */
function setup({rows: first = [] as DatabaseRow[], view: shown = view, hold}: {rows?: DatabaseRow[]; view?: DatabaseView; hold?: Promise<void>} = {}) {
  const addRow = vi.fn();
  const deleteRow = vi.fn();
  let latest: DatabaseRow[] = first;
  const Table: React.FC = () => {
    const [rows, setRows] = useState(first);
    latest = rows;
    const db = {
      database: {id: 'db', schema: {properties: [status], views: [shown]}}, activeView: shown,
      rows, visibleRows: rows, rollupRows: rows, rollupProperties: [status], pendingRollups: new Set(), search: '',
      addRow: async (properties?: Record<string, unknown>, name?: string) => {
        addRow(properties, name);
        await (name === undefined ? undefined : hold);
        const id = `row-${addRow.mock.calls.length}`;
        setRows((now) => [...now, row(id, name ?? null, properties)]);
        return id;
      },
      renameRow: async (id: string, name: string) => setRows((now) => now.map((r) => (r.id === id ? {...r, name} : r))),
      deleteRow: async (id: string) => {
        deleteRow(id);
        setRows((now) => now.filter((r) => r.id !== id));
      },
    } as unknown as UseDatabase;
    return <ViewBody db={db} view={shown} columns={[status]} schema={[status]} folds={[new Set(), () => {}] as never} />;
  };
  render(<DataProvider client={{} as never}><I18nProvider><Table /></I18nProvider></DataProvider>);
  return {addRow, deleteRow, names: () => latest.map((r) => r.name)};
}

const focused = () => document.activeElement as HTMLInputElement;
const type = (value: string) => act(() => { focused().value = value; });
const press = (key: string, more = {}) => fireEvent.keyDown(focused(), {key, ...more});
const newRow = (name = 'New row') => screen.getAllByRole('button', {name})[0];
const isDraft = () => !focused().dataset.rowTitle && focused().tagName === 'INPUT';
/** Click "New row" and wait for the cursor in its name. */
async function start(name?: string) {
  fireEvent.click(newRow(name));
  await waitFor(() => expect(focused().dataset.rowTitle).toBeTruthy());
}

describe('adding rows from the keyboard', () => {
  afterEach(cleanup);

  it('starts the next row on Enter, and the one after that', async () => {
    const {names} = setup();
    await start();
    type('First');
    press('Enter');
    expect(isDraft()).toBe(true);
    type('Second');
    press('Enter');
    type('Third');
    press('Enter');
    expect(isDraft()).toBe(true);
    await waitFor(() => expect(names()).toEqual(['First', 'Second', 'Third']));
  });

  it('keeps what is typed while the library is slow, and the order', async () => {
    let answer = () => {};
    const {names} = setup({hold: new Promise((done) => { answer = done; })});
    await start();
    type('First');
    press('Enter');
    type('Second');
    press('Enter');
    type('Third');
    press('Enter');
    type('Fou');
    expect(names()).toEqual(['First']);
    await act(async () => answer());
    await waitFor(() => expect(names()).toEqual(['First', 'Second', 'Third']));
    expect(focused().value).toBe('Fou');
  });

  it.each(['Enter', 'Escape'])('ends on %s in an empty row and leaves none behind', async (key) => {
    const {addRow, deleteRow, names} = setup({rows: [row('a', 'Old')]});
    await start();
    press(key);
    expect(document.activeElement).toBe(newRow());
    await waitFor(() => expect(names()).toEqual(['Old']));
    expect(deleteRow).toHaveBeenCalledTimes(1);

    await start();
    type('New');
    press('Enter');
    press(key);
    expect(document.activeElement).toBe(newRow());
    await waitFor(() => expect(names()).toEqual(['Old', 'New']));
    expect(addRow).toHaveBeenCalledTimes(2);
    expect(deleteRow).toHaveBeenCalledTimes(1);
  });

  it('adds a named row when it is left', async () => {
    const {names} = setup();
    await start();
    type('First');
    press('Enter');
    type('Second');
    press('Escape');
    expect(document.activeElement).toBe(newRow());
    await waitFor(() => expect(names()).toEqual(['First', 'Second']));
  });

  it('goes from a name to the row’s next cell on Tab', async () => {
    const {names} = setup();
    await start();
    type('First');
    press('Enter');
    type('Second');
    press('Tab');
    await waitFor(() => expect(names()).toEqual(['First', 'Second']));
    await waitFor(() => expect(focused().closest('[data-row-anchor]')?.getAttribute('data-row-anchor')).toBe('row-2'));
    expect(focused().dataset.rowTitle).toBeUndefined();
  });

  it('leaves Enter and Escape to an input method while it composes', async () => {
    const {names, deleteRow} = setup();
    await start();
    press('Enter', {isComposing: true});
    press('Escape', {keyCode: 229});
    expect(focused().dataset.rowTitle).toBe('row-1');
    type('会議');
    press('Enter');
    type('資料');
    press('Enter', {isComposing: true});
    expect(names()).toEqual(['会議']);
    expect(deleteRow).not.toHaveBeenCalled();
  });

  it('stays in the group where it started', async () => {
    const {names, addRow} = setup({rows: [row('a', 'Old', {status: 'todo'})], view: {...view, groupByPropertyId: 'status'} as DatabaseView});
    await start('New');
    type('First');
    press('Enter');
    type('Second');
    press('Enter');
    await waitFor(() => expect(names()).toEqual(['Old', 'First', 'Second']));
    expect(addRow.mock.calls).toEqual([[{status: 'todo'}, undefined], [{status: 'todo'}, 'Second']]);
  });

  it('keeps the cursor in the name of an older row, and never removes that row', async () => {
    const {names, deleteRow} = setup({rows: [row('a', 'Old'), row('b', null)]});
    const name = (id: string) => document.querySelector<HTMLInputElement>(`[data-row-title="${id}"]`)!;
    name('a').focus();
    type('Older');
    press('Enter');
    await waitFor(() => expect(names()[0]).toBe('Older'));
    await waitFor(() => expect(document.activeElement).toBe(name('a')));
    name('b').focus();
    press('Enter');
    press('Escape');
    expect(deleteRow).not.toHaveBeenCalled();
    expect(names()).toEqual(['Older', null]);
  });
});
