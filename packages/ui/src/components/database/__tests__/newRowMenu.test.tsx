import {afterEach, expect, it, vi} from 'vitest';
import type {DatabaseView, StoredDatabase} from '@book.dev/sdk';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {Toolbar} from '../DatabaseView';
import type {UseDatabase} from '../useDatabase';

vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {
    useNavigation: () => ({pages: [], pageLabel: () => ''}),
    useTranslation: () => ({t}),
  };
});

afterEach(cleanup);

it('deletes a row template without adding a row from it', async () => {
  const view = {id: 'view', name: 'All', type: 'table', filters: [], sorts: []} as DatabaseView;
  const addRowFromTemplate = vi.fn(async () => undefined);
  const deleteTemplate = vi.fn(async () => undefined);
  const db = {
    database: {id: 'db', name: 'Recipes', schema: {views: [view], properties: []}} as unknown as StoredDatabase,
    activeView: view,
    templates: [{id: 'soup', name: 'Soup'}],
    search: '',
    rows: [],
    visibleRows: [],
    addRowFromTemplate,
    deleteTemplate,
  } as unknown as UseDatabase;
  render(<Toolbar db={db} view={view} renamingId={null} setRenamingId={vi.fn()} onAddView={vi.fn()} />);
  fireEvent.keyDown(screen.getByRole('button', {name: 'New from template'}), {key: 'Enter'});
  const button = await screen.findByRole('button', {name: /Soup/});
  fireEvent.pointerDown(button, {pointerType: 'mouse', button: 0});
  fireEvent.pointerUp(button, {pointerType: 'mouse', button: 0});
  fireEvent.click(button);
  expect(deleteTemplate).toHaveBeenCalledWith('soup');
  expect(addRowFromTemplate).not.toHaveBeenCalled();
});
