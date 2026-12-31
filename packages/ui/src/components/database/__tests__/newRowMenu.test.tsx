import {afterEach, expect, it, vi} from 'vitest';
import type {DatabaseView, StoredDatabase} from '@book.dev/sdk';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {ROW_BUTTON_ON_TOUCH} from '@/components/ui/menu-app-classes';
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

const openMenu = async () => {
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
  return {button: await screen.findByRole('button', {name: /Soup/}), addRowFromTemplate, deleteTemplate};
};

it('deletes a row template without adding a row from it', async () => {
  const {button, addRowFromTemplate, deleteTemplate} = await openMenu();
  fireEvent.pointerDown(button, {pointerType: 'mouse', button: 0});
  fireEvent.pointerUp(button, {pointerType: 'mouse', button: 0});
  fireEvent.click(button);
  expect(deleteTemplate).toHaveBeenCalledWith('soup');
  expect(addRowFromTemplate).not.toHaveBeenCalled();
});

it.each(['Delete', 'Backspace'])('deletes the template of the row with the key “%s”', async (key) => {
  const {button, addRowFromTemplate, deleteTemplate} = await openMenu();
  fireEvent.keyDown(button.closest('[role="menuitem"]')!, {key});
  expect(deleteTemplate.mock.calls).toEqual([['soup']]);
  expect(addRowFromTemplate).not.toHaveBeenCalled();
});

it('can be pressed only while it shows, and shows where nothing hovers', async () => {
  const {button} = await openMenu();
  expect(button.closest('[role="menuitem"]')!.classList.contains('group')).toBe(true);
  for (const state of ['', 'group-hover:', 'group-focus-within:']) {
    expect(button.classList.contains(`${state}pointer-events-${state ? 'auto' : 'none'}`)).toBe(true);
    expect(button.classList.contains(`${state}opacity-${state ? 100 : 0}`)).toBe(true);
  }
  expect(button.className).toContain(ROW_BUTTON_ON_TOUCH);
});
