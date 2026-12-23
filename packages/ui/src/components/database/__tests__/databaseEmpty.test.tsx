import React from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import type {DatabaseProperty, DatabaseRow, DatabaseView} from '@book.dev/sdk';
import {I18nProvider} from '@/providers';
import {ToastHost} from '@/components/ui/toast';
import {DatabaseEmpty, DatabaseRecovery} from '../databaseEmpty';
import type {UseDatabase} from '../useDatabase';

const properties: DatabaseProperty[] = [{id: 'status', name: 'Status', type: 'text'}];
const row = (id: string) => ({id, name: id, properties: {status: 'open'}}) as unknown as DatabaseRow;
const view = (value?: string, nested = false) => {
  const leaf = {id: 'f', propertyId: 'status', operator: 'equals', value};
  return {
    id: 'view', name: 'View', type: 'table', sorts: [], filters: [],
    filterRoot: value && {id: 'root', conjunction: 'and', filters: nested ? [{id: 'g', conjunction: 'or', filters: [leaf]}] : [leaf]},
  } as unknown as DatabaseView;
};

const search = React.createRef<HTMLInputElement>();
function setup({rows = [row('a'), row('b')], search: query = '', filter, nested, canEdit = true, onAdd}: {
  rows?: DatabaseRow[]; search?: string; filter?: string; nested?: boolean; canEdit?: boolean; onAdd?: () => void;
} = {}) {
  const saved = view(filter, nested);
  const make = (id = 'db', current: DatabaseView = saved) => ({database: {id, schema: {views: [current]}}, rows, visibleRows: [], search: query, rollupRows: rows, rollupProperties: properties, setSearch: vi.fn(), updateView: vi.fn()});
  const ui = (db: ReturnType<typeof make>, empty: boolean) => (
    <I18nProvider>
      <input ref={search} aria-label="Search rows" />
      <DatabaseRecovery db={db as unknown as UseDatabase} canEdit={canEdit} searchRef={search}>
        {empty && <DatabaseEmpty db={db as unknown as UseDatabase} view={saved} onAdd={onAdd} />}
      </DatabaseRecovery>
      <ToastHost />
    </I18nProvider>
  );
  const db = make();
  const {rerender, unmount} = render(ui(db, true));
  /** What the app does next: a new database value, and the notice gone. */
  const next = (id?: string, value?: string) => {
    const latest = make(id, view(value));
    rerender(ui(latest, false));
    return latest;
  };
  return {...db, saved, next, unmount};
}
const undo = () => screen.queryByRole('button', {name: 'Undo'});
const cleared = ['view', {filterRoot: undefined, filters: []}];

describe('DatabaseEmpty', () => {
  afterEach(async () => {
    cleanup(); // unmounting also drops any Undo toast
    vi.unstubAllGlobals();
    // The queue outlives the render, so let that toast finish fading out.
    const {container} = render(<ToastHost />);
    await waitFor(() => expect(container.querySelector('[data-toast-host]')!.childElementCount).toBe(0));
    cleanup();
  });

  it('clears filters, nested groups included', () => {
    const db = setup({filter: 'closed', nested: true});
    expect(screen.getByText('Rows hidden by filters: 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name: 'Clear filters'}));
    expect(db.updateView).toHaveBeenCalledWith(...cleared);
    expect(db.setSearch).not.toHaveBeenCalled();
  });

  it('blames search alone when the filters hide nothing', () => {
    const db = setup({filter: 'open', search: 'zzz'});
    expect(screen.getByText('Rows hidden by search: 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name: 'Clear search'}));
    expect(db.setSearch).toHaveBeenCalledWith('');
    expect(db.updateView).not.toHaveBeenCalled();
  });

  it('blames search alone when the filters still let rows through', () => {
    const closed = {...row('b'), properties: {status: 'closed'}} as DatabaseRow;
    const db = setup({rows: [row('a'), closed, {...closed, id: 'c'}], filter: 'open', search: 'zzz'});
    expect(screen.getByText('Rows hidden by search: 1')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', {name: 'Clear search'}));
    expect(db.setSearch).toHaveBeenCalledWith('');
    expect(db.updateView).not.toHaveBeenCalled();
    expect(undo()).toBeNull();
    expect(document.activeElement).toBe(search.current);
  });

  it('undoes a filter clear through the latest database', () => {
    const db = setup({filter: 'closed'});
    fireEvent.click(screen.getByRole('button', {name: 'Clear filters'}));
    expect(document.activeElement).toBe(search.current);
    const latest = db.next();
    search.current!.blur();
    expect(screen.getByText('Filters cleared')).toBeTruthy();
    fireEvent.click(undo()!);
    expect(latest.updateView).toHaveBeenCalledWith('view', {filterRoot: db.saved.filterRoot, filters: db.saved.filters});
    expect(db.updateView).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(search.current);
  });

  it('drops Undo when you leave the database', async () => {
    let db = setup({filter: 'closed'});
    fireEvent.click(screen.getByRole('button', {name: 'Clear filters'}));
    db.next();
    expect(undo()).toBeTruthy();
    db.next('other');
    await waitFor(() => expect(undo()).toBeNull());
    cleanup();

    db = setup({filter: 'closed'});
    fireEvent.click(screen.getByRole('button', {name: 'Clear filters'}));
    db.unmount();
    render(<I18nProvider><ToastHost /></I18nProvider>);
    await waitFor(() => expect(undo()).toBeNull());
  });

  it('drops Undo once the view has new filters', async () => {
    const db = setup({filter: 'closed'});
    fireEvent.click(screen.getByRole('button', {name: 'Clear filters'}));
    db.next();
    db.next(); // an unrelated update
    expect(undo()).toBeTruthy();
    db.next('db', 'open');
    await waitFor(() => expect(undo()).toBeNull());
  });

  it('leaves the keyboard closed on touch', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({matches: query === '(pointer: coarse)', addEventListener: vi.fn(), removeEventListener: vi.fn()}));
    setup({search: 'zzz'});
    fireEvent.click(screen.getByRole('button', {name: 'Clear search'}));
    expect(document.activeElement).not.toBe(search.current);
  });

  it('clears both when both hide rows', () => {
    const db = setup({filter: 'closed', search: 'zzz'});
    expect(screen.getByText('Rows hidden by search and filters: 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name: 'Clear search and filters'}));
    expect(db.setSearch).toHaveBeenCalledWith('');
    expect(db.updateView).toHaveBeenCalledWith(...cleared);
  });

  it('never offers a reader a change to the saved view', () => {
    setup({filter: 'closed', canEdit: false});
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    const db = setup({filter: 'closed', search: 'zzz', canEdit: false});
    fireEvent.click(screen.getByRole('button', {name: 'Clear search'}));
    expect(db.updateView).not.toHaveBeenCalled();
  });

  it('says an empty database is empty, whatever the search box holds', () => {
    const onAdd = vi.fn();
    setup({rows: [], search: 'zzz', onAdd});
    expect(screen.getByText('No rows yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {name: 'New row'}));
    expect(onAdd).toHaveBeenCalledOnce();
  });
});
