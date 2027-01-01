import {focusPanelOnTouch} from '@/components/ui/dialog-focus';
import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {ArrowDown, ArrowDownAZ, ArrowUp, ArrowUpAZ, CalendarClock, ChevronDown, ChevronRight, CircleAlert, Copy, Download, Filter as FilterIcon, GripVertical, MoreHorizontal, PanelRightOpen, Pencil, Plus, RotateCw, Rows3, Save, Search, Trash2, Undo2, Upload, X} from 'lucide-react';
import {
  buildRowTree,
  dateStart,
  flattenRowTree,
  groupRowsBy,
  isDatabaseViewType,
  PARENT_GROUP_ID,
  summarizeColumn,
  TITLE_PROPERTY_ID,
  type DatabaseProperty,
  type DatabaseRow,
  type DatabaseView as DbView,
  type DatabaseViewType,
  type FilterOperator,
  type SummaryType,
  visibleProperties,
  explicitPropertyIds,
} from '@book.dev/sdk';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {MenuRowButton} from '@/components/ui/menu-row-button';
import {ROW_BUTTON_IN_LINE} from '@/components/ui/menu-app-classes';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {IconButton} from '@/components/ui/icon-button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Switch} from '@/components/ui/switch';
import {Label} from '@/components/ui/label';
import {Input} from '@/components/ui/input';
import {Button} from '@/components/ui/button';
import {EmptyState} from '@/components/ui/empty-state';
import {Select} from '@/components/ui/select';
import {showToast} from '@/components/ui/toast';
import {useData} from '@/data';
import {MENU_DESTRUCTIVE_CLASS, MENU_WIDTH_MD, MENU_WIDTH_SM} from '@/components/ui/menu-components';
import {readPageIcon} from '@/lib/pageIcon';
import {WhenEditable} from '@/components/WhenEditable';
import {ReadOnlyHere, useReadOnlyHere} from '@/lib/readOnlyHere';
import {usePageAccess} from '@/lib/useCanWrite';
import {useConfirm, useNavigation, useTranslation} from '@/providers';
import {t, type TKey} from '@/i18n';
import {PageIcon} from '@/components/PageIcon';
import {useSharingCapability} from '@/components/ShareDialog';
import {cn} from '@/lib/utils';
import {isComposing} from '@/lib/composing';
import {useFolds, usePrinting, type Folds} from '@/lib/printing';
import {KEPT_VALUE, ROW_TOOLS, TOOLBAR, UNDER_TOOLBAR, UNSAVED_NAME} from '@/screens/page-app-classes';
import {downloadText, safeFilename} from '@/lib/download';
import {canDeleteDatabaseView, useDatabase, type UseDatabase} from './useDatabase';
import {ColumnGroupRow, layoutColumns, type ColumnTarget, type ColumnTrack} from './columnGroups';
import {addQuickFilter, ColumnMenuItems, RowMenuItems, type RowMenuBulk} from './databaseMenuItems';
import {CutOffTip} from './CutOffTip';
import {CellLine, printedText, useRowsInView, useTapMenus} from './CellLine';
import {cellValue, rowsToCsv} from './databaseCells';
import {hasPinnedButton, RowValueCell} from './RowValueCell';
import {KeptMark, UnsavedMark, useUnsavedCell} from './unsavedCells';
import {rowNames, useUnsavedNames, useUnsavedRename, type UnsavedName, type UnsavedNewRow} from './rowNames';
import {AddPropertyMenu, AddViewMenu, FieldsMenu, FilterChips, FilterMenu, GroupChips, GroupMenu, importCsvFile, MetricsBar, PropertyMenu, SortChips, SortMenu, SummaryPicker, ViewOptionsMenu, viewIcon, viewTypePatch, VIEW_TYPES} from './databaseMenus';
import type {PropertyMenuHandle} from './databaseMenus';
import {
  BoardView,
  CalendarView,
  foldsEmptyGroups,
  GalleryView,
  groupCollapsed,
  GroupContextMenu,
  groupGlyph,
  groupHeading,
  rowColor,
  RowChips,
  RowContextMenu,
  setAllGroupsCollapsed,
  useRelationGroupTitles,
} from './databaseLayouts';
import {BarChartView, PieChartView} from './databaseCharts';
import {TimelineView} from './databaseTimeline';
import {MapView} from './databaseMap';
import {GraphView} from './databaseGraph';
import {dotStyle} from './databaseColors';
import {DatabaseForm} from './databaseForm';
import {DatabaseEmpty, DatabaseRecovery, GroupedEmpty, TABLE_EMPTY_SCROLLER, TableEmptyRow} from './databaseEmpty';

const exprValueOf = (row: DatabaseRow, property: DatabaseProperty): unknown =>
  row.exports[property.cellName ?? property.name];

/** Per-row `⋯` overflow menu: the shared row item list ({@link RowMenuItems})
 *  rendered through the dropdown family — the same items as the right-click
 *  menus, so the two surfaces can't drift (TBL-9). */
const RowMenu: React.FC<{db: UseDatabase; rowId: string; bulk?: RowMenuBulk | null; onAddSub?: () => void}> = ({db, rowId, bulk, onAddSub}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <IconButton
        size="sm"
        className={cn('text-muted-foreground/80', ROW_TOOLS.tool)}
        aria-label={t('database.table.rowActions')}
      >
        <MoreHorizontal className="h-4 w-4" />
      </IconButton>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className={MENU_WIDTH_MD}>
      <RowMenuItems db={db} rowId={rowId} menu="dropdown" withTemplate bulk={bulk} onAddSub={onAddSub} />
    </DropdownMenuContent>
  </DropdownMenu>
);

/** Sub-item (nested-row) info for a title cell: indent, expand toggle, add. */
interface RowTreeInfo {
  depth: number;
  hasChildren: boolean;
  /** True when *any* row in the table is expandable — only then do leaf rows
   *  reserve chevron width, so a flat database doesn't indent every name. */
  anyExpandable: boolean;
  collapsed: boolean;
  onToggle: () => void;
  onAddSub: () => void;
}

/** The title cell: indent + expand toggle (sub-items), drag handle, icon + name.
 *  Row actions (add-sub / open / menu) are {@link DataRow}'s, at the cell's edge. */
const TitleCell: React.FC<{row: DatabaseRow; db: UseDatabase; dragHandle?: React.ReactNode; tree?: RowTreeInfo; entry: RowEntry; kept?: UnsavedName}> = ({
  row,
  db,
  dragHandle,
  tree,
  entry,
  kept,
}) => {
  const viewOnly = useReadOnlyHere();
  // What the library refused, and what never reached it (`kept`). The row has the library's own name.
  const refused = useUnsavedCell(row.id, TITLE_PROPERTY_ID);
  const name = kept ? kept.name : refused ? String(refused.value ?? '') : row.name ?? '';
  const input = useRef<HTMLInputElement>(null);
  const shown = useRef(name);
  useLayoutEffect(() => {
    const field = input.current!;
    // Somebody else can name the row meanwhile. What is being typed here stays.
    if (document.activeElement !== field || field.value === shown.current) field.value = name;
    shown.current = name;
  }, [name]);
  const save = (field: HTMLInputElement) => {
    if (field.value !== name || (refused && !viewOnly)) void db.renameRow(row.id, field.value);
  };
  // React reports no blur for a field that is removed.
  const leave = useRef(save);
  leave.current = save;
  useLayoutEffect(() => {
    const field = input.current!;
    return () => { if (document.activeElement === field) leave.current(field); };
  }, []);
  return <div data-title={row.name?.trim() || t('common.untitled')} className="flex items-center gap-1" style={tree ? {paddingLeft: tree.depth * 16} : undefined}>
    {dragHandle}
    {tree?.hasChildren ? (
      <IconButton
        size="inline"
        onClick={tree.onToggle}
        className="text-muted-foreground/80"
        aria-label={tree.collapsed ? t('database.table.expandChildren') : t('database.table.collapseChildren')}
      >
        <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', !tree.collapsed && 'rotate-90')} />
      </IconButton>
    ) : (
      tree?.anyExpandable && <span className="w-5 shrink-0" />
    )}
    <PageIcon value={readPageIcon(row.id)} className="shrink-0 text-sm leading-none" />
    <input
      ref={input}
      defaultValue={name}
      data-row-title={row.id}
      data-cell=""
      readOnly={viewOnly}
      aria-invalid={refused || kept ? true : undefined}
      onBlur={(e) => {
        save(e.target);
        entry.left(row.id, e.target);
      }}
      onKeyDown={(e) => {
        if (!viewOnly && !isComposing(e.nativeEvent)) entry.onKeyDown(row.id, e);
      }}
      placeholder={t('common.untitled')}
      className={cn('w-full bg-transparent text-sm outline-hidden placeholder:text-placeholder-foreground', ROW_TOOLS.name)}
    />
    {refused && <UnsavedMark />}
  </div>;
};

/** What Enter and Escape do in a row's name. A row made with "New row" is new until its name
 *  is left: Enter then starts the next one, and an empty one goes away again. */
interface RowEntry {
  onKeyDown: (rowId: string, event: React.KeyboardEvent<HTMLInputElement>) => void;
  left: (rowId: string, input: HTMLInputElement) => void;
}

/** `columns` are the displayed properties; `schema` is the full set (formula resolution). */
interface ViewProps {
  db: UseDatabase;
  columns: DatabaseProperty[];
  schema: DatabaseProperty[];
}

interface DragApi {
  canReorder: boolean;
  dragRow: string | null;
  overRow: string | null;
  start: (id: string) => void;
  over: (id: string) => void;
  drop: (id: string) => void;
  end: () => void;
}

/** One table row, optionally drag-reorderable and/or a sub-item tree node. */
/** A one-click "filter by this value" condition for a cell, or null if the
 *  property type isn't sensibly filterable by an exact value. */
function quickFilter(property: DatabaseProperty, value: unknown): {operator: FilterOperator; value?: unknown; phraseKey: TKey; phraseValue?: string} | null {
  const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
  if (property.type === 'checkbox') return value
    ? {operator: 'is_checked', phraseKey: 'database.cellMenu.phrases.isChecked'}
    : {operator: 'is_unchecked', phraseKey: 'database.cellMenu.phrases.isUnchecked'};
  if (empty) return {operator: 'is_empty', phraseKey: 'database.cellMenu.phrases.isEmpty'};
  switch (property.type) {
  case 'select':
  case 'status': {
    const opt = property.options?.find((o) => o.id === value);
    return {operator: 'equals', value, phraseKey: 'database.cellMenu.phrases.is', phraseValue: opt?.label ?? String(value)};
  }
  case 'multi_select': {
    const first = Array.isArray(value) ? (value[0] as string) : undefined;
    if (!first) return null;
    const opt = property.options?.find((o) => o.id === first);
    return {operator: 'contains', value: first, phraseKey: 'database.cellMenu.phrases.has', phraseValue: opt?.label ?? first};
  }
  case 'number':
    return {operator: 'equals', value, phraseKey: 'database.cellMenu.phrases.is', phraseValue: String(value)};
  case 'text':
  case 'url':
  case 'email':
  case 'phone':
    return {operator: 'equals', value, phraseKey: 'database.cellMenu.phrases.isQuoted', phraseValue: String(value)};
  case 'date': {
    const s = dateStart(value);
    return s ? {operator: 'equals', value: s, phraseKey: 'database.cellMenu.phrases.is', phraseValue: s} : null;
  }
  default:
    return null;
  }
}

/** Relative date filter presets offered on a date cell's context menu. */
const DATE_FILTER_PRESETS: {operator: FilterOperator; labelKey: TKey}[] = [
  {operator: 'is_today', labelKey: 'database.cellMenu.datePresets.today'},
  {operator: 'is_this_week', labelKey: 'database.cellMenu.datePresets.thisWeek'},
  {operator: 'is_this_month', labelKey: 'database.cellMenu.datePresets.thisMonth'},
  {operator: 'is_past_week', labelKey: 'database.cellMenu.datePresets.pastWeek'},
  {operator: 'is_next_week', labelKey: 'database.cellMenu.datePresets.nextWeek'},
];

/**
 * Right-click any row cell for quick actions: filter the view by the cell's value,
 * sort by its column, or act on the row (open / insert / duplicate / delete —
 * the shared {@link RowMenuItems} list). `property` is omitted for the title
 * cell (row actions only). When the row is inside a 2+ selection, `bulk`
 * appends the whole-selection duplicate/delete pair.
 */
export const CellContextMenu: React.FC<{
  db: UseDatabase;
  view?: DbView | null;
  row: DatabaseRow;
  property?: DatabaseProperty;
  value?: unknown;
  bulk?: RowMenuBulk | null;
  onAddSub?: () => void;
  children: React.ReactNode;
}> = ({db, view, row, property, value, bulk, onAddSub, children}) => {
  const {t} = useTranslation();
  const filter = property && view ? quickFilter(property, value) : null;
  const filterPhrase = filter ? t(filter.phraseKey, filter.phraseValue === undefined ? undefined : {value: filter.phraseValue}) : '';
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        {/* Block + w-full so cell content (e.g. a number's flex-1 progress bar)
            fills the cell rather than collapsing to content width. */}
        <div className="min-h-[1.75rem] w-full [&>*]:w-full">{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent className={MENU_WIDTH_MD}>
        <WhenEditable>
          {property && view && filter && (
            <ContextMenuItem onSelect={() => addQuickFilter(db, view, property.id, filter.operator, filter.value)}>
              <FilterIcon className="mr-2 h-3.5 w-3.5" /> {t('database.cellMenu.filterValue', {name: property.name, phrase: filterPhrase})}
            </ContextMenuItem>
          )}
          {property && view && property.type === 'date' && (
            <ContextMenuSub>
              <ContextMenuSubTrigger>
                <FilterIcon className="mr-2 h-3.5 w-3.5" /> {t('database.cellMenu.filterByDate')}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className={MENU_WIDTH_SM}>
                {DATE_FILTER_PRESETS.map((preset) => (
                  <ContextMenuItem key={preset.operator} onSelect={() => addQuickFilter(db, view, property.id, preset.operator, undefined)}>
                    {t(preset.labelKey)}
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
          {property && view && (
            <>
              <ContextMenuItem onSelect={() => void db.updateView(view.id, {sorts: [{propertyId: property.id, direction: 'asc'}]})}>
                <ArrowDownAZ className="mr-2 h-3.5 w-3.5" /> {t('database.columnMenu.sortAsc')}
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => void db.updateView(view.id, {sorts: [{propertyId: property.id, direction: 'desc'}]})}>
                <ArrowUpAZ className="mr-2 h-3.5 w-3.5" /> {t('database.columnMenu.sortDesc')}
              </ContextMenuItem>
              {view.groupByPropertyId === property.id ? (
                <ContextMenuItem onSelect={() => void db.updateView(view.id, {groupByPropertyId: undefined})}>
                  <Rows3 className="mr-2 h-3.5 w-3.5" /> {t('database.columnMenu.ungroup')}
                </ContextMenuItem>
              ) : (
                <ContextMenuItem onSelect={() => void db.updateView(view.id, {groupByPropertyId: property.id})}>
                  <Rows3 className="mr-2 h-3.5 w-3.5" /> {t('database.columnMenu.groupBy', {name: property.name})}
                </ContextMenuItem>
              )}
              <ContextMenuSeparator />
            </>
          )}
        </WhenEditable>
        <RowMenuItems db={db} rowId={row.id} menu="context" bulk={bulk} onAddSub={onAddSub} />
      </ContextMenuContent>
    </ContextMenu>
  );
};

/**
 * Right-click a column header for quick column actions — sort, group by, hide,
 * duplicate, delete — plus an "Edit property…" item that opens the full
 * PropertyMenu editor (name, type, options, format) at the pointer, the same
 * form reachable from the header's `⋯` click.
 */
const ColumnContextMenu: React.FC<{
  db: UseDatabase;
  view: DbView;
  property: DatabaseProperty;
  /** Opens the full PropertyMenu editor anchored at the right-click point. */
  onEditProperty: (pt: {clientX: number; clientY: number}) => void;
  children: React.ReactNode;
}> = ({db, view, property, onEditProperty, children}) => {
  // The right-click point, captured so "Edit property…" can anchor the full
  // editor where the user clicked (parity with the `⋯` button position).
  const pointer = useRef({clientX: 0, clientY: 0});
  const viewOnly = useReadOnlyHere();
  if (viewOnly) return <>{children}</>;
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={(e) => {
          pointer.current = {clientX: e.clientX, clientY: e.clientY};
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className={MENU_WIDTH_MD}>
        <ColumnMenuItems
          db={db}
          view={view}
          property={property}
          menu="context"
          onEditProperty={() => onEditProperty(pointer.current)}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
};

const DataRow: React.FC<ViewProps & {tracks: ColumnTrack[]; row: DatabaseRow; drag: DragApi; entry: RowEntry; headings?: {names: Map<string, string>; lined: boolean}; tree?: RowTreeInfo; selection?: {selected: boolean; onToggle: () => void}; bulk?: RowMenuBulk | null}> = ({db, columns, tracks, row, drag, entry, headings, tree, selection, bulk}) => {
  // Colour rules resolve against the rollup rows/properties so a rule on a
  // cross-database rollup matches the value the cells display.
  const accent = db.activeView ? rowColor(row, db.activeView, db.rollupProperties, db.rollupRows) : undefined;
  const unsavedName = useUnsavedRename(db.database!.id, row.id);
  const hasDependency = columns.some((c) => c.type === 'dependency');
  const rowOptions = hasDependency
    ? db.rows.filter((r) => r.id !== row.id).map((r) => ({id: r.id, label: r.name?.trim() || t('common.untitled'), icon: readPageIcon(r.id)}))
    : undefined;
  const handle = drag.canReorder ? (
    <span
      draggable
      onDragStart={() => drag.start(row.id)}
      onDragEnd={drag.end}
      className="cursor-grab text-muted-foreground/80 opacity-0 transition group-hover:opacity-100 active:cursor-grabbing print:hidden"
      aria-label={t('database.table.reorder')}
      title={t('database.table.reorder')}
    >
      <GripVertical className="h-3.5 w-3.5" />
    </span>
  ) : null;

  return (
    <tr
      // Marks the row for a copied row link's scroll-to (the table doesn't wrap
      // rows in RowContextMenu, so the anchor attribute lives here directly).
      data-row-anchor={row.id}
      data-selected={selection?.selected || undefined}
      onDragOver={(e) => {
        if (drag.canReorder && drag.dragRow) {
          e.preventDefault();
          drag.over(row.id);
        }
      }}
      onDrop={() => drag.drop(row.id)}
      className={cn(
        'group h-[33px] border-b border-border/70 last:border-0',
        drag.dragRow === row.id && 'opacity-40',
        drag.overRow === row.id && drag.dragRow !== row.id && 'border-t-2 border-t-brand/60',
      )}
    >
      <td
        style={accent ? {borderLeftColor: accent, borderLeftWidth: 3} : undefined}
        className="sticky left-0 z-sticky border-r border-border bg-background px-2 py-0 align-middle"
      >
        {/* The title cell right-clicks into the same row menu as every other
            cell (no property section — there's no title quick-filter). */}
        <CellContextMenu db={db} view={db.activeView} row={row} bulk={bulk} onAddSub={tree?.onAddSub}>
          <div className={cn('flex min-h-7 items-center', ROW_TOOLS.cell, unsavedName && UNSAVED_NAME.cell)}>
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              {selection && (
                <input
                  type="checkbox"
                  checked={selection.selected}
                  onChange={selection.onToggle}
                  onClick={(e) => e.stopPropagation()}
                  className={cn(
                    'h-3.5 w-3.5 shrink-0 cursor-pointer accent-primary transition-opacity print:hidden',
                    !selection.selected && 'opacity-0 group-hover:opacity-100',
                  )}
                  aria-label={t('database.table.selectRow')}
                />
              )}
              <div className="min-w-0 flex-1">
                <TitleCell row={row} db={db} dragHandle={handle} tree={tree} entry={entry} kept={unsavedName} />
              </div>
            </div>
            {/* The name gives way to these while they show, so they never lie over it.
                Tailwind also reads this file for the exported viewer, whose bytes stay the
                same with two classes that nothing here needs: pl-0.5 ring-border/60 */}
            {unsavedName ? <UnsavedRename databaseId={db.database!.id} row={row} unsaved={unsavedName} /> : <div className={ROW_TOOLS.bar}>
              {tree && <WhenEditable>
                <IconButton
                  size="sm"
                  onClick={tree.onAddSub}
                  className={cn('text-muted-foreground/80', ROW_TOOLS.add)}
                  aria-label={t('database.table.addChild')}
                  title={t('database.table.addChild')}
                >
                  <Plus className="h-3.5 w-3.5" />
                </IconButton>
              </WhenEditable>}
              <IconButton
                size="sm"
                onClick={() => db.openRow(row.id)}
                className={cn('text-muted-foreground/80', ROW_TOOLS.open)}
                aria-label={t('database.table.openRow')}
                title={t('database.table.openSplit')}
              >
                <PanelRightOpen className="h-3.5 w-3.5" />
              </IconButton>
              <RowMenu db={db} rowId={row.id} bulk={bulk} onAddSub={tree?.onAddSub} />
            </div>}
          </div>
        </CellContextMenu>
      </td>
      {tracks.map(({key, property}) => {
        if (!property) return <td key={key} className="border-l border-border/70 bg-muted/20" />;
        // A cross-database rollup is unknowable until its foreign rows load —
        // show the empty placeholder instead of flashing a wrong 0/—.
        const value = db.pendingRollups.has(property.id) ? undefined : cellValue(row, property, db.rollupProperties, db.rollupRows);
        const cell = (
          <RowValueCell
            rowId={row.id}
            property={property}
            value={value}
            exprValue={exprValueOf(row, property)}
            onChange={(next) => void db.setRowProperty(row.id, property.id, next)}
            onAddOption={(label) => db.addSelectOption(property.id, label)}
            rowOptions={rowOptions}
          />
        );
        return (
          <td key={property.id} data-label={property.name} data-text={printedText(property.type, value)} className={cn('border-l border-border/70 align-middle', KEPT_VALUE.cell)}>
            {headings?.names.has(key) && <span className="ob-print-group" data-lined={headings.lined || undefined}>{headings.names.get(key)}</span>}
            <CellContextMenu db={db} view={db.activeView} row={row} property={property} value={value} bulk={bulk} onAddSub={tree?.onAddSub}>
              {db.activeView?.wrapCells ? cell : <CellLine type={property.type}>{cell}</CellLine>}
            </CellContextMenu>
            <KeptMark rowId={row.id} propertyId={property.id} pinned={hasPinnedButton(property.type)} />
          </td>
        );
      })}
      <td className="border-l border-border/70" />
    </tr>
  );
};

const rowTitle = (rowId: string): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>(`[data-row-title="${rowId}"]`);

/** The first cell after a row's name that can take focus. */
const cellAfterTitle = (rowId: string): HTMLElement | null | undefined =>
  rowTitle(rowId)?.closest('tr')?.querySelector<HTMLElement>('td ~ td :is(input, button, select, textarea, a[href], [tabindex="0"])');

/** Focus a (possibly not-yet-rendered) row's name, or another field of it, retrying briefly. */
function focusRow(rowId: string, find: (rowId: string) => HTMLElement | null | undefined = rowTitle, attempt = 0): void {
  // The row may land asynchronously (create → refetch), so this retries — but
  // it must never STEAL focus: if the user has since moved into another field
  // or an open popover (e.g. the dependency picker, which closes on focus
  // loss), give up instead of yanking the caret away.
  const active = document.activeElement;
  const userMovedOn =
    active instanceof HTMLElement &&
    (active.isContentEditable ||
      active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.closest('[data-radix-popper-content-wrapper]') !== null);
  if (userMovedOn) return;
  const el = rowTitle(rowId) && (find(rowId) ?? rowTitle(rowId));
  if (el) {
    el.focus();
    // Behind the name, where it was when Enter saved it.
    if (el instanceof HTMLInputElement && el === rowTitle(rowId)) el.setSelectionRange(el.value.length, el.value.length);
    return;
  }
  if (attempt < 10) setTimeout(() => focusRow(rowId, find, attempt + 1), 50);
}

/** Whether a row still has nothing but what it was made with. */
function isUntouched(rows: DatabaseRow[], id: string, schema: DatabaseProperty[], initial: Record<string, unknown> = {}): boolean {
  const row = rows.find((r) => r.id === id);
  if (!row || row.name?.trim() || rows.some((r) => r.parentId === id)) return false;
  const numbers = new Set(schema.filter((p) => p.type === 'unique_id').map((p) => p.id));
  return Object.entries(row.properties).every(([key, value]) =>
    numbers.has(key) || value == null || value === '' || value === false || (Array.isArray(value) && value.length === 0) || JSON.stringify(value) === JSON.stringify(initial[key]));
}

const newRowButton = (from: Element): HTMLElement | null | undefined => from.closest('tbody')?.querySelector<HTMLElement>('[data-new-row]');

/** The Name cell of a row that isn't one yet, lined up with the rows above it. */
const NameCell: React.FC<{inset: React.ReactNode; tools?: React.ReactNode; children: React.ReactNode}> = ({inset, tools, children}) => (
  <td className="sticky left-0 z-sticky border-r border-border bg-background px-2 py-0 align-middle">
    <div className={cn('flex items-center gap-1.5', ROW_TOOLS.cell)}>
      <WhenEditable><span className="w-3.5 shrink-0" /></WhenEditable>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {inset}
        <PageIcon value={null} className="shrink-0 text-sm leading-none" />
        {children}
      </div>
      {tools}
    </div>
  </td>
);

/** "Try again" where only one name wasn't saved. With more, the table's foot has it for all. */
const RetryIcon: React.FC<{trying: boolean; onClick: () => void}> = ({trying, onClick}) => (
  <IconButton size="sm" className={UNSAVED_NAME.retryIcon} aria-label={t('unsaved.retry')} title={t('unsaved.retry')} aria-disabled={trying || undefined} onClick={() => { if (!trying) onClick(); }}>
    <RotateCw className={cn('h-3.5 w-3.5', trying && UNSAVED_NAME.trying)} />
  </IconButton>
);

const RetryButton: React.FC<{trying: boolean; onClick: () => void}> = ({trying, onClick}) => (
  <Button variant="ghost" size="xs" aria-disabled={trying || undefined} className={UNSAVED_NAME.action} onClick={() => { if (!trying) onClick(); }}>
    {trying && <RotateCw className={cn('h-3.5 w-3.5', UNSAVED_NAME.trying, UNSAVED_NAME.inPlace)} aria-hidden />}
    <span className={trying ? UNSAVED_NAME.replaced : undefined}>{t('unsaved.tryAgain')}</span>
  </Button>
);

/** Stands in for a row's tools while the row's new name wasn't saved. */
const UnsavedRename: React.FC<{databaseId: string; row: DatabaseRow; unsaved: UnsavedName}> = ({databaseId, row, unsaved: {key, trying}}) => {
  const names = rowNames(useData(), databaseId);
  const alone = useUnsavedNames(databaseId).count === 1;
  const back = t('unsaved.keepOld', {name: row.name?.trim() || t('common.untitled')});
  return (
    <div className={UNSAVED_NAME.tools}>
      <span role="alert" className={alone ? 'sr-only' : UNSAVED_NAME.markIfRoom}>{t('networkView.mark')}</span>
      {alone
        ? <RetryIcon trying={trying} onClick={() => void names.retry(key).then((id) => id && focusRow(id))} />
        : <CircleAlert className={UNSAVED_NAME.markIfNone} aria-hidden />}
      <IconButton
        size="sm"
        className={ROW_TOOLS.tool}
        aria-label={back}
        title={back}
        onClick={() => {
          names.discard(key);
          rowTitle(row.id)?.focus();
        }}
      >
        <Undo2 className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
};

/** Names typed for new rows that weren't saved, with what to do about them: beside the name in a
 *  narrow table, in the rest of the row in a wide one. */
const UnsavedNames: React.FC<{db: UseDatabase; names: UnsavedNewRow[]; alone: boolean; inset: React.ReactNode; colSpan: number}> = ({db, names, alone, inset, colSpan}) => {
  const all = rowNames(useData(), db.database!.id);
  return names.map(({key, name: typed, trying}) => {
    const name = typed || t('common.untitled');
    const retry = () => void all.retry(key).then((id) => id && focusRow(id));
    const cross = (
      <IconButton
        size="sm"
        className={ROW_TOOLS.tool}
        aria-label={t('unsaved.discardRow', {name})}
        title={t('unsaved.discardRow', {name})}
        onClick={(e) => {
          e.currentTarget.closest('table')?.querySelector<HTMLElement>('[data-new-row]')?.focus();
          all.discard(key);
        }}
      >
        <X className="h-3.5 w-3.5" />
      </IconButton>
    );
    return (
      <tr key={key} data-unsaved-name className="h-[33px] border-b border-border/70 print:hidden">
        <NameCell
          inset={inset}
          tools={
            <div className={UNSAVED_NAME.beside}>
              {alone ? <RetryIcon trying={trying} onClick={retry} /> : <CircleAlert className={UNSAVED_NAME.markIcon} aria-hidden />}
              {cross}
            </div>
          }
        >
          <span title={name} className={UNSAVED_NAME.name}>{name}</span>
        </NameCell>
        <td colSpan={colSpan - 1} className="border-l border-border/70 px-2 py-0 align-middle">
          <div className={UNSAVED_NAME.rest}>
            <span role="alert" className={UNSAVED_NAME.mark}>
              <span className="sr-only">{name} </span>{t('networkView.mark')}
            </span>
            <div className={UNSAVED_NAME.after}>
              {alone && <RetryButton trying={trying} onClick={retry} />}
              {cross}
            </div>
          </div>
        </td>
      </tr>
    );
  });
};

/** At the table's foot: what is there to be done about names that weren't saved, in one line. */
const UnsavedFoot: React.FC<{databaseId: string; colSpan: number}> = ({databaseId, colSpan}) => {
  const names = rowNames(useData(), databaseId);
  const {count, named, trying, others} = useUnsavedNames(databaseId);
  const confirm = useConfirm();
  const discardOthers = async () => {
    if (await confirm({title: t('unsaved.discardTitle'), description: t('unsaved.othersNames'), confirmText: t('unsaved.discardConfirm'), destructive: true})) names.discardOthers();
  };
  const retry = (table: Element | null) => void names.retry().then(() => {
    // The button is gone if at most one is left.
    if (document.activeElement === document.body) table?.querySelector<HTMLElement>('[data-new-row]')?.focus();
  });
  const line = (key: string, text: string, action: React.ReactNode) => (
    <tr key={key} data-unsaved-foot={key} className="h-[33px] border-b border-border/70 print:hidden">
      <td colSpan={colSpan} className="px-2 py-0 align-middle">
        {/* Leaving the row being typed would move this line away before the click lands on it. */}
        <div className={cn(UNSAVED_NAME.foot, key === 'others' && UNSAVED_NAME.footLong)} onMouseDown={(e) => e.preventDefault()}>
          <span role="status" className={UNSAVED_NAME.footText}>{text}</span>
          {action}
        </div>
      </td>
    </tr>
  );
  const foot = useRef<HTMLTableSectionElement>(null);
  if (count < 2 && !others) return null;
  return (
    <tbody ref={foot}>
      {count > 1 && line('mine', t(named ? 'unsaved.count' : 'unsaved.pages', {count}), <RetryButton trying={trying} onClick={() => retry(foot.current?.closest('table') ?? null)} />)}
      {/* Names typed by whoever used this window before. They can't be read or saved by who is
          here now, but they keep the window from closing. Whose they are isn't said. */}
      {others > 0 && line('others', t('unsaved.othersNames'), (
        <Button variant="ghost" size="xs" className={UNSAVED_NAME.action} onClick={() => void discardOthers()}>{t('unsaved.discardConfirm')}</Button>
      ))}
    </tbody>
  );
};

/** The next row while it is only a name on this screen. However it goes away, it hands on what
 *  was typed: React reports no blur for a field that is removed. */
const DraftRow: React.FC<{
  colSpan: number;
  inset: React.ReactNode;
  field: React.RefObject<HTMLInputElement | null>;
  take: (input: HTMLInputElement) => Promise<string | undefined> | undefined;
  onEnd: () => void;
}> = ({colSpan, inset, field, take, onEnd}) => {
  const latest = useRef(take);
  latest.current = take;
  useLayoutEffect(() => {
    const input = field.current;
    return () => { if (input) void latest.current(input); };
  }, [field]);
  return (
    <tr className="group h-[33px] border-b border-border/70 print:hidden">
      <NameCell inset={inset}>
        <input
          ref={field}
          autoFocus
          enterKeyHint="next"
          placeholder={t('common.untitled')}
          aria-label={t('database.empty.addRow')}
          className="w-full bg-transparent text-sm outline-hidden placeholder:text-placeholder-foreground"
          onBlur={(e) => {
            // Switching to another window leaves the cursor here.
            if (document.activeElement === e.target) return;
            void take(e.target);
            onEnd();
          }}
          onKeyDown={(e) => {
            if (isComposing(e.nativeEvent)) return;
            const input = e.currentTarget;
            const named = !!input.value.trim();
            if (e.key === 'Escape' || (e.key === 'Enter' && !named)) {
              e.preventDefault();
              newRowButton(input)?.focus();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              void take(input);
            } else if (e.key === 'Tab' && !e.shiftKey && named) {
              e.preventDefault();
              void take(input)?.then((id) => id && focusRow(id, cellAfterTitle));
              input.blur();
            }
          }}
        />
      </NameCell>
      <td colSpan={colSpan - 1} className="border-l border-border/70" />
    </tr>
  );
};

/**
 * "New row", and above it the next row (`drafting`): typing never waits for the library, and an
 * empty one is never saved. Enter adds it and starts another. Leaving it adds it too.
 */
const NewRows: React.FC<{
  db: UseDatabase;
  colSpan: number;
  label?: string;
  /** Room for what a row has before its icon, so the draft's name lines up. */
  inset: React.ReactNode;
  drafting: boolean;
  onDraftEnd: () => void;
  unsaved: UnsavedNewRow[];
  /** Whether only one name in the table wasn't saved. */
  unsavedAlone: boolean;
  add: () => Promise<string | undefined>;
  addNamed: (name: string) => Promise<string | undefined>;
  /** A row without a name yet, from the button. */
  onAdded: (rowId: string) => void;
}> = ({db, colSpan, label, inset, drafting, onDraftEnd, unsaved, unsavedAlone, add, addNamed, onAdded}) => {
  const draft = useRef<HTMLInputElement>(null);
  const take = (input: HTMLInputElement): Promise<string | undefined> | undefined => {
    const name = input.value;
    input.value = '';
    return name.trim() ? addNamed(name) : undefined;
  };
  return (
    <>
      <UnsavedNames db={db} names={unsaved} alone={unsavedAlone} inset={inset} colSpan={colSpan} />
      {drafting && <DraftRow colSpan={colSpan} inset={inset} field={draft} take={take} onEnd={onDraftEnd} />}
      <tr className="print:hidden">
        <td colSpan={colSpan} className="p-0">
          <button
            data-new-row=""
            // Leaving the draft would move this button away before the click lands on it.
            onMouseDown={(e) => { if (drafting) e.preventDefault(); }}
            onClick={() => {
              if (drafting && draft.current) void take(draft.current);
              else void add().then((id) => id && onAdded(id));
            }}
            className="flex w-full items-center gap-1 px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
          >
            <Plus className="h-4 w-4" /> {label ?? t('database.empty.addRow')}
          </button>
        </td>
      </tr>
    </>
  );
};

/**
 * A per-group calculation row: applies the view's column summary config (the
 * same one the table footer uses) to just this group's rows, so a grouped table
 * shows each group's own sum/average/count.
 */
const GroupSummaryRow: React.FC<{
  db: UseDatabase;
  tracks: ColumnTrack[];
  rows: DatabaseRow[];
  summaryOf: (key: string) => SummaryType;
}> = ({db, tracks, rows, summaryOf}) => (
  // Summaries resolve against the rollup rows/properties (cross-database
  // rollups fold real foreign rows), same as the cells above them.
  <tr className="bg-muted/10 text-xs text-muted-foreground">
    <td className="px-2 py-1 align-middle tabular-nums">
      {summarizeColumn(rows, TITLE_PROPERTY_ID, summaryOf(TITLE_PROPERTY_ID), db.rollupProperties, db.rollupRows)}
    </td>
    {tracks.map(({key, property}) => (
      <td key={key} data-label={property?.name} className="border-l border-border/60 px-2 py-1 align-middle tabular-nums">
        {property && summarizeColumn(rows, property, summaryOf(property.id), db.rollupProperties, db.rollupRows)}
      </td>
    ))}
    <td className="border-l border-border/60" />
  </tr>
);

const TableView: React.FC<ViewProps & {view: DbView}> = ({db, columns, schema, view}) => {
  const [dragRow, setDragRow] = useState<string | null>(null);
  const [overRow, setOverRow] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useFolds();
  const [collapsedRows, setCollapsedRows] = useFolds();
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  // Folding property groups is for this visit, like folding groups of rows.
  const [foldedGroups, setFoldedGroups] = useFolds();
  const {tracks, bands} = layoutColumns(columns, db.database?.schema.propertyGroups, foldedGroups);
  // Right-clicking a column header opens its quick-actions ColumnContextMenu;
  // the trailing "Edit property…" item opens that column's PropertyMenu at the
  // pointer (parity with its `⋯` click) — one imperative handle per column.
  const propertyMenuRefs = useRef(new Map<string, PropertyMenuHandle | null>());
  const {t} = useTranslation();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // The group whose next row is being named, and the row "New row" has just made.
  const [draftIn, setDraftIn] = useState<string | null>(null);
  const newRow = useRef<{id: string; group: string; initial?: Record<string, unknown>} | null>(null);
  const {rows: unsavedNames, count: unsavedCount, others: namesOfOthers} = useUnsavedNames(db.database!.id);
  const entry: RowEntry = {
    left: (id, input) => {
      if (newRow.current?.id === id && document.activeElement !== input) newRow.current = null;
    },
    onKeyDown: (id, event) => {
      const input = event.currentTarget;
      const started = newRow.current?.id === id ? newRow.current : null;
      const named = !!input.value.trim();
      if (event.key !== 'Enter' && (event.key !== 'Escape' || !started || named)) return;
      event.preventDefault();
      if (!started) {
        // Leaving the name saves it.
        input.blur();
        setTimeout(() => focusRow(id));
      } else if (named) {
        setDraftIn(started.group);
      } else {
        newRowButton(input)?.focus();
        // Somebody else can have put something in it meanwhile.
        if (isUntouched(db.rows, id, schema, started.initial)) void db.deleteRow(id);
      }
    },
  };
  const newRows = (group: string, {properties, parentId}: {properties?: Record<string, unknown>; parentId?: string} = {}) => ({
    db,
    colSpan,
    unsaved: unsavedNames.filter((n) => n.group === group),
    unsavedAlone: unsavedCount === 1,
    add: () => (parentId ? db.addSubItem(parentId, group) : db.addRow(properties, group)),
    addNamed: (name: string) => db.addNamedRow(group, name, {properties, parentId}),
    drafting: draftIn === group,
    onDraftEnd: () => setDraftIn((now) => (now === group ? null : now)),
    onAdded: (id: string) => {
      newRow.current = {id, group, initial: properties};
      focusRow(id);
    },
    inset,
  });
  // True once the table is horizontally scrolled (drives the frozen-column shadow).
  const [hScrolled, setHScrolled] = useState(false);
  const tapMenus = useTapMenus();
  const table = useRowsInView();

  const toggleSelect = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const visibleIds = db.visibleRows.map((r) => r.id);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(visibleIds));
  const bulkDelete = () => {
    selected.forEach((id) => void db.deleteRow(id));
    setSelected(new Set());
  };
  const bulkDuplicate = () => {
    selected.forEach((id) => void db.duplicateRow(id));
    setSelected(new Set());
  };
  const bulkSet = (propertyId: string, value: unknown) => {
    selected.forEach((id) => void db.setRowProperty(id, propertyId, value));
    setSelected(new Set());
  };
  // The first select/status column, offered as a one-shot bulk edit.
  const bulkSetProps = schema.filter((p) => p.type === 'select' || p.type === 'status');
  const selectionOf = (id: string) => viewOnly ? undefined : ({selected: selected.has(id), onToggle: () => toggleSelect(id)});
  // Right-clicking (or ⋯-ing) a row that's part of a 2+ selection offers the
  // whole-selection duplicate/delete pair alongside the single-row actions.
  const bulkFor = (id: string): RowMenuBulk | null =>
    selected.size > 1 && selected.has(id) ? {count: selected.size, onDuplicate: bulkDuplicate, onDelete: bulkDelete} : null;

  const groupByParent = view.groupByPropertyId === PARENT_GROUP_ID;
  const groupProp = !groupByParent && view.groupByPropertyId ? schema.find((p) => p.id === view.groupByPropertyId) : undefined;
  useRelationGroupTitles(groupProp);
  const hasSubItems = db.visibleRows.some((r) => r.parentId);
  // Manual drag-reorder is only well-defined over the full, unfiltered, unsorted,
  // ungrouped, flat list (otherwise "where does it land?" is ambiguous).
  const viewOnly = useReadOnlyHere();
  const canReorder =
    !viewOnly &&
    !groupProp &&
    !groupByParent &&
    !hasSubItems &&
    (view.sorts?.length ?? 0) === 0 &&
    (view.filters?.length ?? 0) === 0 &&
    !view.filterRoot &&
    !db.search.trim();

  const drag: DragApi = {
    canReorder,
    dragRow,
    overRow,
    start: setDragRow,
    over: setOverRow,
    end: () => {
      setDragRow(null);
      setOverRow(null);
    },
    drop: (targetId) => {
      if (dragRow && dragRow !== targetId) {
        const ids = db.visibleRows.map((r) => r.id);
        const from = ids.indexOf(dragRow);
        if (from >= 0) {
          ids.splice(from, 1);
          const to = ids.indexOf(targetId);
          ids.splice(to < 0 ? ids.length : to, 0, dragRow);
          void db.reorderRows(ids);
        }
      }
      setDragRow(null);
      setOverRow(null);
    },
  };

  // On paper a wide row prints as a record, with each group's name above its first value.
  // Where a value of no group follows a group, a line shows how far each group goes.
  const printing = usePrinting();
  const lined = bands.some((band, i) => i > 0 && !band.group);
  const headings = printing && bands.length > 0
    ? {lined, names: new Map(bands.flatMap(({group, span}, i) => {
      const at = bands.slice(0, i).reduce((sum, band) => sum + band.span, 0);
      return group ? tracks.slice(at, lined ? at + span : at + 1).map(({key}, n): [string, string] => [key, n ? '' : group.name]) : [];
    }))}
    : undefined;
  const colSpan = tracks.length + 2;
  // A column joins the group it is dropped in, and leaves its own anywhere else.
  const dropColumn = (target: ColumnTarget): void => {
    if (dragCol) void db.placeColumn(view.id, dragCol, target);
    setDragCol(null);
    setOverCol(null);
  };
  const setSummary = (key: string, type: SummaryType) =>
    void db.updateView(view.id, {summaries: {...(view.summaries ?? {}), [key]: type}});
  const summaryOf = (key: string): SummaryType => view.summaries?.[key] ?? 'none';
  // Whether any column has a calculation configured (drives the per-group footer).
  const hasSummaries = Object.values(view.summaries ?? {}).some((t) => t && t !== 'none');

  const toggleGroup = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const toggleRow = (id: string) =>
    setCollapsedRows((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const collapseEmpty = foldsEmptyGroups(view);
  const groups = groupProp || groupByParent ? groupRowsBy(db.visibleRows, view.groupByPropertyId, schema) : null;
  // In a folded group, one that is gone, or once this can only be read, they stand at the end.
  const openGroups = new Set(viewOnly ? [] : groups ? groups.filter((g) => !groupCollapsed(g, collapsed, collapseEmpty)).map((g) => g.key) : ['']);
  const namesElsewhere = unsavedNames.filter((n) => !openGroups.has(n.group));
  const allCollapsed = !!groups && groups.length > 0 && groups.every((g) => groupCollapsed(g, collapsed, collapseEmpty));
  // Flat (ungrouped) view arranges rows into a sub-item tree.
  const treeRows = flattenRowTree(buildRowTree(db.visibleRows), collapsedRows);
  const anyExpandable = treeRows.some((n) => n.children.length > 0);
  const inset = <>
    {canReorder && <span className="w-3.5 shrink-0" />}
    {anyExpandable && !groups && <span className="w-5 shrink-0" />}
  </>;
  const treeInfo = (node: (typeof treeRows)[number]): RowTreeInfo => ({
    depth: node.depth,
    hasChildren: node.children.length > 0,
    anyExpandable,
    collapsed: collapsedRows.has(node.row.id),
    onToggle: () => toggleRow(node.row.id),
    onAddSub: () => void db.addSubItem(node.row.id),
  });

  return (
    <div className={unsavedCount || namesOfOthers ? UNSAVED_NAME.table : undefined}>
      {selected.size > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-x-3 rounded-md border border-border bg-accent/30 px-3 py-1.5 text-sm print:hidden">
          <span className="font-medium">{t('database.table.selected', {count: selected.size})}</span>
          {bulkSetProps.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="ob-compact flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground">
                  {t('database.table.setProperty')} <ChevronDown className="h-3.5 w-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44">
                {bulkSetProps.map((prop) => (
                  <DropdownMenuSub key={prop.id}>
                    <DropdownMenuSubTrigger className="gap-2">{prop.name}</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-44">
                      {(prop.options ?? []).map((o) => (
                        <DropdownMenuItem key={o.id} onClick={() => bulkSet(prop.id, o.id)} className="gap-2">
                          <span className="h-2.5 w-2.5 rounded-full" style={dotStyle(o.color)} />
                          {o.label}
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuItem onClick={() => bulkSet(prop.id, null)} className="text-muted-foreground">
                        {t('database.table.clearValue')}
                      </DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <button onClick={bulkDuplicate} className="ob-compact flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground">
            <Copy className="h-3.5 w-3.5" /> {t('database.rowMenu.duplicate')}
          </button>
          <button onClick={bulkDelete} className="ob-compact flex items-center gap-1 text-destructive transition-colors hover:text-destructive/80">
            <Trash2 className="h-3.5 w-3.5" /> {t('database.rowMenu.delete')}
          </button>
          <button onClick={() => setSelected(new Set())} className="ob-compact text-muted-foreground transition-colors hover:text-foreground">
            {t('database.table.clearSelection')}
          </button>
        </div>
      )}
      {groups && groups.length > 0 && (
        <div className="mb-2 flex justify-end print:hidden">
          <button
            onClick={() => setCollapsed(setAllGroupsCollapsed(groups, !allCollapsed, collapseEmpty))}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
          >
            <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', !allCollapsed && 'rotate-90')} />
            {allCollapsed ? t('database.board.expandAll') : t('database.board.collapseAll')}
          </button>
        </div>
      )}
      {groups && <GroupedEmpty db={db} view={view} />}
      {/* `ob-table-scrolled` makes the frozen Name column cast an edge shadow
          while columns slide beneath it (see index.css). */}
      <div
        className={cn('overflow-x-auto rounded-md border border-border', hScrolled && 'ob-table-scrolled', db.visibleRows.length === 0 && TABLE_EMPTY_SCROLLER)}
        onScroll={(e) => setHScrolled(e.currentTarget.scrollLeft > 0)}
        {...tapMenus}
      >
        <table ref={table} className="ob-db-table w-full border-collapse text-sm">
          <thead>
            {bands.length > 0 && (
              <ColumnGroupRow
                bands={bands}
                joining={overCol ? columns.find((c) => c.id === overCol)?.groupId : undefined}
                onToggle={(id) => setFoldedGroups((prev) => {
                  const next = new Set(prev);
                  if (!next.delete(id)) next.add(id);
                  return next;
                })}
                onRename={(id, name) => void db.updatePropertyGroup(id, {name})}
                onDelete={(id) => void db.deletePropertyGroup(id)}
                onDrop={dragCol ? dropColumn : undefined}
              />
            )}
            <tr className="border-b border-border text-left text-sm font-normal text-muted-foreground">
              <th className="sticky left-0 z-sticky min-w-[220px] border-r border-border bg-background px-2 py-1.5 font-normal">
                <span className="flex items-center gap-1.5">
                  <WhenEditable>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      className="h-3.5 w-3.5 cursor-pointer accent-primary print:hidden"
                      aria-label={t('database.table.selectAll')}
                    />
                  </WhenEditable>
                  {t('database.options.name')}
                </span>
              </th>
              {tracks.map(({key, property, folded}) => {
                if (!property) return <th key={key} scope="col" className="border-l border-border bg-muted/20 p-0"><span className="sr-only">{folded?.name}</span></th>;
                const sortDir = view.sorts?.find((s) => s.propertyId === property.id)?.direction;
                return (
                  <th
                    key={property.id}
                    draggable
                    data-sort={sortDir ?? ''}
                    onDragStart={() => setDragCol(property.id)}
                    onDragEnd={() => {
                      setDragCol(null);
                      setOverCol(null);
                    }}
                    onDragOver={(e) => {
                      if (dragCol && dragCol !== property.id) {
                        e.preventDefault();
                        setOverCol(property.id);
                      }
                    }}
                    onDrop={() => dropColumn({id: property.id, side: 'before', groupId: property.groupId})}
                    className={cn(
                      'group min-w-[140px] cursor-grab border-l border-border px-2 py-1.5 font-normal active:cursor-grabbing',
                      dragCol === property.id && 'opacity-40',
                      overCol === property.id && dragCol !== property.id && 'border-l-2 border-l-brand/60',
                    )}
                  >
                    <ColumnContextMenu
                      db={db}
                      view={view}
                      property={property}
                      onEditProperty={(pt) => propertyMenuRefs.current.get(property.id)?.openAtPointer(pt)}
                    >
                      <span className="flex items-center justify-between gap-1">
                        <span className="flex min-w-0 items-center gap-1">
                          <span className="truncate">{property.name}</span>
                          {sortDir === 'asc' && <ArrowUp className="h-3 w-3 shrink-0 text-muted-foreground/80" />}
                          {sortDir === 'desc' && <ArrowDown className="h-3 w-3 shrink-0 text-muted-foreground/80" />}
                        </span>
                        <WhenEditable>
                          <PropertyMenu
                            ref={(handle) => {
                              if (handle) propertyMenuRefs.current.set(property.id, handle);
                              else propertyMenuRefs.current.delete(property.id);
                            }}
                            property={property}
                            db={db}
                            index={columns.indexOf(property)}
                            count={columns.length}
                          />
                        </WhenEditable>
                      </span>
                    </ColumnContextMenu>
                  </th>
                );
              })}
              <th className="w-10 border-l border-border">
                <WhenEditable><AddPropertyMenu onAdd={(input) => void db.addProperty(input)} /></WhenEditable>
              </th>
            </tr>
          </thead>

          {groups ? (
            groups.map((group) => {
              const isCollapsed = groupCollapsed(group, collapsed, collapseEmpty);
              const glyph = groupGlyph(group, groupProp, groupByParent);
              const isRealGroup = group.key !== '__none__' && group.key !== '__all__';
              const initial =
                groupProp && isRealGroup && (groupProp.type === 'select' || groupProp.type === 'status')
                  ? {[groupProp.id]: group.key}
                  : groupProp?.type === 'relation' && isRealGroup
                    ? {[groupProp.id]: [group.key]}
                    : undefined;
              // In a parent-grouped table, "New" inside a group creates a sub-item.
              const input = groupByParent && group.key !== '__none__' ? {parentId: group.key} : {properties: initial};
              return (
                <tbody key={group.key} className="border-b border-border">
                  <tr className="bg-muted/20">
                    <td colSpan={colSpan} className="px-2 py-1">
                      <GroupContextMenu
                        db={db}
                        group={group}
                        prop={groupProp}
                        groupByParent={groupByParent}
                        collapsed={isCollapsed}
                        onToggle={() => toggleGroup(group.key)}
                        onCollapseAll={() => setCollapsed(setAllGroupsCollapsed(groups, true, collapseEmpty))}
                        onExpandAll={() => setCollapsed(setAllGroupsCollapsed(groups, false, collapseEmpty))}
                      >
                        <button onClick={() => toggleGroup(group.key)} className="flex items-center gap-1.5 text-xs font-medium">
                          <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', !isCollapsed && 'rotate-90')} />
                          {group.color && (
                            <span className="h-2.5 w-2.5 rounded-full" style={dotStyle(group.color)} />
                          )}
                          {glyph && <span className="text-sm leading-none">{glyph}</span>}
                          <span>{groupHeading(group, groupProp)}</span>
                          <span className="text-muted-foreground">{group.rows.length}</span>
                        </button>
                      </GroupContextMenu>
                    </td>
                  </tr>
                  {!isCollapsed &&
                  group.rows.map((row) => (
                    <DataRow key={row.id} db={db} columns={columns} tracks={tracks} schema={schema} row={row} drag={drag} entry={entry} headings={headings} selection={selectionOf(row.id)} bulk={bulkFor(row.id)} />
                  ))}
                  {!isCollapsed && !viewOnly && (
                    <NewRows label={t('database.board.add')} {...newRows(group.key, input)} />
                  )}
                  {!isCollapsed && hasSummaries && (
                    <GroupSummaryRow db={db} tracks={tracks} rows={group.rows} summaryOf={summaryOf} />
                  )}
                </tbody>
              );
            })
          ) : (
            <tbody>
              {treeRows.map((node) => (
                <DataRow key={node.row.id} db={db} columns={columns} tracks={tracks} schema={schema} row={node.row} drag={drag} entry={entry} headings={headings} tree={treeInfo(node)} selection={selectionOf(node.row.id)} bulk={bulkFor(node.row.id)} />
              ))}
              {db.visibleRows.length === 0 && (
                <TableEmptyRow db={db} view={view} colSpan={colSpan} />
              )}
              {/* A fresh row drops the caret straight into its title. */}
              {!viewOnly && <NewRows {...newRows('')} />}
            </tbody>
          )}

          {namesElsewhere.length > 0 && <tbody><UnsavedNames db={db} names={namesElsewhere} alone={unsavedCount === 1} inset={inset} colSpan={colSpan} /></tbody>}
          <UnsavedFoot databaseId={db.database!.id} colSpan={colSpan} />

          {db.visibleRows.length > 0 && (hasSummaries || !viewOnly) && <tfoot inert={viewOnly} className={hasSummaries ? undefined : 'print:hidden'}>
            <tr className="border-t border-border text-xs">
              <td className="sticky left-0 z-sticky border-r border-border bg-background align-middle">
                <SummaryPicker
                  current={summaryOf(TITLE_PROPERTY_ID)}
                  display={summarizeColumn(db.visibleRows, TITLE_PROPERTY_ID, summaryOf(TITLE_PROPERTY_ID), db.rollupProperties, db.rollupRows)}
                  onChange={(t) => setSummary(TITLE_PROPERTY_ID, t)}
                />
              </td>
              {tracks.map(({key, property}) => (
                <td key={key} data-label={property?.name} className="align-middle">
                  {property && <SummaryPicker
                    current={summaryOf(property.id)}
                    display={summarizeColumn(db.visibleRows, property, summaryOf(property.id), db.rollupProperties, db.rollupRows)}
                    onChange={(t) => setSummary(property.id, t)}
                  />}
                </td>
              ))}
              <td />
            </tr>
          </tfoot>}
        </table>
      </div>
      <CutOffTip table={table} />
    </div>
  );
};

/** One list-view row: icon, title, property chips, and the row menu. */
const ListRow: React.FC<{db: UseDatabase; columns: DatabaseProperty[]; row: DatabaseRow}> = ({db, columns, row}) => {
  const accent = db.activeView ? rowColor(row, db.activeView, db.rollupProperties, db.rollupRows) : undefined;
  return (
    <RowContextMenu db={db} rowId={row.id}>
      <div
        style={accent ? {borderLeftColor: accent, borderLeftWidth: 3} : undefined}
        className="group flex cursor-pointer items-center justify-between gap-2 border-b border-border/70 px-3 py-1 last:border-0 hover:bg-hover"
        onClick={() => db.openRow(row.id)}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <PageIcon value={readPageIcon(row.id)} className="shrink-0 text-base leading-none" />
          <span className="shrink-0 truncate text-sm font-medium">{row.name?.trim() || t('common.untitled')}</span>
          <RowChips row={row} properties={columns} rows={db.rollupRows} resolveProperties={db.rollupProperties} pending={db.pendingRollups} labelled />
        </div>
        <div onClick={(e) => e.stopPropagation()}>
          <RowMenu db={db} rowId={row.id} />
        </div>
      </div>
    </RowContextMenu>
  );
};

const ListView: React.FC<ViewProps & {view: DbView}> = ({db, columns, schema, view}) => {
  const groupByParent = view.groupByPropertyId === PARENT_GROUP_ID;
  const groupProp = !groupByParent && view.groupByPropertyId ? schema.find((p) => p.id === view.groupByPropertyId) : undefined;
  const collapseEmpty = foldsEmptyGroups(view);
  useRelationGroupTitles(groupProp);
  const [collapsed, setCollapsed] = useFolds();
  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (groupProp || groupByParent) {
    const groups = groupRowsBy(db.visibleRows, view.groupByPropertyId, schema);
    return (
      <div className="space-y-3">
        <GroupedEmpty db={db} view={view} />
        {groups.map((group) => {
          const isCollapsed = groupCollapsed(group, collapsed, collapseEmpty);
          const glyph = groupGlyph(group, groupProp, groupByParent);
          return (
            <div key={group.key} className="overflow-hidden rounded-md border border-border">
              <GroupContextMenu
                db={db}
                group={group}
                prop={groupProp}
                groupByParent={groupByParent}
                collapsed={isCollapsed}
                onToggle={() => toggle(group.key)}
                onCollapseAll={() => setCollapsed(setAllGroupsCollapsed(groups, true, collapseEmpty))}
                onExpandAll={() => setCollapsed(setAllGroupsCollapsed(groups, false, collapseEmpty))}
              >
                <button onClick={() => toggle(group.key)} className="flex w-full items-center gap-1.5 bg-muted/20 px-3 py-1.5 text-xs font-medium">
                  <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', !isCollapsed && 'rotate-90')} />
                  {group.color && (
                    <span className="h-2.5 w-2.5 rounded-full" style={dotStyle(group.color)} />
                  )}
                  {glyph && <span className="text-sm leading-none">{glyph}</span>}
                  <span>{groupHeading(group, groupProp)}</span>
                  <span className="text-muted-foreground">{group.rows.length}</span>
                </button>
              </GroupContextMenu>
              {!isCollapsed && group.rows.map((row) => <ListRow key={row.id} db={db} columns={columns} row={row} />)}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-md border border-border">
      {db.visibleRows.map((row) => (
        <ListRow key={row.id} db={db} columns={columns} row={row} />
      ))}
      {db.visibleRows.length === 0 && (
        <DatabaseEmpty db={db} view={view} />
      )}
      <WhenEditable>
        <button
          onClick={() => void db.addRow()}
          className="flex w-full items-center gap-1 px-3 py-1.5 text-sm text-muted-foreground print:hidden transition-colors hover:bg-hover hover:text-foreground"
        >
          <Plus className="h-4 w-4" /> {t('database.empty.addRow')}
        </button>
      </WhenEditable>
    </div>
  );
};

/** F-2 compatibility boundary: unknown layouts must never inherit table writes. */
const NewerClientRequiredView: React.FC<{type: unknown}> = ({type}) => (
  <div className="rounded-md border border-border" data-unsupported-database-view={String(type)}>
    <EmptyState
      title={t('database.table.newerRequired')}
      hint={t('database.table.updateHint')}
    />
  </div>
);

/** Render the active view's body for its layout type. */
export const ViewBody: React.FC<{db: UseDatabase; view: DbView; columns: DatabaseProperty[]; schema: DatabaseProperty[]; canEdit?: boolean; canManagePublication?: boolean; folds: Folds}> = ({
  db,
  view,
  columns,
  schema,
  folds,
  canEdit = true,
  canManagePublication = true,
}) => {
  const client = useData();
  const databaseId = db.database?.id ?? '';
  const getPublication = useCallback(async () => {
    if (!client.getDatabaseFormPublication || !databaseId) throw new Error('database form publication unavailable');
    return client.getDatabaseFormPublication(databaseId, view.id);
  }, [client, databaseId, view.id]);
  const publishForm = useCallback(async () => {
    if (!client.publishDatabaseForm || !databaseId) throw new Error('database form publication unavailable');
    return client.publishDatabaseForm(databaseId, view.id);
  }, [client, databaseId, view.id]);
  const revokeForm = useCallback(async () => {
    if (!client.revokeDatabaseForm || !databaseId) throw new Error('database form publication unavailable');
    return client.revokeDatabaseForm(databaseId, view.id);
  }, [client, databaseId, view.id]);
  if (!isDatabaseViewType(view.type)) return <NewerClientRequiredView type={view.type} />;

  // The dense date layouts only show property chips once the user opts in (picks
  // properties); the card layouts show the visible set by default.
  const explicitCols = explicitPropertyIds(view) ? columns : [];
  switch (view.type) {
  case 'list':
    return <ListView db={db} columns={columns} schema={schema} view={view} />;
  case 'gallery':
    return <GalleryView db={db} view={view} properties={columns} />;
  case 'board':
    return <BoardView key={view.id} db={db} view={view} properties={schema} cardProperties={columns} canEdit={canEdit} folds={folds} />;
  case 'calendar':
    return <CalendarView db={db} view={view} properties={schema} cardProperties={explicitCols} />;
  case 'timeline':
    return <TimelineView db={db} view={view} properties={schema} cardProperties={explicitCols} />;
  case 'map':
    return <MapView db={db} view={view} properties={schema} cardProperties={explicitCols} />;
  case 'graph':
    return <GraphView db={db} view={view} properties={schema} />;
  case 'form':
    return (
      <DatabaseForm
        key={view.id}
        view={view}
        properties={schema}
        canEdit={canEdit}
        canManagePublication={canManagePublication}
        onUpdateView={(patch) => db.updateView(view.id, patch)}
        onCreateProperty={(input, opts) => db.addPropertyForViewList(view.id, input, opts)}
        onAddOption={(propertyId, label) => db.addSelectOption(propertyId, label)}
        onSubmit={(fields, name) => db.submitFormRow(fields, name)}
        removedFieldNotice={db.removedFormFieldNotices[view.id]}
        onConsumeRemovedFieldNotice={() => db.consumeRemovedFormFieldNotice(view.id)}
        getPublication={client.getDatabaseFormPublication ? getPublication : undefined}
        onPublish={client.publishDatabaseForm ? publishForm : undefined}
        onRevoke={client.revokeDatabaseForm ? revokeForm : undefined}
      />
    );
  case 'bar':
    return <BarChartView db={db} view={view} properties={schema} />;
  case 'pie':
    return <PieChartView db={db} view={view} properties={schema} />;
  case 'table':
    return <TableView db={db} view={view} columns={columns} schema={schema} />;
  default:
    return <NewerClientRequiredView type={view.type} />;
  }
};

/** Quick-search box: filters the active view's rows across every column. */
const SearchBox: React.FC<{db: UseDatabase; inputRef?: React.Ref<HTMLInputElement>}> = ({db, inputRef}) => (
  // A label, because in a narrow toolbar the field is only its icon until it has focus.
  <label title={t('database.table.searchRows')} className="ob-compact flex items-center gap-1 rounded border border-transparent px-1.5 text-muted-foreground focus-within:border-border">
    <Search className="h-3.5 w-3.5 shrink-0" />
    <input
      ref={inputRef}
      value={db.search}
      onChange={(e) => db.setSearch(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') db.setSearch('');
      }}
      placeholder={t('command.search')}
      className={cn('w-36 bg-transparent py-1 text-xs outline-hidden placeholder:text-placeholder-foreground', TOOLBAR.searchInput)}
      aria-label={t('database.table.searchRows')}
    />
    {db.search && (
      <button onClick={() => db.setSearch('')} className="shrink-0 transition-colors hover:text-foreground" aria-label={t('database.empty.clearSearch')}>
        <X className="h-3 w-3" />
      </button>
    )}
  </label>
);

/**
 * A split "New ▾" control offering the database's row templates. Only rendered
 * when at least one template exists; the primary button still creates a blank
 * row, and the caret lists templates (and lets you delete them).
 */
const NewRowMenu: React.FC<{db: UseDatabase}> = ({db}) => {
  if (db.templates.length === 0) return null;
  return (
    <div className="flex items-center overflow-hidden rounded-md border border-border">
      <button
        onClick={() => void db.addRow()}
        className="ob-compact flex items-center gap-1 px-2 py-1 text-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
      >
        <Plus className="h-3.5 w-3.5" /> <span className={TOOLBAR.newLabel}>{t('database.board.add')}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            className="ob-compact flex items-center justify-center border-l border-border px-1 py-1 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
            aria-label={t('command.newFromTemplate')}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onClick={() => void db.addRow()}>
            <Plus className="mr-2 h-4 w-4" /> {t('database.table.blankRow')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {db.templates.map((template) => (
            <DropdownMenuItem
              key={template.id}
              onClick={() => void db.addRowFromTemplate(template.id)}
              onKeyDown={(e) => {
                if (e.key !== 'Delete' && e.key !== 'Backspace') return;
                e.preventDefault();
                e.stopPropagation();
                void db.deleteTemplate(template.id);
              }}
              className="group justify-between gap-2"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Save className="h-4 w-4 shrink-0" />
                <span className="truncate">{template.name}</span>
              </span>
              <MenuRowButton
                onClick={() => void db.deleteTemplate(template.id)}
                className={ROW_BUTTON_IN_LINE}
                aria-label={t('database.table.deleteTemplate', {name: template.name})}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </MenuRowButton>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};

/**
 * A view tab's own right-click menu. Keeping this nested trigger on the tab
 * prevents the database-level menu from resolving every action through the
 * active view when the pointer is actually over an inactive tab.
 */
export const ViewTabContextMenu: React.FC<{
  db: UseDatabase;
  view: DbView;
  onRename: () => void;
  children: React.ReactNode;
}> = ({db, view, onRename, children}) => {
  const {t} = useTranslation();
  const viewOnly = useReadOnlyHere();
  const canDeleteView = canDeleteDatabaseView(db.database?.schema.views ?? [], view.id);
  if (viewOnly) return <>{children}</>;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(e) => e.stopPropagation()}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className={MENU_WIDTH_MD}>
        <ContextMenuLabel className="text-xs font-medium text-muted-foreground">{view.name}</ContextMenuLabel>
        <ContextMenuItem onSelectAfterClose={onRename}>
          <Pencil className="mr-2 h-4 w-4" />
          {t('database.viewMenu.rename')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void db.duplicateView(view.id)}>
          <Copy className="mr-2 h-4 w-4" />
          {t('database.viewMenu.duplicate')}
        </ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Rows3 className="mr-2 h-4 w-4" />
            {t('database.viewMenu.changeType')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className={MENU_WIDTH_SM}>
            {VIEW_TYPES.filter(({value}) => value !== 'form' || canDeleteDatabaseView(db.database!.schema.views, view.id)).map(({value, label, Icon}) => (
              <ContextMenuItem
                key={value}
                onSelect={() => void db.updateView(view.id, viewTypePatch(value, view, db.database!.schema.properties))}
              >
                <Icon className="mr-2 h-4 w-4" />
                {label}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
        {canDeleteView && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem className={MENU_DESTRUCTIVE_CLASS} onSelect={() => void db.deleteView(view.id)}>
              <Trash2 className="mr-2 h-4 w-4" />
              {t('database.viewMenu.delete')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
};

/** Room for the menu that lists every view, and for the fade over the last one in sight. */
const VIEWS_MENU = 30;
const VIEWS_FADE = 20;

/** Whether a narrow toolbar cuts off some of its views, and any before the ones in sight.
 *  Keeps the open one in sight. */
function useCutViews(strip: React.RefObject<HTMLDivElement | null>, activeId: string, views: DbView[]): {cut: boolean; before: boolean} {
  const [cut, setCut] = useState(false);
  const [before, setBefore] = useState(false);
  useEffect(() => {
    const el = strip.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = (): void => setCut((was) => el.scrollWidth - (was ? VIEWS_FADE : 0) > el.clientWidth + (was ? VIEWS_MENU : 0));
    const scrolled = (): void => setBefore(el.scrollLeft > 1);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    el.addEventListener('scroll', scrolled, {passive: true});
    return () => {
      resize.disconnect();
      el.removeEventListener('scroll', scrolled);
    };
  }, [strip, activeId, views]);
  useEffect(() => {
    const el = strip.current;
    const tab = [...(el?.querySelectorAll<HTMLElement>('[data-view-tab]') ?? [])].find((t) => t.dataset.viewTab === activeId);
    if (!cut || !el || !tab) return;
    // Not scrollIntoView: that would scroll the page as well.
    const [box, at] = [el.getBoundingClientRect(), tab.getBoundingClientRect()];
    // Clear of both fades. With no room for that, its start counts.
    const [start, end] = [at.left - box.left - VIEWS_FADE, at.right - box.right + VIEWS_FADE];
    el.scrollLeft += Math.min(start, Math.max(0, end));
  }, [strip, activeId, cut]);
  return {cut, before};
}

/** Every view by name, for a toolbar too narrow to show them. */
const AllViewsMenu: React.FC<{db: UseDatabase; view: DbView}> = ({db, view}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <IconButton aria-label={t('database.toolbar.allViews')} title={t('database.toolbar.allViews')}>
        <ChevronDown className="h-4 w-4" />
      </IconButton>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className={MENU_WIDTH_SM}>
      <DropdownMenuRadioGroup value={view.id} onValueChange={(id) => db.setActiveViewId(id)}>
        {db.database!.schema.views.map((v) => <DropdownMenuRadioItem key={v.id} value={v.id}>{v.name}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
);

export const Toolbar: React.FC<{
  db: UseDatabase;
  view: DbView;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  onAddView: (type: DatabaseViewType) => void;
  chipEditor?: 'filter' | 'sort' | 'group' | null;
  onChipEditorChange?: (editor: 'filter' | 'sort' | 'group' | null) => void;
  searchRef?: React.Ref<HTMLInputElement>;
  folds?: Folds;
}> = ({
  db,
  view,
  renamingId,
  setRenamingId,
  onAddView,
  chipEditor,
  onChipEditorChange,
  searchRef,
  folds,
}) => {
  const viewOnly = useReadOnlyHere();
  const focusAfterRename = useRef<string | null>(null);
  const [dragView, setDragView] = useState<string | null>(null);
  const [overView, setOverView] = useState<string | null>(null);
  const rowAware = isDatabaseViewType(view.type) && view.type !== 'form';
  const strip = useRef<HTMLDivElement>(null);
  const {cut, before} = useCutViews(strip, view.id, db.database!.schema.views);
  return (
    <div
      className={cn('mb-2 flex items-center gap-2 overflow-x-auto print:hidden max-sm:ob-edge-fade-x max-sm:pr-5 sm:flex-wrap sm:justify-between sm:overflow-visible', TOOLBAR.bar)}
      data-database-toolbar
    >
      {/* Below `sm`, both clusters stay on one horizontally scrollable line so
          the toolbar stays compact instead of wrapping into three rows (62px).
          Wider windows measure the toolbar itself and give way in steps: see
          TOOLBAR. */}
      <div className={cn('flex shrink-0 items-center gap-0.5 sm:shrink sm:flex-wrap', TOOLBAR.views)}>
        <div ref={strip} className={cn(TOOLBAR.strip, cut && (before ? TOOLBAR.stripCutBoth : TOOLBAR.stripCut))}>
          {db.database!.schema.views.map((v) => {
            const Icon = viewIcon(v.type);
            const active = v.id === view.id;
            // Icons alone can't tell two views of one type apart, so those keep a name.
            const sharesIcon = db.database!.schema.views.some((other) => other.id !== v.id && other.type === v.type);
            if (renamingId === v.id) {
              return (
                <input
                  key={v.id}
                  autoFocus
                  defaultValue={v.name}
                  onBlur={(e) => {
                    void db.renameView(v.id, e.target.value);
                    setRenamingId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== 'Escape') return;
                    focusAfterRename.current = v.id;
                    if (e.key === 'Enter') e.currentTarget.blur();
                    else setRenamingId(null);
                  }}
                  className="w-24 rounded bg-accent px-2 py-1 text-sm outline-hidden"
                  aria-label={t('database.viewMenu.rename')}
                />
              );
            }
            return (
              <ViewTabContextMenu key={v.id} db={db} view={v} onRename={() => setRenamingId(v.id)}>
                <button
                  data-view-tab={v.id}
                  ref={(tab) => {
                    if (tab && focusAfterRename.current === v.id) {
                      focusAfterRename.current = null;
                      tab.focus({preventScroll: true});
                    }
                  }}
                  title={v.name}
                  draggable
                  onDoubleClick={() => { if (!viewOnly) setRenamingId(v.id); }}
                  onDragStart={() => setDragView(v.id)}
                  onDragEnd={() => {
                    setDragView(null);
                    setOverView(null);
                  }}
                  onDragOver={(e) => {
                    if (dragView && dragView !== v.id) {
                      e.preventDefault();
                      setOverView(v.id);
                    }
                  }}
                  onDrop={() => {
                    if (dragView && dragView !== v.id) void db.reorderView(dragView, v.id);
                    setDragView(null);
                    setOverView(null);
                  }}
                  onClick={() => db.setActiveViewId(v.id)}
                  className={cn(
                    'ob-compact flex items-center gap-1 rounded px-2 py-1 text-sm font-medium transition-colors',
                    active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-hover hover:text-foreground',
                    dragView === v.id && 'opacity-40',
                    overView === v.id && dragView !== v.id && 'ring-1 ring-brand/50',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className={sharesIcon ? TOOLBAR.sharedLabel : active ? TOOLBAR.activeLabel : TOOLBAR.label}>{v.name}</span>
                </button>
              </ViewTabContextMenu>
            );
          })}
        </div>
        {cut && <AllViewsMenu db={db} view={view} />}
        <WhenEditable><AddViewMenu onAdd={onAddView} /></WhenEditable>
      </div>
      <div className={cn('flex shrink-0 items-center gap-1 sm:ml-auto', TOOLBAR.tools)}>
        {rowAware && (
          <>
            {!viewOnly && <NewRowMenu db={db} />}
            <SearchBox db={db} inputRef={searchRef} />
          </>
        )}
        {/* These are saved with the view, for everyone. */}
        {rowAware && !viewOnly && (
          <>
            <FilterMenu
              database={db.database!}
              view={view}
              onChange={(patch) => void db.updateView(view.id, patch)}
              open={chipEditor === undefined ? undefined : chipEditor === 'filter'}
              onOpenChange={onChipEditorChange ? (open) => onChipEditorChange(open ? 'filter' : null) : undefined}
            />
            <SortMenu
              database={db.database!}
              view={view}
              onChange={(patch) => void db.updateView(view.id, patch)}
              open={chipEditor === undefined ? undefined : chipEditor === 'sort'}
              onOpenChange={onChipEditorChange ? (open) => onChipEditorChange(open ? 'sort' : null) : undefined}
            />
            {/* View options has both of these, so they can fold away. */}
            <span className={TOOLBAR.fold}>
              <GroupMenu
                db={db}
                view={view}
                open={chipEditor === undefined ? undefined : chipEditor === 'group'}
                onOpenChange={onChipEditorChange ? (open) => onChipEditorChange(open ? 'group' : null) : undefined}
              />
              <FieldsMenu db={db} view={view} />
            </span>
          </>
        )}
        {!viewOnly && <ViewOptionsMenu db={db} view={view} folds={folds} />}
        {rowAware && (
          <span className={cn('px-1 text-xs text-muted-foreground', TOOLBAR.count)}>
            {db.visibleRows.length === db.rows.length
              ? t(db.visibleRows.length === 1 ? 'database.table.oneRow' : 'database.table.rows', {count: db.visibleRows.length})
              : t('database.table.visibleRows', {count: db.visibleRows.length, total: db.rows.length})}
          </span>
        )}
      </div>
    </div>
  );
};

/**
 * The database section: a collection of row pages presented through the active
 * view (table, board, gallery, calendar, timeline, dependency graph, list, or a
 * bar/pie chart), with live `expr` + `formula` columns, dependencies,
 * drag-to-reschedule timelines, manual row ordering, inline editing, filtering,
 * sorting, search, configurable views, and add/remove/edit of properties. Used
 * both beneath a host page's own content (a full-page database) and embedded
 * inline via the database block.
 */
/**
 * Right-click actions for the database *as a whole* — view operations and a new
 * row — so the database chrome (toolbar, empty space, the section itself) opens
 * a database menu ("Rename view") instead of falling through to the page menu
 * ("Rename page"). Cell/column/row right-clicks still hit their own nested menus.
 */
const DatabaseContextMenu: React.FC<{
  db: UseDatabase;
  onRenameView: () => void;
  onConfigureExpiry: () => void;
  onAddView: (type: DatabaseViewType) => void;
  children: React.ReactNode;
}> = ({db, onRenameView, onConfigureExpiry, onAddView, children}) => {
  const {t} = useTranslation();
  const view = db.activeView!;
  const canDeleteView = canDeleteDatabaseView(db.database?.schema.views ?? [], view.id);
  const rowAware = isDatabaseViewType(view.type) && view.type !== 'form';
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className={MENU_WIDTH_MD}>
        <ContextMenuLabel className="text-xs font-medium text-muted-foreground">{view.name}</ContextMenuLabel>
        <WhenEditable>
          <ContextMenuItem onSelectAfterClose={onRenameView}>
            <Pencil className="mr-2 h-4 w-4" />
            {t('database.viewMenu.rename')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void db.duplicateView(view.id)}>
            <Copy className="mr-2 h-4 w-4" />
            {t('database.viewMenu.duplicate')}
          </ContextMenuItem>
          {canDeleteView && (
            <ContextMenuItem className={MENU_DESTRUCTIVE_CLASS} onSelect={() => void db.deleteView(view.id)}>
              <Trash2 className="mr-2 h-4 w-4" />
              {t('database.viewMenu.delete')}
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <Plus className="mr-2 h-4 w-4" />
              {t('database.options.addView')}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className={MENU_WIDTH_SM}>
              {VIEW_TYPES.map(({value, label, Icon}) => (
                <ContextMenuItem key={value} onSelect={() => onAddView(value)}>
                  <Icon className="mr-2 h-4 w-4" />
                  {label}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        </WhenEditable>
        {rowAware && (
          <>
            <WhenEditable>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => void db.addRow()}>
                <Rows3 className="mr-2 h-4 w-4" />
                {t('database.empty.addRow')}
              </ContextMenuItem>
              <ContextMenuSeparator />
            </WhenEditable>
            {/* CSV lives here (data-level, whole-database actions) rather than in
                the per-view View options popover. Export honours the active view's
                filters/sorts/search (visibleRows), matching what's on screen. */}
            <ContextMenuItem
              onSelect={() =>
                downloadText(
                  `${safeFilename(view.name, 'database')}.csv`,
                  rowsToCsv(db.visibleRows, db.database!.schema.properties, db.rollupProperties, db.rollupRows),
                  'text/csv',
                )
              }
            >
              <Download className="mr-2 h-4 w-4" />
              {t('database.table.exportCsv')}
            </ContextMenuItem>
            <WhenEditable>
              <ContextMenuItem onSelect={() => importCsvFile(db.importCsv)}>
                <Upload className="mr-2 h-4 w-4" />
                {t('database.table.importCsv')}
              </ContextMenuItem>
            </WhenEditable>
          </>
        )}
        <WhenEditable>
          <ContextMenuSeparator />
          <ContextMenuItem onSelectAfterClose={onConfigureExpiry}>
            <CalendarClock className="mr-2 h-4 w-4" />
            {t('database.table.expiryMenu')}
          </ContextMenuItem>
        </WhenEditable>
      </ContextMenuContent>
    </ContextMenu>
  );
};

/**
 * DB-level auto-expiry (TTL) settings: toggle it on, choose how old a row must be
 * (in days) and which timestamp its age is measured from (created / last-edited /
 * one of the database's own date columns) before it is moved to the trash. The
 * expired rows are soft-deleted (restorable), never hard-removed. Disabled by
 * default. Persists via {@link UseDatabase.saveSchema} → `updateDatabase`.
 */
const AutoExpiryForm: React.FC<{db: UseDatabase; onClose: () => void}> = ({db, onClose}) => {
  const {t} = useTranslation();
  const schema = db.database!.schema;
  const current = schema.autoExpiry;
  // Only `date` columns get their own basis option. A `created_time` column would
  // resolve to the row's created time (see resolveAutoExpiry) — identical to the
  // built-in "Created time" option below — so we suppress it to avoid a duplicate.
  const dateProps = schema.properties.filter((p) => p.type === 'date');
  const [enabled, setEnabled] = useState(!!current?.enabled);
  const [days, setDays] = useState(current?.days != null && current.days >= 1 ? String(current.days) : '30');
  const [basis, setBasis] = useState<string>(current?.basis ?? 'created');
  const [saving, setSaving] = useState(false);

  const save = async (): Promise<void> => {
    setSaving(true);
    const parsedDays = Math.max(1, Math.floor(Number(days)) || 1);
    try {
      await db.saveSchema({...schema, autoExpiry: {enabled, days: parsedDays, basis}});
      onClose();
    } catch {
      // Keep the dialog open + usable; never strand it with both buttons disabled.
      showToast({message: t('database.autoExpiry.saveError')});
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('database.table.expiryTitle')}</DialogTitle>
        <DialogDescription>
          {t('database.table.expiryHint')}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-4">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="auto-expiry-enabled">{t('database.table.enableExpiry')}</Label>
          <Switch
            id="auto-expiry-enabled"
            checked={enabled}
            onCheckedChange={setEnabled}
            aria-label={t('database.table.enableExpiry')}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="auto-expiry-days">{t('database.table.expiryDays')}</Label>
          <Input
            id="auto-expiry-days"
            inputSize="sm"
            type="number"
            min={1}
            step={1}
            value={days}
            disabled={!enabled}
            onChange={(e) => setDays(e.target.value)}
            aria-label={t('database.table.expiryDaysLabel')}
            className="w-24"
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="auto-expiry-basis">{t('database.table.measureFrom')}</Label>
          <Select
            id="auto-expiry-basis"
            value={basis}
            disabled={!enabled}
            onChange={(e) => setBasis(e.target.value)}
            aria-label={t('database.table.measureFrom')}
            wrapperClassName="w-48"
          >
            <option value="created">{t('database.options.createdTime')}</option>
            <option value="lastEdited">{t('database.table.lastEdited')}</option>
            {dateProps.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose} disabled={saving}>
          {t('common.cancel')}
        </Button>
        <Button onClick={() => void save()} disabled={saving}>
          {t('common.save')}
        </Button>
      </DialogFooter>
    </>
  );
};

const AutoExpiryDialog: React.FC<{db: UseDatabase; open: boolean; onOpenChange: (open: boolean) => void}> = ({
  db,
  open,
  onOpenChange,
}) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent size="sm" onOpenAutoFocus={focusPanelOnTouch}>
      {/* Keyed so the form re-seeds from the persisted schema every time it opens. */}
      {open && <AutoExpiryForm key={db.database?.id ?? 'db'} db={db} onClose={() => onOpenChange(false)} />}
    </DialogContent>
  </Dialog>
);

/**
 * Honour a one-shot `?row=`/`?group=` deep link: once this database's host page
 * is the primary page and its rows have loaded, scroll the targeted row/group
 * header into view and briefly highlight it, then consume the anchor so it fires
 * exactly once. Only the page-level database (not an inline embed, and only when
 * it owns the primary page) claims the anchor — the link addressed THIS page.
 *
 * Best-effort: a row filtered out of the active view, or a group header for a
 * grouping the view no longer uses, simply won't be found — the anchor is cleared
 * anyway (after a few frames' grace for async layout) so it never re-fires.
 */
function useDatabaseAnchor(
  pageId: string,
  inline: boolean | undefined,
  loading: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
): void {
  const {rowAnchor, groupAnchor, clearRowAnchor, clearGroupAnchor, primaryPageId} = useNavigation();
  useEffect(() => {
    if (inline || pageId !== primaryPageId || loading) return;
    const target = rowAnchor
      ? {attr: 'data-row-anchor', value: rowAnchor, clear: clearRowAnchor}
      : groupAnchor
        ? {attr: 'data-group-anchor', value: groupAnchor, clear: clearGroupAnchor}
        : null;
    if (!target) return;
    // Escape the value for an attribute-equals selector (row ids are safe, but a
    // group key can be an arbitrary cell value — including newlines or other chars
    // that a hand-rolled quote/backslash escape would leave CSS-invalid, throwing
    // SyntaxError in the rAF loop and leaving the anchor stuck). CSS.escape covers
    // the full grammar; fall back to a manual escape where it's unavailable.
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(target.value)
        : target.value.replace(/["\\]/g, '\\$&');
    const selector = `[${target.attr}="${escaped}"]`;
    let tries = 0;
    let raf = 0;
    let timer = 0;
    const attempt = (): void => {
      // Scope to this pane's subtree so a database open in both split panes
      // resolves to *this* copy, not whichever the global query hits first.
      const root: ParentNode = containerRef.current ?? document;
      let el: Element | null;
      try {
        el = root.querySelector(selector);
      } catch {
        // A selector we still couldn't make valid: clear so it doesn't re-fire.
        target.clear();
        return;
      }
      if (el) {
        const reduce =
          typeof window !== 'undefined' &&
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({behavior: reduce ? 'auto' : 'smooth', block: 'center'});
        el.classList.add('ob-anchor-flash');
        timer = window.setTimeout(() => el.classList.remove('ob-anchor-flash'), 1800);
        target.clear();
        return;
      }
      // Give async layouts (board columns, timeline bands) a few frames to render
      // before giving up; then clear so a missing target doesn't re-fire forever.
      if (++tries > 20) {
        target.clear();
        return;
      }
      raf = requestAnimationFrame(attempt);
    };
    raf = requestAnimationFrame(attempt);
    return () => {
      cancelAnimationFrame(raf);
      if (timer) clearTimeout(timer);
    };
  }, [rowAnchor, groupAnchor, clearRowAnchor, clearGroupAnchor, pageId, primaryPageId, inline, loading, containerRef]);
}

export const DatabaseView: React.FC<{pageId: string; databaseIdHint?: string | null; inline?: boolean}> = ({
  pageId,
  databaseIdHint,
  inline,
}) => {
  const canEdit = usePageAccess(pageId).access === 'yes';
  const viewOnly = !canEdit;
  const canManagePublication = useSharingCapability().canManage;
  // A page-level database (the `?page='d host, not an inline embed) mirrors its
  // active view into the URL (`?view=`); the hook further gates on this being
  // the primary pane, so a split-pane database never fights for the param.
  const db = useDatabase(pageId, databaseIdHint, {syncViewToUrl: !inline});
  const anchorRootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useDatabaseAnchor(pageId, inline, db.loading, anchorRootRef);
  const [renamingViewId, setRenamingViewId] = useState<string | null>(null);
  const [chipEditor, setChipEditor] = useState<'filter' | 'sort' | 'group' | null>(null);
  const [expiryOpen, setExpiryOpen] = useState(false);
  const folds = useFolds();
  // Add a view. When its layout still needs a property picked (fresh DB with no
  // date/location/dependency/group-by column), the in-body ViewSetupCard offers
  // the one-click fix — no need to pop View options open over it.
  const addView = (type: DatabaseViewType): void => {
    void db.addView(type);
  };
  if (!db.database || !db.activeView) return null;

  const schema = db.database.schema.properties;
  const view = db.activeView;
  const rowAware = isDatabaseViewType(view.type) && view.type !== 'form';
  const columns = visibleProperties(schema, view);

  return (
    <ReadOnlyHere.Provider value={viewOnly}>
      {/* Portaled — kept OUTSIDE the context-menu trigger, whose `asChild` demands
          a single child (a second child throws React.Children.only). */}
      <AutoExpiryDialog db={db} open={expiryOpen} onOpenChange={setExpiryOpen} />
      <DatabaseContextMenu
        db={db}
        onRenameView={() => setRenamingViewId(view.id)}
        onConfigureExpiry={() => setExpiryOpen(true)}
        onAddView={addView}
      >
        <div
          ref={anchorRootRef}
          className={cn(inline ? undefined : 'mt-1')}
          // Dragging moves rows, columns, cards and views: all of it is a change.
          onDragStartCapture={viewOnly ? (e) => { e.preventDefault(); e.stopPropagation(); } : undefined}
        >
          {inline && (
            <input
              defaultValue={db.database.name ?? ''}
              data-cell=""
              readOnly={viewOnly}
              onBlur={(e) => e.target.value !== (db.database?.name ?? '') && void db.renameDatabase(e.target.value)}
              placeholder={t('database.table.untitled')}
              className="ob-db-title mb-2 w-full bg-transparent text-base font-semibold outline-hidden placeholder:text-placeholder-foreground"
            />
          )}
          <Toolbar
            db={db}
            view={view}
            renamingId={renamingViewId}
            setRenamingId={setRenamingViewId}
            onAddView={addView}
            chipEditor={chipEditor}
            onChipEditorChange={setChipEditor}
            searchRef={searchRef}
            folds={folds}
          />
          {rowAware && (
            <>
              <div className={cn('flex flex-wrap items-center gap-x-3 print:hidden', UNDER_TOOLBAR.bar)}>
                <FilterChips db={db} view={view} onEdit={() => setChipEditor('filter')} />
                <SortChips db={db} view={view} onEdit={() => setChipEditor('sort')} />
                <GroupChips db={db} view={view} onEdit={() => setChipEditor('group')} />
              </div>
              <MetricsBar db={db} view={view} />
            </>
          )}
          <DatabaseRecovery db={db} canEdit={canEdit} searchRef={searchRef}>
            <ViewBody
              db={db}
              view={view}
              columns={columns}
              schema={schema}
              folds={folds}
              canEdit={canEdit}
              canManagePublication={canManagePublication}
            />
          </DatabaseRecovery>
        </div>
      </DatabaseContextMenu>
    </ReadOnlyHere.Provider>
  );
};

export default DatabaseView;
