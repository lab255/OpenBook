import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {PageMeta} from '@book.dev/sdk';
import FavoritesNav from '@/components/FavoritesNav';
import LibraryNavigationTree from '@/components/LibraryNavigationTree';

const nav = vi.hoisted(() => ({currentPageId: 'other', pages: [] as PageMeta[], selectPageInPane: undefined as undefined | ((id: string) => void)}));
vi.mock('@/providers', () => ({
  useNavigation: () => ({...nav, loading: false}),
  useHud: () => ({setHud: () => undefined}),
  useTranslation: () => ({t: (key: string) => key}),
}));
vi.mock('@/lib/libraryClosed', () => ({useLibraryClosed: () => ({refusal: null})}));
vi.mock('@/lib/networkView', () => ({useNetworkViewOnly: () => false}));
vi.mock('@/lib/rights', () => ({useLibraryRights: () => ({settled: true, change: true})}));
vi.mock('@/components/PageContextMenu', () => ({PageMenuItems: () => null}));
vi.mock('use-resize-observer', () => ({useResizeObserver: () => ({ref: () => {}, width: 320, height: 480})}));

const page = (id: string, parentId: string | null = null): PageMeta => ({
  id, name: id, icon: null, hostedDatabaseId: null, parentId, deletedAt: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
});
const sidebar = () => <><FavoritesNav /><LibraryNavigationTree /></>;
let rerender: (ui: React.ReactElement) => void;
/** Any way that isn't a press in the sidebar: a link, search, Back. */
const go = (id: string) => { nav.currentPageId = id; rerender(sidebar()); };
const row = (place: 'favorites' | 'pages', name: string) =>
  screen.getAllByText(name).map((el) => el.closest<HTMLElement>(place === 'pages' ? '[role=treeitem]' : '[data-sidebar-page-row]')).find(Boolean)!;
/** Every filled row and every row that says it is the current page: always the same one. */
const filled = () => {
  const rows = [...document.querySelectorAll<HTMLElement>('[role=treeitem], [data-sidebar-page-row]')];
  const label = (el: HTMLElement) => `${el.getAttribute('role') === 'treeitem' ? 'pages' : 'favorites'}: ${el.querySelector('.grow')!.textContent}`;
  const marked = rows.filter((el) => el.classList.contains('bg-sidebar-selection-wash')).map(label);
  expect(rows.filter((el) => el.getAttribute('aria-current') === 'page').map(label)).toEqual(marked);
  return marked;
};

beforeEach(() => {
  localStorage.setItem('openbook.favorites', JSON.stringify(['fav', 'child']));
  Object.assign(nav, {currentPageId: 'other', pages: [page('other'), page('fav'), page('folder'), page('child', 'folder')], selectPageInPane: go});
  ({rerender} = render(sidebar()));
});
afterEach(() => { cleanup(); localStorage.clear(); });

it('fills the row that was pressed, in either place', () => {
  expect(filled()).toEqual(['pages: other']);
  fireEvent.click(row('favorites', 'fav'));
  expect(filled()).toEqual(['favorites: fav']);
  fireEvent.click(row('pages', 'fav'));
  expect(filled()).toEqual(['pages: fav']);
  fireEvent.click(row('favorites', 'fav'));
  expect(filled()).toEqual(['favorites: fav']);
});

it('fills the row under Pages for somebody who came another way, also after an earlier press', () => {
  go('fav');
  expect(filled()).toEqual(['pages: fav']);
  fireEvent.click(row('favorites', 'fav'));
  go('other');
  expect(filled()).toEqual(['pages: other']);
  go('fav');
  expect(filled()).toEqual(['pages: fav']);
});

it('fills the favorite while its folder is closed, and never loses the mark to a closed section', () => {
  go('child');
  expect(filled()).toEqual(['pages: child']);
  fireEvent.click(screen.getByRole('button', {name: 'Collapse'}));
  expect(filled()).toEqual(['favorites: child']);
  fireEvent.click(screen.getByRole('button', {name: 'Expand'}));
  expect(filled()).toEqual(['pages: child']);

  fireEvent.click(row('favorites', 'child'));
  expect(filled()).toEqual(['favorites: child']);
  act(() => screen.getByRole('button', {name: 'nav.favorites'}).click());
  expect(filled()).toEqual(['pages: child']);
});
