import {afterEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import type {DatabaseProperty, DatabaseRow, DatabaseView} from '@book.dev/sdk';
import {I18nProvider} from '@/providers';
import {DatabaseCanEdit, DatabaseEmpty} from '../databaseEmpty';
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

function setup({rows = [row('a'), row('b')], search = '', filter, nested, canEdit = true, onAdd}: {
  rows?: DatabaseRow[]; search?: string; filter?: string; nested?: boolean; canEdit?: boolean; onAdd?: () => void;
} = {}) {
  const db = {rows, visibleRows: [], search, rollupRows: rows, rollupProperties: properties, setSearch: vi.fn(), updateView: vi.fn()};
  render(
    <I18nProvider>
      <DatabaseCanEdit.Provider value={canEdit}>
        <DatabaseEmpty db={db as unknown as UseDatabase} view={view(filter, nested)} onAdd={onAdd} />
      </DatabaseCanEdit.Provider>
    </I18nProvider>,
  );
  return db;
}
const cleared = ['view', {filterRoot: undefined, filters: []}];

describe('DatabaseEmpty', () => {
  afterEach(() => cleanup());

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
