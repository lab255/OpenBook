import React from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import type {DatabaseProperty, DatabaseRow, DatabaseView} from '@book.dev/sdk';
import {BoardView as Board, CalendarView, FoldAllColumns, GalleryView, RowChips} from '../databaseLayouts';
import {useFolds, type Folds} from '@/lib/printing';
import {readPageIcon} from '@/lib/pageIcon';
import type {UseDatabase} from '../useDatabase';

vi.mock('@/providers', () => ({useNavigation: () => ({setPageHint: vi.fn()})}));
vi.mock('@/data', () => ({useData: () => ({})}));
vi.mock('@/lib/useCopyPageLink', () => ({useCopyPageLink: () => vi.fn()}));
afterEach(cleanup);

const BoardView = (props: Omit<React.ComponentProps<typeof Board>, 'folds'>): React.ReactElement => <Board {...props} folds={useFolds()} />;

const properties: DatabaseProperty[] = [
  {id: 'status', name: 'Status', type: 'status', options: [{id: 'todo', label: 'Todo', color: 'blue'}]},
  {id: 'select', name: 'Priority', type: 'select', options: [{id: 'high', label: 'High', color: 'red'}]},
  {id: 'multi', name: 'Tags', type: 'multi_select', options: [{id: 'tag', label: 'Tag', color: 'green'}]},
  {id: 'check', name: 'Reviewed', type: 'checkbox'},
  {id: 'cost', name: 'Cost', type: 'number'},
  {id: 'date', name: 'Due', type: 'date'},
  {id: 'cover', name: 'Cover', type: 'url'},
];
const today = new Date();
const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-15`;
const row = {id: 'row', name: 'Card title', properties: {status: 'todo', select: 'high', multi: ['tag'], check: true, cost: 300, date}} as unknown as DatabaseRow;
const view = {id: 'view', name: 'View', type: 'board', filters: [], sorts: [], groupByPropertyId: 'status', collapseEmptyGroups: false} as DatabaseView;
const makeDb = (rows = [row, {...row, id: 'empty', name: 'Unassigned', properties: {}}]): UseDatabase => ({
  database: {id: 'db', schema: {properties, views: [view]}},
  visibleRows: rows, rollupRows: rows, rollupProperties: properties,
  openRow: vi.fn(), updateView: vi.fn(), setRowProperty: vi.fn(),
}) as unknown as UseDatabase;

describe('card layout design system', () => {
  it('opens a focusable draggable board card with Enter and Space', () => {
    const db = makeDb();
    render(<BoardView db={db} view={view} properties={properties} cardProperties={[]} />);
    const card = screen.getByText('Card title').closest<HTMLElement>('[draggable="true"]')!;
    expect(card.tagName).toBe('DIV');
    expect(card.getAttribute('role')).toBe('button');
    expect(card.tabIndex).toBe(0);
    fireEvent.keyDown(card, {key: 'Enter'});
    fireEvent.keyDown(card, {key: ' '});
    expect(db.openRow).toHaveBeenCalledTimes(2);
    expect(db.openRow).toHaveBeenLastCalledWith(row.id);
  });

  it('uses status pills and select tags, with property tooltips and checkbox names', () => {
    render(<RowChips row={row} properties={properties} />);
    expect(screen.getByText('Todo').classList.contains('rounded-full')).toBe(true);
    for (const label of ['High', 'Tag']) expect(screen.getByText(label).classList.contains('rounded-sm')).toBe(true);
    expect(screen.getByTitle('Status').textContent).toBe('Todo');
    expect(screen.getByTitle('Priority').textContent).toBe('High');
    expect(screen.getByTitle('Tags').textContent).toBe('Tag');
    expect(screen.getByTitle('Reviewed').textContent).toBe('✓ Reviewed');
    expect(screen.getByTitle('Cost').textContent).toBe('300');
    expect(screen.getByTitle('Due')).toBeTruthy();
  });

  it('preserves labelled list chips', () => {
    render(<RowChips row={row} properties={properties} labelled />);
    expect(screen.getByTitle('Reviewed').textContent).toBe('Reviewed: ✓');
    expect(screen.getByTitle('Cost').textContent).toBe('Cost: 300');
  });

  it('omits unconfigured gallery covers and keeps configured missing-image fallbacks', () => {
    const {container, rerender} = render(<GalleryView db={makeDb()} view={view} properties={[]} />);
    expect(container.querySelector('.h-16, img')).toBeNull();
    const titleRow = (): HTMLElement => screen.getByText('Card title').parentElement!;
    expect(titleRow().textContent).toContain(readPageIcon(row.id));
    rerender(<GalleryView db={makeDb()} view={{...view, coverPropertyId: 'cover'}} properties={[]} />);
    expect(container.querySelector('.h-16.bg-muted')).toBeTruthy();
    expect(titleRow().textContent).toBe('Card title');
    const covered = {...row, properties: {...row.properties, cover: 'https://example.com/cover.png'}};
    rerender(<GalleryView db={makeDb([covered])} view={{...view, coverPropertyId: 'cover'}} properties={[]} />);
    const image = container.querySelector('img')!;
    expect(image.getAttribute('src')).toBe('https://example.com/cover.png');
    fireEvent.error(image);
    expect(container.querySelector('.h-16.bg-muted')).toBeTruthy();
  });

  it('tints option columns but preserves plain No value columns and drag highlights', () => {
    const {container} = render(<BoardView db={makeDb()} view={view} properties={properties} cardProperties={[]} />);
    const header = container.querySelector('[data-col-key="todo"]')!;
    expect(header.querySelector('.rounded-full')?.textContent).toBe('Todo');
    const column = header.parentElement!;
    // The DOM emulator drops color-mix()/var() declarations; SSR preserves the authored style.
    expect(renderToStaticMarkup(<BoardView db={makeDb()} view={view} properties={properties} cardProperties={[]} />)).toContain('background-color:color-mix(');
    const none = container.querySelector('[data-col-key="__none__"]')!;
    expect(none.textContent).toContain('No value');
    expect(none.querySelector('.rounded-full, .rounded-sm')).toBeNull();
    expect(none.parentElement!.style.backgroundColor).toBe('');
    fireEvent.dragStart(header);
    fireEvent.dragOver(column);
    expect(column.style.backgroundColor).toBe('');
    expect(column.classList.contains('bg-accent/50')).toBe(true);
    fireEvent.dragEnd(header);
    expect(column.classList.contains('bg-accent/50')).toBe(false);
    const card = screen.getByText('Card title').closest('[draggable="true"]')!;
    fireEvent.dragStart(card);
    fireEvent.dragOver(column);
    expect(card.classList.contains('opacity-50')).toBe(true);
    expect(column.classList.contains('bg-accent/50')).toBe(true);
    fireEvent.dragEnd(card);
    expect(card.classList.contains('opacity-50')).toBe(false);
    expect(column.classList.contains('bg-accent/50')).toBe(false);
    fireEvent.click(screen.getByLabelText('Collapse Todo column'));
    expect(container.querySelector('[data-col-key="todo"]')!.parentElement!.classList.contains('bg-muted/30')).toBe(false);
  });

  it('uses card surfaces and an accent rail for calendar tiles without changing drag semantics', () => {
    render(<CalendarView db={makeDb()} view={{...view, datePropertyId: 'date', cardColorPropertyId: 'status'}} properties={properties} />);
    const tile = screen.getByTitle('Card title');
    expect(tile.classList.contains('bg-card')).toBe(true);
    expect(tile.classList.contains('ring-1')).toBe(true);
    expect(tile.classList.contains('bg-brand/10')).toBe(false);
    expect(tile.style.backgroundColor).toBe('');
    expect(renderToStaticMarkup(<CalendarView db={makeDb()} view={{...view, datePropertyId: 'date', cardColorPropertyId: 'status'}} properties={properties} />)).toContain('border-left:3px solid');
    expect(tile.getAttribute('draggable')).toBe('true');
    expect(tile.hasAttribute('role')).toBe(false);
    fireEvent.dragStart(tile);
    expect(tile.classList.contains('opacity-40')).toBe(true);
  });
});

describe('an empty board', () => {
  const options = [{id: 'todo', label: 'Todo', color: 'gray'}, {id: 'done', label: 'Done', color: 'green'}];
  const props = [{id: 'status', name: 'Status', type: 'select', options}, {id: 'team', name: 'Team', type: 'select', options: [{id: 'a', label: 'Design'}, {id: 'b', label: 'Print'}]}] as DatabaseProperty[];
  const saved = {id: 'v', name: 'Board', type: 'board', filters: [], sorts: [], groupByPropertyId: 'status'} as DatabaseView;
  const card = (id: string, status?: string, team?: string): DatabaseRow => ({id, name: id, properties: {...(status ? {status} : {}), ...(team ? {team} : {})}}) as unknown as DatabaseRow;
  const dbWith = (...rows: DatabaseRow[]): UseDatabase => ({...makeDb(rows), rows, database: {id: 'db', schema: {properties: props, views: [saved]}}, search: '', addRow: vi.fn()}) as unknown as UseDatabase;
  const keys = (root: HTMLElement): string[] => [...root.querySelectorAll<HTMLElement>('[data-col-key]')].map((e) => e.dataset.colKey!);
  const board = (db: UseDatabase, view = saved, canEdit?: boolean): React.ReactElement => <BoardView db={db} view={view} properties={props} cardProperties={[]} canEdit={canEdit} />;
  afterEach(() => localStorage.clear());

  it('keeps empty columns open, each with a way to add a card, also on a board saved before', () => {
    const db = dbWith();
    render(board(db));
    expect(screen.queryAllByRole('button', {name: /^Expand/})).toHaveLength(0);
    const add = screen.getAllByRole('button', {name: 'New'});
    expect(add).toHaveLength(2);
    fireEvent.click(add[1]);
    expect(db.addRow).toHaveBeenCalledWith({status: 'done'});
  });

  it('offers nothing to add to people who may only read', () => {
    render(board(dbWith(), saved, false));
    expect(screen.getByLabelText('Collapse Todo column')).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'New'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'New group'})).toBeNull();
  });

  it('folds what the person folds, and empty columns only where the view asks for it', () => {
    const {rerender} = render(board(dbWith(card('one', 'todo'))));
    fireEvent.click(screen.getByLabelText('Collapse Done column'));
    rerender(board(dbWith(card('one', 'todo'), card('two', 'done'))));
    expect(screen.getByLabelText('Expand Done column')).toBeTruthy();
    cleanup();
    render(board(dbWith(card('one', 'todo')), {...saved, collapseEmptyGroups: true}));
    expect(screen.getByLabelText('Expand Done column')).toBeTruthy();
    expect(screen.getByLabelText('Collapse Todo column')).toBeTruthy();
  });

  it('folds and opens all columns from outside the board', () => {
    const Both: React.FC = () => {
      const folds: Folds = useFolds();
      const db = dbWith();
      return <><nav><FoldAllColumns db={db} view={saved} folds={folds} className="" /></nav><Board db={db} view={saved} properties={props} folds={folds} /></>;
    };
    const {container} = render(<Both />);
    fireEvent.click(container.querySelector('nav button')!);
    expect(screen.getAllByRole('button', {name: /^Expand (Todo|Done) column$/})).toHaveLength(2);
    fireEvent.click(container.querySelector('nav button')!);
    expect(screen.getAllByRole('button', {name: /^Collapse (Todo|Done) column$/})).toHaveLength(2);
  });

  it('puts No value first while it holds the only cards, and leaves it there as they are sorted', () => {
    const {container, rerender} = render(board(dbWith()));
    expect(keys(container)).toEqual(['todo', 'done']);
    rerender(board(dbWith(card('one'), card('two'))));
    expect(keys(container)).toEqual(['__none__', 'todo', 'done']);
    rerender(board(dbWith(card('one', 'todo'), card('two'))));
    expect(keys(container)).toEqual(['__none__', 'todo', 'done']);
    cleanup();
    const again = render(board(dbWith(card('one', 'todo'), card('two'))));
    expect(keys(again.container)).toEqual(['todo', 'done', '__none__']);
    again.rerender(board(dbWith(card('two'))));
    expect(keys(again.container)).toEqual(['todo', 'done', '__none__']);
  });

  it('does not move No value while a search hides the other cards', () => {
    const rows = [card('one', 'todo'), card('two')];
    const {container} = render(board({...dbWith(...rows), search: 'two', visibleRows: [rows[1]]} as UseDatabase));
    expect(keys(container)).toEqual(['todo', 'done', '__none__']);
  });

  it('brings over the swimlanes folded before, and opens empty ones', () => {
    const lanes = {...saved, subGroupByPropertyId: 'team'} as DatabaseView;
    // Before, a stored empty lane was one somebody had opened; a stored full one was folded.
    localStorage.setItem('ob.board.lanes.v', JSON.stringify(['a', 'b']));
    // The rows arrive after the board. Until then every lane is empty.
    const {rerender} = render(board({...dbWith(), rowsLoaded: false}, lanes));
    rerender(board({...dbWith(card('one', 'todo', 'a')), rowsLoaded: true}, lanes));
    expect(screen.getByLabelText('Expand Design lane')).toBeTruthy();
    expect(screen.getByLabelText('Collapse Print lane')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Collapse Print lane'));
    cleanup();
    render(board(dbWith(card('one', 'todo', 'a')), lanes));
    expect(screen.getByLabelText('Expand Print lane')).toBeTruthy();
    expect(screen.getByLabelText('Expand Design lane')).toBeTruthy();
  });
});
