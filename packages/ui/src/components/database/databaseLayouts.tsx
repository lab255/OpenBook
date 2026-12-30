import React, {useEffect, useState} from 'react';
import {inputVariants} from '@/components/ui/input';
import {Select} from '@/components/ui/select';
import {ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, GripVertical, Palette, PanelRightOpen, Pencil, Plus, Trash2} from 'lucide-react';
import {
  applyView,
  dateEnd,
  dateStart,
  coverImageUrl,
  groupRowsBy,
  ICON_PROPERTY_ID,
  PARENT_GROUP_ID,
  parseDay,
  rowMatchesCondition,
  SELECT_COLORS,
  summarizeColumn,
  TITLE_PROPERTY_ID,
  type DatabaseProperty,
  type DatabaseRow,
  type DatabaseSelectOption,
  type DatabaseView as DbView,
  type RowGroup,
  type SummaryType,
} from '@book.dev/sdk';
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
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {IconButton} from '@/components/ui/icon-button';
import {MENU_DESTRUCTIVE_CLASS, MENU_WIDTH_MD} from '@/components/ui/menu-components';
import {WhenEditable} from '@/components/WhenEditable';
import {useReadOnlyHere} from '@/lib/readOnlyHere';
import {cn} from '@/lib/utils';
import {useFolds, useOpenInPrint, usePrintOnly, type Folds} from '@/lib/printing';
import {BOARD_SCROLL, UNDER_TOOLBAR} from '@/screens/page-app-classes';
import {chipBgVar} from '@/lib/dataColorVars';
import {hydratePageIcons, readPageIcon, subscribePageIcon} from '@/lib/pageIcon';
import {PageIcon} from '@/components/PageIcon';
import {pageLinks, subscribePageLinks} from '@/lib/pageLinks';
import {useData} from '@/data';
import {getLocale, t} from '@/i18n';
import {useNavigation} from '@/providers';
import type {UseDatabase} from './useDatabase';
import {RowMenuItems} from './databaseMenuItems';
import {cellValue, formatCellValue, SelectChip} from './databaseCells';
import {dotStyle, swatchColor} from './databaseColors';
import {APP_SWATCH} from '@/components/ui/menu-app-classes';
import {RowHoverCard} from './DatabaseCard';
import {ViewSetupCard} from './ViewSetupCard';
import {DatabaseEmpty, GroupedEmpty} from './databaseEmpty';

// ── Group headings ───────────────────────────────────────────────────────────
// A group's key is a page id when grouping by **parent item** or by a **relation**
// (otherwise it's a select-option id or a plain value). For those the header shows
// the linked page's emoji + title, resolved live through the icon cache and the
// page-link bridge (see {@link useRelationGroupTitles}), like a sub-page mention.

const GROUP_SENTINELS = new Set(['__none__', '__all__']);

/** True when a group's key identifies a page (parent-item or relation grouping). */
const isPageGroup = (group: RowGroup, prop: DatabaseProperty | undefined, groupByParent: boolean): boolean =>
  !GROUP_SENTINELS.has(group.key) && (groupByParent || prop?.type === 'relation');

/** The emoji to render beside a group's label, or `null` (non-page groups). */
export const groupGlyph = (group: RowGroup, prop: DatabaseProperty | undefined, groupByParent: boolean): string | null =>
  isPageGroup(group, prop, groupByParent) ? readPageIcon(group.key) : null;

/** A group's display label — the linked page's title for relation groups (whose
 *  SDK label is the raw page id), otherwise the group's own label (parent-item
 *  groups already carry the row name). */
export const groupHeading = (group: RowGroup, prop: DatabaseProperty | undefined): string =>
  group.key === '__all__' ? t('database.board.all')
    : group.key === '__none__' ? t(group.label === 'No parent' ? 'database.board.noParent' : 'database.board.empty')
      : prop?.type === 'relation' ? pageLinks.label(group.key) : group.label;

/** Whether a view folds its empty groups. A board doesn't unless asked to: its empty
 *  columns are where the first cards go. */
export const foldsEmptyGroups = (view: DbView): boolean => view.collapseEmptyGroups ?? view.type !== 'board';

/**
 * Whether a group reads as collapsed. Empty groups fold if the view says so (see
 * {@link foldsEmptyGroups}); the `collapsed` Set stores
 * *deviations* from that default, so a user can still fold a populated group or
 * unfold an empty one with the same toggle.
 */
export const groupCollapsed = (group: RowGroup, collapsed: Set<string>, collapseEmpty: boolean): boolean =>
  collapsed.has(group.key) !== (collapseEmpty && group.rows.length === 0);

/** The collapsed-Set membership that makes every group display as `collapse`
 *  (used by the board/table "Collapse all" / "Expand all" toggles). */
export const setAllGroupsCollapsed = (groups: RowGroup[], collapse: boolean, collapseEmpty: boolean): Set<string> =>
  new Set(groups.filter((g) => collapse !== (collapseEmpty && g.rows.length === 0)).map((g) => g.key));

/**
 * Register the titles + icons of relation group properties' target rows so the
 * group headers resolve to page titles/icons (mirrors the relation cell). A no-op
 * unless a passed property is a relation with a target database; safe to pass the
 * primary and sub-group properties together.
 */
export function useRelationGroupTitles(...props: Array<DatabaseProperty | undefined>): void {
  const client = useData();
  const {setPageHint} = useNavigation();
  const [, bump] = React.useReducer((x: number) => x + 1, 0);
  React.useEffect(() => {
    const offLinks = subscribePageLinks(bump);
    const offIcon = subscribePageIcon(bump);
    return () => {
      offLinks();
      offIcon();
    };
  }, []);
  // A stable key for the set of target databases, so the load runs once per change.
  const targets = props
    .filter((p): p is DatabaseProperty => p?.type === 'relation' && !!p.relationDatabaseId)
    .map((p) => p.relationDatabaseId!)
    .join(',');
  React.useEffect(() => {
    if (!targets) return;
    let alive = true;
    for (const dbId of targets.split(',')) {
      void client
        .listRows(dbId)
        .then((rows) => {
          if (!alive) return;
          rows.forEach((r) => setPageHint(r.id, r.name?.trim() || t('common.untitled')));
          hydratePageIcons(rows.map((r) => ({id: r.id, icon: (r.properties[ICON_PROPERTY_ID] as string | undefined) ?? null})));
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [targets, client, setPageHint]);
}

/**
 * Compact, read-only chips summarising a row's property values. Shared by the
 * list, gallery, and board layouts so a row reads the same wherever it appears.
 * `resolveProperties` is the full set derived values resolve against (pass
 * `db.rollupProperties` so a rollup finds its relation/target even when those
 * columns aren't shown as chips); `pending` suppresses cross-database rollup
 * chips until their foreign rows load (no 0-flash).
 */
export const RowChips: React.FC<{
  row: DatabaseRow;
  properties: DatabaseProperty[];
  rows?: DatabaseRow[];
  resolveProperties?: DatabaseProperty[];
  pending?: ReadonlySet<string>;
  labelled?: boolean;
}> = ({
  row,
  properties,
  rows,
  resolveProperties,
  pending,
  labelled,
}) => (
  <div className="flex min-w-0 flex-wrap items-center gap-1">
    {properties.map((property) => {
      if (property.type === 'rollup' && pending?.has(property.id)) return null;
      const value = cellValue(row, property, resolveProperties ?? properties, rows);
      if (property.type === 'select' || property.type === 'status') {
        const option = property.options?.find((o) => o.id === value);
        return option ? <SelectChip key={property.id} option={option} pill={property.type === 'status'} title={property.name} /> : null;
      }
      if (property.type === 'multi_select') {
        const ids = Array.isArray(value) ? (value as string[]) : [];
        const opts = (property.options ?? []).filter((o) => ids.includes(o.id));
        return opts.length ? (
          <span key={property.id} title={property.name} className="flex flex-wrap items-center gap-1">
            {opts.map((o) => (
              <SelectChip key={o.id} option={o} />
            ))}
          </span>
        ) : null;
      }
      if (property.type === 'relation' || property.type === 'dependency') {
        const ids = Array.isArray(value) ? (value as string[]) : [];
        if (ids.length === 0) return null;
        return (
          <span key={property.id} className="flex flex-wrap items-center gap-1">
            {ids.map((id) => (
              <RowHoverCard key={id} rowId={id}>
                <span title={property.name} className="truncate rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  {pageLinks.label(id)}
                </span>
              </RowHoverCard>
            ))}
          </span>
        );
      }
      const text = formatCellValue(property, value);
      if (!text) return null;
      return (
        <span key={property.id} title={property.name} className="truncate rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
          {labelled ? `${property.name}: ${text}` : property.type === 'checkbox' && value ? `✓ ${property.name}` : text}
        </span>
      );
    })}
  </div>
);

/** The card-edge tint for a row from a `select`/`status` colour property, or undefined. */
export function cardAccent(row: DatabaseRow, colorProperty: DatabaseProperty | undefined): string | undefined {
  if (!colorProperty || (colorProperty.type !== 'select' && colorProperty.type !== 'status')) return undefined;
  const optId = row.properties[colorProperty.id];
  const color = colorProperty.options?.find((o) => o.id === optId)?.color;
  return color ? swatchColor(color) : undefined;
}

/**
 * The row/card edge tint for a row under a view's conditional formatting: the
 * first matching {@link ColorRule}'s colour, else the `cardColorPropertyId`
 * select-option colour. The single source of row colouring across every layout.
 */
export function rowColor(row: DatabaseRow, view: DbView, properties: DatabaseProperty[], rows?: DatabaseRow[]): string | undefined {
  for (const rule of view.colorRules ?? []) {
    if (rowMatchesCondition(row, rule, properties, rows)) return swatchColor(rule.color) ?? rule.color;
  }
  return view.cardColorPropertyId ? cardAccent(row, properties.find((p) => p.id === view.cardColorPropertyId)) : undefined;
}

/**
 * Right-click any card (board / gallery) for the same quick row actions as the
 * table — open (in the split, a new tab, or a new window), copy a link to the
 * row, insert below, duplicate, delete — without opening the row first. A row is
 * a page, so the open targets and the copied link mirror the page menus exactly
 * ({@link PageMenuItems}); `openRowIn` seeds the title hint so a freshly opened
 * surface shows the row's name at once.
 */
export const RowContextMenu: React.FC<{db: UseDatabase; rowId: string; children: React.ReactNode}> = ({db, rowId, children}) => (
  <ContextMenu>
    {/* `data-row-anchor` marks the row's DOM node so a copied row link
        (`?page=<hostDb>&row=<id>`) can scroll to + flash it on load. asChild
        forwards the attribute onto the wrapped card/row element (Radix Slot). */}
    <ContextMenuTrigger asChild data-row-anchor={rowId}>
      {children}
    </ContextMenuTrigger>
    <ContextMenuContent className={MENU_WIDTH_MD}>
      {/* The shared row item list — the same items as the table's cell
          right-click and the row `⋯` dropdown (TBL-9, single source). */}
      <RowMenuItems db={db} rowId={rowId} menu="context" />
    </ContextMenuContent>
  </ContextMenu>
);

/** The in-menu rename field: an input pre-filled with the group's label, committing
 *  on Enter/blur and cancelling on Escape (a `done` latch prevents the unmount blur
 *  from double-firing after Enter/Escape). Lives in the menu content so no dialog is
 *  needed; `onKeyDown` stop-propagation keeps the menu's typeahead from stealing keys. */
const GroupRenameField: React.FC<{initial: string; onCommit: (value: string) => void; onCancel: () => void}> = ({
  initial,
  onCommit,
  onCancel,
}) => {
  const done = React.useRef(false);
  const finish = (commit: boolean, value: string): void => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(value);
    else onCancel();
  };
  return (
    <div className="p-1" onKeyDown={(e) => e.stopPropagation()}>
      {/* The stronger tier remains AA on the accent fill, and therefore on its 40% composite. */}
      <input
        autoFocus
        defaultValue={initial}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish(true, e.currentTarget.value);
          else if (e.key === 'Escape') finish(false, '');
        }}
        onBlur={(e) => finish(true, e.target.value)}
        onClick={(e) => e.stopPropagation()}
        placeholder={t('database.board.name')}
        aria-label={t('database.board.rename')}
        className="w-full rounded-sm bg-accent/40 px-1.5 py-1 text-sm outline-hidden placeholder:text-muted-foreground-strong"
      />
    </div>
  );
};

/**
 * Right-click a **group header** — in any grouped layout (table sections, board
 * columns & swimlanes, list, gallery, timeline bands) — for group-scoped actions:
 * rename the group, recolour it, collapse/expand it (or every group), and delete
 * it. Without this, a group-header right-click bubbled up to the database-level
 * menu ("Rename view"), so there was no way to act on the group itself (CM-1).
 *
 * `stopPropagation` on the trigger keeps a group right-click from ALSO opening the
 * surrounding {@link DatabaseContextMenu}. Rename/recolour/delete apply to a
 * `select`/`status` **option** group (mutating the option) or — rename only — a
 * parent-item/relation **page** group (renaming the linked page). The "No value"
 * and ungrouped sentinels aren't editable, so those actions disable.
 */
export const GroupContextMenu: React.FC<{
  db: UseDatabase;
  group: RowGroup;
  /** The group-by property (undefined when grouping by parent item). */
  prop: DatabaseProperty | undefined;
  groupByParent: boolean;
  /** Whether this group currently reads as collapsed (drives the toggle label). */
  collapsed: boolean;
  onToggle: () => void;
  onCollapseAll: () => void;
  onExpandAll: () => void;
  children: React.ReactNode;
}> = ({db, group, prop, groupByParent, collapsed, onToggle, onCollapseAll, onExpandAll, children}) => {
  const {renamePage} = useNavigation();
  const [renaming, setRenaming] = useState(false);

  const sentinel = GROUP_SENTINELS.has(group.key);
  const isOptionGroup = !sentinel && (prop?.type === 'select' || prop?.type === 'status');
  const isPage = isPageGroup(group, prop, groupByParent);
  const option = isOptionGroup ? prop?.options?.find((o) => o.id === group.key) : undefined;
  const canRename = isOptionGroup || isPage;

  // ContextMenuPrimitive.Root is uncontrolled (no `open` prop — it opens at the
  // pointer on right-click), so we dismiss it by dispatching Escape, which the
  // open menu's DismissableLayer catches on document. Used to close after an
  // in-menu rename commit / colour pick, which aren't menu-item selects.
  const dismiss = (): void => {
    if (typeof document !== 'undefined') document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}));
  };

  const patchOption = (patch: Partial<DatabaseSelectOption>): void => {
    if (!prop) return;
    void db.updateProperty(prop.id, {options: (prop.options ?? []).map((o) => (o.id === group.key ? {...o, ...patch} : o))});
  };
  const commitRename = (value: string): void => {
    setRenaming(false);
    dismiss();
    const name = value.trim();
    if (!name) return;
    if (isOptionGroup) patchOption({label: name});
    else if (isPage) void renamePage(group.key, name);
  };
  const deleteGroup = (): void => {
    if (!prop) return;
    void db.updateProperty(prop.id, {options: (prop.options ?? []).filter((o) => o.id !== group.key)});
  };

  return (
    <ContextMenu onOpenChange={(next) => !next && setRenaming(false)}>
      {/* stopPropagation so a group right-click doesn't also bubble to the DB-level menu.
          `data-group-anchor` marks the header so a copied group link
          (`?page=<hostDb>&group=<key>`) can scroll to + flash it on load. */}
      <ContextMenuTrigger asChild onContextMenu={(e) => e.stopPropagation()} data-group-anchor={group.key}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className={MENU_WIDTH_MD}>
        {renaming ? (
          <GroupRenameField
            initial={option?.label ?? groupHeading(group, prop)}
            onCommit={commitRename}
            onCancel={() => {
              setRenaming(false);
              dismiss();
            }}
          />
        ) : (
          <>
            <ContextMenuLabel className="truncate text-xs font-medium text-muted-foreground">
              {groupHeading(group, prop) || t('database.board.empty')}
            </ContextMenuLabel>
            <WhenEditable>
              <ContextMenuItem
                disabled={!canRename}
                // A page group's "rename" reaches the linked page app-wide, so name
                // the action + its scope; the sentinel groups say why they're inert.
                title={!canRename ? t('database.board.renameHint') : isPage ? t('database.board.pageHint') : undefined}
                onSelect={(e) => {
                  e.preventDefault();
                  setRenaming(true);
                }}
              >
                <Pencil className="mr-2 h-3.5 w-3.5" /> {isPage ? t('database.board.renamePage') : t('database.board.rename')}
              </ContextMenuItem>
              <ContextMenuSub>
                <ContextMenuSubTrigger
                  disabled={!isOptionGroup}
                  title={isOptionGroup ? undefined : isPage ? t('database.board.noColour') : t('database.board.colourHint')}
                >
                  <Palette className="mr-2 h-3.5 w-3.5" /> {t('database.board.colour')}
                </ContextMenuSubTrigger>
                <ContextMenuSubContent className="p-2">
                  {/* Swatches are ContextMenuItems (not raw buttons) so Radix's
                    roving tabindex collects them and arrow keys + Enter reach
                    every colour; the round swatch look overrides the item padding. */}
                  <div className="grid grid-cols-5 gap-1.5">
                    {SELECT_COLORS.map((c) => (
                      <ContextMenuItem
                        key={c}
                        onSelect={() => patchOption({color: c})}
                        aria-label={t(`menu.colour.${c}`)}
                        title={t(`menu.colour.${c}`)}
                        className={cn(
                          'h-5 w-5 justify-center rounded-full border border-foreground/10 p-0 transition-shadow hover:ring-2 hover:ring-foreground/30 hover:ring-offset-1 focus:ring-2 focus:ring-foreground/30 focus:ring-offset-1 dark:border-foreground/20',
                          !__OB_SAFE_EXPORT_VIEWER__ && APP_SWATCH,
                          (option?.color ?? 'gray') === c && 'ring-2 ring-foreground/50 ring-offset-1',
                        )}
                        style={{backgroundColor: swatchColor(c)}}
                      />
                    ))}
                  </div>
                </ContextMenuSubContent>
              </ContextMenuSub>
              <ContextMenuSeparator />
            </WhenEditable>
            <ContextMenuItem onSelect={onToggle}>
              <ChevronRight className={cn('mr-2 h-3.5 w-3.5 transition-transform', !collapsed && 'rotate-90')} />
              {collapsed ? t('database.board.expand') : t('database.board.collapse')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={onCollapseAll}>
              <ChevronsDownUp className="mr-2 h-3.5 w-3.5" /> {t('database.board.collapseAll')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={onExpandAll}>
              <ChevronsUpDown className="mr-2 h-3.5 w-3.5" /> {t('database.board.expandAll')}
            </ContextMenuItem>
            {/* Copy link (COPYLINK-AUDIT): dropped from the group header — a link
                to a swimlane/section is niche noise. Copy link stays on the row
                (contextual, per-page) and the page cluster; the group deep-link
                anchor (`groupLinkUrl`) is still honoured on load. */}
            {isOptionGroup && (
              <WhenEditable>
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={deleteGroup} className={MENU_DESTRUCTIVE_CLASS}>
                  <Trash2 className="mr-2 h-3.5 w-3.5" /> {t('database.board.delete')}
                </ContextMenuItem>
              </WhenEditable>
            )}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
};

const NewRowButton: React.FC<{onClick: () => void; label: string; className?: string}> = ({onClick, label, className}) => <WhenEditable>
  <button
    onClick={onClick}
    className={cn(
      'flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground',
      className,
    )}
  >
    <Plus className="h-4 w-4" /> {label}
  </button>
</WhenEditable>;

// Full class strings (not interpolated) so Tailwind keeps them at build time.
const GALLERY_GRID = {
  small: 'grid-cols-[repeat(auto-fill,minmax(150px,1fr))]',
  medium: 'grid-cols-[repeat(auto-fill,minmax(210px,1fr))]',
  large: 'grid-cols-[repeat(auto-fill,minmax(300px,1fr))]',
} as const;
const GALLERY_COVER = {small: 'h-20', medium: 'h-28', large: 'h-44'} as const;


/** A gallery card's cover: tries the URL and falls back to the page-icon strip
 *  when it isn't a loadable image (extension-less URLs are attempted on faith). */
const CardCover: React.FC<{src: string | null; heightClass: string; icon: string}> = ({src, heightClass, icon}) => {
  const [failed, setFailed] = useState(false);
  const printOnly = usePrintOnly();
  if (!src || failed || printOnly) {
    return (
      <div className="flex h-16 items-center justify-center bg-muted text-3xl">
        <PageIcon value={icon} />
      </div>
    );
  }
  return <img src={src} alt="" onError={() => setFailed(true)} className={cn('w-full object-cover', heightClass)} />;
};

/** Gallery: a responsive grid of cards, one per row, with optional cover images.
 *  When the view names a `groupByPropertyId`, cards split into titled sections. */
export const GalleryView: React.FC<{db: UseDatabase; view: DbView; properties: DatabaseProperty[]}> = ({db, view, properties}) => {
  const size = view.cardSize ?? 'medium';
  const schema = db.database?.schema.properties ?? properties;
  const groupByParent = view.groupByPropertyId === PARENT_GROUP_ID;
  const groupProp = !groupByParent && view.groupByPropertyId ? schema.find((p) => p.id === view.groupByPropertyId) : undefined;
  // Grouped sections already announce the group value in their header — repeating
  // it as a chip on every card underneath is noise (the board does the same).
  const cardProps = properties.filter((p) => p.id !== groupProp?.id);
  const collapseEmpty = foldsEmptyGroups(view);
  const [collapsed, setCollapsed] = useFolds();
  const toggle = (key: string): void =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  useRelationGroupTitles(groupProp);

  const card = (row: DatabaseRow): React.ReactNode => {
    const cover = view.coverPropertyId ? coverImageUrl(row.properties[view.coverPropertyId]) : null;
    const accent = rowColor(row, view, db.rollupProperties, db.rollupRows);
    return (
      <RowContextMenu key={row.id} db={db} rowId={row.id}>
        <button
          onClick={() => db.openRow(row.id)}
          style={accent ? {borderLeftColor: accent, borderLeftWidth: 3} : undefined}
          className="group flex flex-col gap-2 overflow-hidden rounded-lg border border-border bg-card text-left transition-[border-color,box-shadow] hover:border-foreground/20 hover:shadow-sm focus-visible:outline-hidden focus-visible:shadow-[var(--ring-control)]"
        >
          {view.coverPropertyId && <CardCover src={cover} heightClass={GALLERY_COVER[size]} icon={readPageIcon(row.id)} />}
          <div className={cn('flex flex-col gap-2', view.coverPropertyId ? 'px-3 pb-3' : 'p-3')}>
            <div className="flex items-center gap-1.5">
              {!view.coverPropertyId && <PageIcon value={readPageIcon(row.id)} className="shrink-0 text-sm leading-none" />}
              <span className="truncate text-sm font-medium">{row.name?.trim() || t('common.untitled')}</span>
            </div>
            <RowChips row={row} properties={cardProps} rows={db.rollupRows} resolveProperties={db.rollupProperties} pending={db.pendingRollups} />
          </div>
        </button>
      </RowContextMenu>
    );
  };
  const grid = (rows: DatabaseRow[]): React.ReactNode => <div className={cn('grid gap-3', GALLERY_GRID[size])}>{rows.map(card)}</div>;

  if (groupProp || groupByParent) {
    const groups = groupRowsBy(db.visibleRows, view.groupByPropertyId, schema);
    return (
      <div className="space-y-5">
        <GroupedEmpty db={db} view={view} />
        {groups.map((group) => {
          const isCollapsed = groupCollapsed(group, collapsed, collapseEmpty);
          const glyph = groupGlyph(group, groupProp, groupByParent);
          return (
            <section key={group.key} data-group={group.key}>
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
                <button onClick={() => toggle(group.key)} className="mb-2 flex w-full items-center gap-1.5 text-sm font-medium">
                  <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground/80 transition-transform', !isCollapsed && 'rotate-90')} />
                  {group.color && <span className="h-2.5 w-2.5 rounded-full" style={dotStyle(group.color)} />}
                  {glyph && <span className="text-base leading-none">{glyph}</span>}
                  <span className="truncate">{groupHeading(group, groupProp)}</span>
                  <span className="text-muted-foreground">{group.rows.length}</span>
                </button>
              </GroupContextMenu>
              {!isCollapsed && grid(group.rows)}
            </section>
          );
        })}
        <NewRowButton onClick={() => void db.addRow()} label={t('database.board.row')} className="mt-3" />
      </div>
    );
  }

  return (
    <div>
      {grid(db.visibleRows)}
      {db.visibleRows.length === 0 && (
        <DatabaseEmpty db={db} view={view} className="rounded-lg border border-dashed border-border" />
      )}
      <NewRowButton onClick={() => void db.addRow()} label={t('database.board.row')} className="mt-3" />
    </div>
  );
};

const fieldClass = cn(inputVariants({inputSize: 'sm'}), 'text-xs');
const BOARD_CALCS = [
  {value: 'count_all', label: 'database.board.count'},
  {value: 'count_values', label: 'database.board.values'},
  {value: 'count_unique', label: 'database.board.unique'},
  {value: 'sum', label: 'database.board.sum'},
  {value: 'avg', label: 'database.board.average'},
  {value: 'min', label: 'database.board.min'},
  {value: 'max', label: 'database.board.max'},
  {value: 'range', label: 'database.board.range'},
  {value: 'median', label: 'database.board.median'},
] as const;

/** A board column's footer calculation: shows the value, click to pick property + calc
 *  (shared by every column via the view's `boardSummary`). */
const BoardColumnFooter: React.FC<{db: UseDatabase; view: DbView; properties: DatabaseProperty[]; rows: DatabaseRow[]}> = ({db, view, properties, rows}) => {
  const numeric = properties.find((p) => p.type === 'number' || p.type === 'rollup' || p.type === 'formula' || p.type === 'expr');
  const summary = view.boardSummary ?? (numeric ? {propertyId: numeric.id, type: 'sum' as SummaryType} : {propertyId: TITLE_PROPERTY_ID, type: 'count_all' as SummaryType});
  const prop = summary.propertyId === TITLE_PROPERTY_ID ? TITLE_PROPERTY_ID : properties.find((p) => p.id === summary.propertyId);
  if (!prop) return null;
  // Resolve against the rollup rows/properties so a footer over a
  // cross-database rollup folds real foreign rows (matches the cells).
  const value = summarizeColumn(rows, prop, summary.type, db.rollupProperties, db.rollupRows);
  const calc = BOARD_CALCS.find((c) => c.value === summary.type);
  const label = summary.propertyId === TITLE_PROPERTY_ID ? t('database.board.count') : `${calc ? t(calc.label) : summary.type} · ${(prop as DatabaseProperty).name}`;
  const update = (patch: Partial<typeof summary>): void => void db.updateView(view.id, {boardSummary: {...summary, ...patch}});

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className="flex w-full items-center justify-between gap-1 border-t border-border/50 px-1 pt-1 text-xs text-muted-foreground transition-colors hover:text-foreground">
          <span className="truncate">{label}</span>
          <span className="font-medium tabular-nums text-foreground/70">{value || '—'}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-48 space-y-2 p-2.5">
        <label className="block">
          <span className="text-xs font-semibold text-muted-foreground">{t('database.board.property')}</span>
          <Select inputSize="sm" aria-label={t('database.board.summaryProperty')} value={summary.propertyId} onChange={(e) => update({propertyId: e.target.value})} className={cn(fieldClass, 'mt-1')}>
            <option value={TITLE_PROPERTY_ID}>{t('database.board.rows')}</option>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-muted-foreground">{t('database.board.calculate')}</span>
          <Select inputSize="sm" aria-label={t('database.board.calculation')} value={summary.type} onChange={(e) => update({type: e.target.value as SummaryType})} className={cn(fieldClass, 'mt-1')}>
            {BOARD_CALCS.map((c) => (
              <option key={c.value} value={c.value}>
                {t(c.label)}
              </option>
            ))}
          </Select>
        </label>
      </PopoverContent>
    </Popover>
  );
};

/** A board card move: drop a card into a (column, lane) cell. `subKey` is null
 *  when the board has no sub-grouping (a flat single-lane board). */
interface BoardDropTarget {
  colKey: string;
  subKey: string | null;
}

/** Mutable drag/hover state shared by every board column (flat or swimlaned). */
interface BoardDnd {
  dragRow: string | null;
  setDragRow: (id: string | null) => void;
  dragCol: string | null;
  setDragCol: (key: string | null) => void;
  /** The hovered drop cell, encoded "<colKey>::<subKey>" so lanes don't collide. */
  overKey: string | null;
  setOverKey: (key: string | null) => void;
}

const cellKey = (colKey: string, subKey: string | null): string => `${colKey}::${subKey ?? ''}`;

/**
 * One board column's cards (within a lane when sub-grouped): the draggable cards
 * plus the footer and "New" affordance. Extracted so swimlanes can reuse a column
 * per (column, lane) cell. Card DnD into this cell writes the column's group value
 * — and, when laned, the lane's sub-group value too — in a single transaction.
 */
const BoardColumnCards: React.FC<{
  db: UseDatabase;
  view: DbView;
  properties: DatabaseProperty[];
  cardProps: DatabaseProperty[];
  rows: DatabaseRow[];
  canMove: boolean;
  dnd: BoardDnd;
  /** Absent for people who can't add rows. */
  newInCell?: () => void;
}> = ({db, view, properties, cardProps, rows, canMove, dnd, newInCell}) => (
  <>
    <div className="flex flex-col gap-2">
      {rows.map((row) => {
        const accent = rowColor(row, view, db.rollupProperties, db.rollupRows);
        return (
          <RowContextMenu key={row.id} db={db} rowId={row.id}>
            <div
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); db.openRow(row.id); } }}
              draggable={canMove}
              onDragStart={() => dnd.setDragRow(row.id)}
              onDragEnd={() => {
                dnd.setDragRow(null);
                dnd.setOverKey(null);
              }}
              onClick={() => db.openRow(row.id)}
              style={accent ? {borderLeftColor: accent, borderLeftWidth: 3} : undefined}
              className={cn(
                'group cursor-pointer overflow-hidden rounded-md border border-border bg-card p-2.5 text-left shadow-sm transition-[border-color,box-shadow] hover:border-foreground/20 focus-visible:outline-hidden focus-visible:shadow-[var(--ring-control)]',
                dnd.dragRow === row.id && 'opacity-50',
              )}
            >
              {/* Board cards honour the view's cover like gallery cards. */}
              {view.coverPropertyId && coverImageUrl(row.properties[view.coverPropertyId]) && (
                <div className="-mx-2.5 -mt-2.5 mb-2">
                  <CardCover src={coverImageUrl(row.properties[view.coverPropertyId])} heightClass="h-20" icon={readPageIcon(row.id)} />
                </div>
              )}
              <div className="mb-1 flex items-center gap-1.5">
                <PageIcon value={readPageIcon(row.id)} className="shrink-0 text-sm leading-none" />
                <span className="truncate text-sm font-medium">{row.name?.trim() || t('common.untitled')}</span>
                <PanelRightOpen className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground/0 transition group-hover:text-muted-foreground/80" />
              </div>
              <RowChips row={row} properties={cardProps} rows={db.rollupRows} resolveProperties={db.rollupProperties} pending={db.pendingRollups} />
            </div>
          </RowContextMenu>
        );
      })}
    </div>
    {rows.length > 0 && <BoardColumnFooter db={db} view={view} properties={properties} rows={rows} />}
    {newInCell && <NewRowButton onClick={newInCell} label={t('database.board.add')} className="px-1 py-1" />}
  </>
);

/**
 * A board's columns. "No value" comes last, but first if it holds the only cards when it
 * appears: new cards land there, and must not start out of sight. It then keeps its place
 * while the board is open, so it doesn't jump away as its cards are sorted.
 */
function useBoardColumns(db: UseDatabase, view: DbView, properties: DatabaseProperty[]): RowGroup[] {
  const columns = (rows: DatabaseRow[]): RowGroup[] => groupRowsBy(rows, view.groupByPropertyId, properties);
  const [first, setFirst] = useState<boolean | null>(null);
  // Searching hides cards for a moment. It doesn't change where they belong.
  const withCards = columns(db.search?.trim() ? applyView(db.rows, view, db.rollupProperties, db.rollupRows) : db.visibleRows).filter((g) => g.rows.length > 0);
  const now = withCards.some((g) => g.key === '__none__') ? first ?? withCards.length === 1 : null;
  if (now !== first) setFirst(now);
  const groups = columns(db.visibleRows);
  const none = groups[groups.length - 1];
  return now && none?.key === '__none__' ? [none, ...groups.slice(0, -1)] : groups;
}

/** Folds or opens every column of a board. */
export const FoldAllColumns: React.FC<{db: UseDatabase; view: DbView; folds: Folds; className: string}> = ({db, view, folds: [folded, setFolded], className}) => {
  const groups = groupRowsBy(db.visibleRows, view.groupByPropertyId, db.database!.schema.properties);
  if (view.type !== 'board' || groups.length < 2) return null;
  const collapseEmpty = foldsEmptyGroups(view);
  const allCollapsed = groups.every((g) => groupCollapsed(g, folded, collapseEmpty));
  return (
    <button onClick={() => setFolded(setAllGroupsCollapsed(groups, !allCollapsed, collapseEmpty))} className={className}>
      <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', !allCollapsed && 'rotate-90')} />
      {allCollapsed ? t('database.board.expandAll') : t('database.board.collapseAll')}
    </button>
  );
};

/**
 * Board (kanban): columns from the view's group-by property. Cards drag between
 * columns to change their group value (when grouping on a `select`). A per-column
 * "+ New" creates a row already set to that column. When the view also names a
 * `subGroupByPropertyId`, the board splits into horizontal **swimlanes** (one per
 * sub-group value, spanning all columns — the Notion model); dropping a card into
 * a (column, lane) cell sets both the column and the lane property in one
 * transaction. Lanes are collapsible and their collapsed state persists.
 */
export const BoardView: React.FC<{
  db: UseDatabase;
  view: DbView;
  properties: DatabaseProperty[];
  /** The view's visible property set, shown as card chips (defaults to all). */
  cardProperties?: DatabaseProperty[];
  /** Whether this person may add cards and groups. */
  canEdit?: boolean;
  /** Which columns are folded, kept above the board so that View options can fold them too. */
  folds: Folds;
}> = ({db, view, properties, cardProperties, canEdit = true, folds}) => {
  const viewOnly = useReadOnlyHere();
  const groupByParent = view.groupByPropertyId === PARENT_GROUP_ID;
  const groupProp = groupByParent ? undefined : properties.find((p) => p.id === view.groupByPropertyId);
  // The sub-group (swimlane) dimension. Parent-item sub-grouping isn't a settable
  // property write, so DnD is limited to it but lanes still render.
  const subByParent = view.subGroupByPropertyId === PARENT_GROUP_ID;
  const subProp = subByParent ? undefined : properties.find((p) => p.id === view.subGroupByPropertyId);
  const swimlaned = !!view.subGroupByPropertyId && (!!subProp || subByParent);

  const [dragRow, setDragRow] = useState<string | null>(null);
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  // Swimlane (sub-group) reorder, mirroring the column dragCol/overKey pair.
  const [dragLane, setDragLane] = useState<string | null>(null);
  const [overLane, setOverLane] = useState<string | null>(null);
  const [collapsedCols, setCollapsedCols] = folds;
  const dnd: BoardDnd = {dragRow, setDragRow, dragCol, setDragCol, overKey, setOverKey};

  const toggleCol = (key: string): void =>
    setCollapsedCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const collapseEmpty = foldsEmptyGroups(view);
  useRelationGroupTitles(groupProp, subProp);
  const groups = useBoardColumns(db, view, properties);
  // Select/status columns reorder by dragging their header (write the option order);
  // relation columns write the linked page on drop but have no stored order.
  const colReorderable = groupProp?.type === 'select' || groupProp?.type === 'status';
  const colRelation = groupProp?.type === 'relation';
  const canMoveCol = colReorderable || groupByParent || colRelation;
  // Multi-value relations aren't offered as a sub-group, so a lane write is always
  // a single link; select/status lanes write the option id.
  const laneReorderable = subProp?.type === 'select' || subProp?.type === 'status';
  const laneRelationSingle = subProp?.type === 'relation' && !!subProp?.relationSingle;
  // Cards drag at all when the primary group is movable, OR when only the lane is
  // (so a card can change lane within an unmovable column).
  const canMoveLane = laneReorderable || laneRelationSingle;
  const canMove = canMoveCol || canMoveLane;
  // Columns backed by a reorderable option (not "No value") can be reordered;
  // parent-item and relation columns follow their own order and aren't.
  const isOption = (key: string): boolean => colReorderable && key !== '__none__' && key !== '__all__';
  // Properties shown on a card exclude the grouping ones (they're the cell itself).
  const cardProps = (cardProperties ?? properties).filter((p) => p.id !== groupProp?.id && p.id !== subProp?.id);

  // Lanes: one per sub-group value (spanning every column).
  const lanes = swimlaned ? groupRowsBy(db.visibleRows, view.subGroupByPropertyId, properties) : [];
  // Collapsed lanes persist per view (a board with many swimlanes is unwieldy
  // until folded — remember the fold across reloads), mirroring activeViewKey.
  const lanesKey = `ob.board.laneFolds.${view.id}`;
  const [laneFolds, setCollapsedLanes] = usePersistedSet(lanesKey, () => readStoredSet(`ob.board.lanes.${view.id}`));
  // Before boards kept empty lanes open, a stored empty lane was one somebody had opened. Which
  // ones are empty is only known once the rows are here.
  useEffect(() => {
    if (!swimlaned || !db.rowsLoaded || db.search?.trim() || readStoredSet(lanesKey) || !readStoredSet(`ob.board.lanes.${view.id}`)) return;
    const empty = new Set(view.collapseEmptyGroups === undefined ? lanes.filter((lane) => lane.rows.length === 0).map((lane) => lane.key) : []);
    setCollapsedLanes((prev) => new Set([...prev].filter((key) => !empty.has(key))));
  });
  const collapsedLanes = useOpenInPrint(laneFolds);

  /** Persist a card's move into a (column, lane) cell — both writes in one txn. */
  const drop = (target: BoardDropTarget): void => {
    if (dragRow && canMove) {
      const patch: Record<string, unknown> = {};
      if (groupByParent) {
        // Parent-item columns aren't a property write — re-parent instead. (A
        // lane sub-group, if any, can still be written alongside.)
        void db.setRowParent(dragRow, target.colKey === '__none__' ? null : target.colKey);
      } else if (groupProp && colReorderable) {
        patch[groupProp.id] = target.colKey === '__none__' ? null : target.colKey;
      } else if (groupProp && colRelation) {
        // Dropping on a relation column replaces the link with that page.
        patch[groupProp.id] = target.colKey === '__none__' ? null : [target.colKey];
      }
      if (subProp && laneReorderable && target.subKey !== null) {
        patch[subProp.id] = target.subKey === '__none__' ? null : target.subKey;
      } else if (subProp && laneRelationSingle && target.subKey !== null) {
        patch[subProp.id] = target.subKey === '__none__' ? null : [target.subKey];
      }
      if (Object.keys(patch).length > 0) void db.setRowProperties(dragRow, patch);
    }
    setDragRow(null);
    setOverKey(null);
  };

  // Drop a column header on another → reorder the group property's options.
  const reorderColumn = (fromKey: string, toKey: string): void => {
    if (!groupProp || !colReorderable) return;
    const opts = [...(groupProp.options ?? [])];
    const from = opts.findIndex((o) => o.id === fromKey);
    const to = opts.findIndex((o) => o.id === toKey);
    if (from >= 0 && to >= 0 && from !== to) {
      const [moved] = opts.splice(from, 1);
      opts.splice(to, 0, moved);
      void db.updateProperty(groupProp.id, {options: opts});
    }
    setDragCol(null);
    setOverKey(null);
  };

  // A swimlane backed by a reorderable sub-group option (not "No value") can be reordered.
  const isLaneOption = (key: string): boolean => laneReorderable && key !== '__none__' && key !== '__all__';

  // Drop a lane (swimlane) gutter on another → reorder the sub-group's options.
  const reorderLane = (fromKey: string, toKey: string): void => {
    if (!subProp || !laneReorderable) return;
    const opts = [...(subProp.options ?? [])];
    const from = opts.findIndex((o) => o.id === fromKey);
    const to = opts.findIndex((o) => o.id === toKey);
    if (from >= 0 && to >= 0 && from !== to) {
      const [moved] = opts.splice(from, 1);
      opts.splice(to, 0, moved);
      void db.updateProperty(subProp.id, {options: opts});
    }
    setDragLane(null);
    setOverLane(null);
  };

  /** Create a row seeded to a (column, lane) cell. */
  const newInCell = (colKey: string, subKey: string | null): void => {
    if (groupByParent) {
      // A new card in a parent's column is a sub-item of that row.
      void (colKey === '__none__' ? db.addRow() : db.addSubItem(colKey));
      return;
    }
    const initial: Record<string, unknown> = {};
    if (groupProp && colReorderable && colKey !== '__none__' && colKey !== '__all__') initial[groupProp.id] = colKey;
    else if (groupProp && colRelation && colKey !== '__none__' && colKey !== '__all__') initial[groupProp.id] = [colKey];
    if (subProp && laneReorderable && subKey && subKey !== '__none__') initial[subProp.id] = subKey;
    else if (subProp && laneRelationSingle && subKey && subKey !== '__none__') initial[subProp.id] = [subKey];
    void db.addRow(Object.keys(initial).length ? initial : undefined);
  };

  /** The shared column-header strip (used once for flat, once atop swimlanes). */
  const ColumnHeaders: React.FC = () => (
    <div className="flex gap-3">
      {groups.map((group) => {
        const isCollapsed = groupCollapsed(group, collapsedCols, collapseEmpty);
        const glyph = groupGlyph(group, groupProp, groupByParent);
        const heading = groupHeading(group, groupProp);
        const opt = groupProp?.options?.find((o) => o.id === group.key);
        return (
          <GroupContextMenu
            key={group.key}
            db={db}
            group={group}
            prop={groupProp}
            groupByParent={groupByParent}
            collapsed={isCollapsed}
            onToggle={() => toggleCol(group.key)}
            onCollapseAll={() => setCollapsedCols(setAllGroupsCollapsed(groups, true, collapseEmpty))}
            onExpandAll={() => setCollapsedCols(setAllGroupsCollapsed(groups, false, collapseEmpty))}
          >
            <div
              data-col-key={group.key}
              draggable={isOption(group.key)}
              onDragStart={(e) => {
                e.stopPropagation();
                setDragCol(group.key);
              }}
              onDragEnd={() => {
                setDragCol(null);
                setOverKey(null);
              }}
              onDragOver={(e) => {
                if (dragCol && isOption(group.key)) {
                  e.preventDefault();
                  setOverKey(cellKey(group.key, null));
                }
              }}
              onDrop={() => dragCol && reorderColumn(dragCol, group.key)}
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-md bg-muted/30 px-2 py-1.5 text-xs font-medium',
                isCollapsed ? 'w-11 justify-center' : 'w-64',
                isOption(group.key) && 'cursor-grab active:cursor-grabbing',
                dragCol === group.key && 'opacity-40',
                overKey === cellKey(group.key, null) && 'ring-1 ring-brand/40',
              )}
            >
              {isCollapsed && group.color && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={dotStyle(group.color)} />}
              {glyph && <span className="shrink-0 text-sm leading-none">{glyph}</span>}
              {!isCollapsed && (opt ? <SelectChip option={opt} pill={groupProp?.type === 'status'} /> : <span className="truncate">{heading}</span>)}
              <span className="text-muted-foreground">{group.rows.length}</span>
              <IconButton
                size="inline"
                onClick={() => toggleCol(group.key)}
                aria-label={t(isCollapsed ? 'database.board.expandColumn' : 'database.board.collapseColumn', {name: heading})}
                className={cn('text-muted-foreground/80', !isCollapsed && 'ml-auto')}
              >
                {isCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
              </IconButton>
            </div>
          </GroupContextMenu>
        );
      })}
    </div>
  );

  /** One (column, lane) cell's drop zone wrapping the cards. */
  const Cell: React.FC<{group: RowGroup; rows: DatabaseRow[]; subKey: string | null}> = ({group, rows, subKey}) => {
    const isCollapsed = groupCollapsed(group, collapsedCols, collapseEmpty);
    const key = cellKey(group.key, subKey);
    const tint = group.color && groupProp?.options?.some((o) => o.id === group.key);
    const tintStyle = tint && overKey !== key ? {backgroundColor: `color-mix(in srgb, ${chipBgVar(group.color)} var(--data-column-tint), transparent)`} : undefined;
    if (isCollapsed) return <div className="w-11 shrink-0 rounded-lg" style={tintStyle} />;
    return (
      <div
        onDragOver={(e) => {
          if (dragRow && canMove) {
            e.preventDefault();
            setOverKey(key);
          }
        }}
        onDrop={() => !dragCol && drop({colKey: group.key, subKey})}
        style={tintStyle}
        className={cn(
          'flex w-64 shrink-0 flex-col gap-2 rounded-lg p-2 transition-colors',
          !tint && 'bg-muted/30',
          overKey === key && 'bg-accent/50 ring-1 ring-brand/40',
        )}
      >
        <BoardColumnCards
          db={db}
          view={view}
          properties={properties}
          cardProps={cardProps}
          rows={rows}
          canMove={canMove}
          dnd={dnd}
          newInCell={canEdit ? () => newInCell(group.key, subKey) : undefined}
        />
      </div>
    );
  };

  // ── Swimlaned board: a column-header strip, then one lane per sub-group. Each
  // lane is a full-width horizontal BAR (demarcating the swimlane) ABOVE its row
  // of column cells — the lane label is a header, not a left gutter column. ─────
  if (swimlaned) {
    const toggleLane = (laneKey: string): void =>
      setCollapsedLanes((prev) => {
        const next = new Set(prev);
        if (next.has(laneKey)) next.delete(laneKey);
        else next.add(laneKey);
        return next;
      });
    return (
      <div className={cn('overflow-x-auto pb-2', BOARD_SCROLL)}>
        <div className="w-max space-y-3">
          <ColumnHeaders />
          {lanes.map((lane) => {
            const laneCollapsed = groupCollapsed(lane, collapsedLanes, collapseEmpty);
            const laneGlyph = groupGlyph(lane, subProp, subByParent);
            const laneHeading = groupHeading(lane, subProp);
            const laneOpt = subProp?.options?.find((o) => o.id === lane.key);
            const byCol = new Map(groups.map((g) => [g.key, new Set(g.rows.map((r) => r.id))]));
            return (
              <div key={lane.key} className="space-y-2">
                {/* Full-width horizontal lane bar above the cards: a drag gutter,
                    chevron, dot, label, count. Spans every column so it reads as a
                    swimlane; drag the gutter to reorder the sub-group's options. */}
                <GroupContextMenu
                  db={db}
                  group={lane}
                  prop={subProp}
                  groupByParent={subByParent}
                  collapsed={laneCollapsed}
                  onToggle={() => toggleLane(lane.key)}
                  onCollapseAll={() => setCollapsedLanes(() => setAllGroupsCollapsed(lanes, true, collapseEmpty))}
                  onExpandAll={() => setCollapsedLanes(() => setAllGroupsCollapsed(lanes, false, collapseEmpty))}
                >
                  <div
                    data-lane-key={lane.key}
                    onDragOver={(e) => {
                      if (dragLane && isLaneOption(lane.key)) {
                        e.preventDefault();
                        setOverLane(lane.key);
                      }
                    }}
                    onDrop={() => dragLane && reorderLane(dragLane, lane.key)}
                    className={cn(
                      'group/lane flex w-full items-center rounded-md border-b border-border/70 bg-muted/40 text-xs font-medium transition-colors',
                      dragLane === lane.key && 'opacity-40',
                      overLane === lane.key && 'ring-1 ring-brand/40',
                    )}
                  >
                    {isLaneOption(lane.key) && (
                      <span
                        draggable
                        onDragStart={(e) => {
                          e.stopPropagation();
                          setDragLane(lane.key);
                        }}
                        onDragEnd={() => {
                          setDragLane(null);
                          setOverLane(null);
                        }}
                        aria-label={t('database.board.reorderLane', {name: laneHeading})}
                        className="flex cursor-grab items-center self-stretch rounded-l-md px-1 text-muted-foreground/80 opacity-0 transition-opacity group-hover/lane:opacity-100 focus-visible:opacity-100 hover:bg-hover hover:text-muted-foreground active:cursor-grabbing"
                      >
                        <GripVertical className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <button
                      onClick={() => toggleLane(lane.key)}
                      aria-label={t(laneCollapsed ? 'database.board.expandLane' : 'database.board.collapseLane', {name: laneHeading})}
                      className={cn(
                        'flex flex-1 items-center gap-1.5 min-h-7 py-1 pr-2.5 text-left transition-colors hover:bg-hover',
                        isLaneOption(lane.key) ? 'rounded-r-md' : 'rounded-md pl-2.5',
                      )}
                    >
                      <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground/80 transition-transform', !laneCollapsed && 'rotate-90')} />
                      {laneGlyph && <span className="shrink-0 text-sm leading-none">{laneGlyph}</span>}
                      {laneOpt ? <SelectChip option={laneOpt} pill={subProp?.type === 'status'} /> : <span className="truncate text-foreground">{laneHeading}</span>}
                      <span className="text-muted-foreground">{lane.rows.length}</span>
                    </button>
                  </div>
                </GroupContextMenu>
                {!laneCollapsed && (
                  <div className="flex gap-3">
                    {groups.map((group) => {
                      const rows = lane.rows.filter((r) => byCol.get(group.key)?.has(r.id));
                      return <Cell key={group.key} group={group} rows={rows} subKey={lane.key} />;
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ── Flat board (single lane): the original layout. ──────────────────────────
  return (
    <div className={UNDER_TOOLBAR.bar}>
      <GroupedEmpty db={db} view={view} />
      {groups.length > 1 && (
        // Whoever can only view has no View options, so for them this stays.
        <div className={cn('mb-2 flex justify-end', !viewOnly && UNDER_TOOLBAR.fold)}>
          <FoldAllColumns
            db={db}
            view={view}
            folds={folds}
            className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground print:hidden"
          />
        </div>
      )}
      <div className={cn('flex gap-3 overflow-x-auto pb-2', BOARD_SCROLL)}>
        {groups.map((group) => {
          const isCollapsed = groupCollapsed(group, collapsedCols, collapseEmpty);
          const glyph = groupGlyph(group, groupProp, groupByParent);
          const heading = groupHeading(group, groupProp);
          const opt = groupProp?.options?.find((o) => o.id === group.key);
          return (
            <div
              key={group.key}
              onDragOver={(e) => {
                if ((dragRow && canMove) || (dragCol && isOption(group.key))) {
                  e.preventDefault();
                  setOverKey(cellKey(group.key, null));
                }
              }}
              onDrop={() => (dragCol ? reorderColumn(dragCol, group.key) : drop({colKey: group.key, subKey: null}))}
              style={opt && group.color && overKey !== cellKey(group.key, null) ? {backgroundColor: `color-mix(in srgb, ${chipBgVar(group.color)} var(--data-column-tint), transparent)`} : undefined}
              className={cn(
                'flex shrink-0 flex-col gap-2 rounded-lg p-2 transition-colors',
                !(opt && group.color) && 'bg-muted/30',
                isCollapsed ? 'w-11 items-center' : 'w-64',
                overKey === cellKey(group.key, null) && 'bg-accent/50 ring-1 ring-brand/40',
              )}
            >
              {isCollapsed ? (
                <GroupContextMenu
                  db={db}
                  group={group}
                  prop={groupProp}
                  groupByParent={groupByParent}
                  collapsed
                  onToggle={() => toggleCol(group.key)}
                  onCollapseAll={() => setCollapsedCols(setAllGroupsCollapsed(groups, true, collapseEmpty))}
                  onExpandAll={() => setCollapsedCols(setAllGroupsCollapsed(groups, false, collapseEmpty))}
                >
                  <button
                    data-col-key={group.key}
                    onClick={() => toggleCol(group.key)}
                    aria-label={t('database.board.expandColumn', {name: heading})}
                    className="flex flex-1 flex-col items-center gap-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    {group.color && (
                      <span className="h-2.5 w-2.5 rounded-full" style={dotStyle(group.color)} />
                    )}
                    {glyph && <span className="text-sm leading-none">{glyph}</span>}
                    <span className="text-muted-foreground">{group.rows.length}</span>
                    <span className="truncate [writing-mode:vertical-rl]">{heading}</span>
                  </button>
                </GroupContextMenu>
              ) : (
                <>
                  <GroupContextMenu
                    db={db}
                    group={group}
                    prop={groupProp}
                    groupByParent={groupByParent}
                    collapsed={false}
                    onToggle={() => toggleCol(group.key)}
                    onCollapseAll={() => setCollapsedCols(setAllGroupsCollapsed(groups, true, collapseEmpty))}
                    onExpandAll={() => setCollapsedCols(setAllGroupsCollapsed(groups, false, collapseEmpty))}
                  >
                    <div
                      data-col-key={group.key}
                      draggable={isOption(group.key)}
                      onDragStart={(e) => {
                        e.stopPropagation();
                        setDragCol(group.key);
                      }}
                      onDragEnd={() => {
                        setDragCol(null);
                        setOverKey(null);
                      }}
                      className={cn(
                        'flex items-center gap-1.5 px-1 text-xs font-medium',
                        isOption(group.key) && 'cursor-grab active:cursor-grabbing',
                        dragCol === group.key && 'opacity-40',
                      )}
                    >
                      {glyph && <span className="shrink-0 text-sm leading-none">{glyph}</span>}
                      {opt ? <SelectChip option={opt} pill={groupProp?.type === 'status'} /> : <span className="truncate">{heading}</span>}
                      <span className="text-muted-foreground">{group.rows.length}</span>
                      <IconButton
                        size="inline"
                        onClick={() => toggleCol(group.key)}
                        aria-label={t('database.board.collapseColumn', {name: heading})}
                        className="ml-auto text-muted-foreground/80"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </IconButton>
                    </div>
                  </GroupContextMenu>
                  <BoardColumnCards
                    db={db}
                    view={view}
                    properties={properties}
                    cardProps={cardProps}
                    rows={group.rows}
                    canMove={canMove}
                    dnd={dnd}
                    newInCell={canEdit ? () => newInCell(group.key, null) : undefined}
                  />
                </>
              )}
            </div>
          );
        })}
        {/* New group: mint a select option without leaving the board (select/status only). */}
        {canEdit && colReorderable && groupProp && <NewGroupColumn onAdd={(label) => void db.addSelectOption(groupProp.id, label)} />}
      </div>
    </div>
  );
};

function readStoredSet(key: string): Set<string> | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    return raw ? new Set(JSON.parse(raw) as string[]) : null;
  } catch {
    return null;
  }
}

/** A `useState`-backed Set persisted to localStorage under `key` (board lane folds).
 *  `earlier` brings over what an older version stored. */
function usePersistedSet(key: string, earlier: () => Set<string> | null): [Set<string>, (updater: (prev: Set<string>) => Set<string>) => void] {
  const [set, setSet] = useState<Set<string>>(() => readStoredSet(key) ?? earlier() ?? new Set());
  const update = (updater: (prev: Set<string>) => Set<string>): void =>
    setSet((prev) => {
      const next = updater(prev);
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify([...next]));
      } catch {
        /* quota / private mode — fold still works in-session. */
      }
      return next;
    });
  return [set, update];
}

/** The trailing ghost column on a board: click to name a new group (select option). */
const NewGroupColumn: React.FC<{onAdd: (label: string) => void}> = ({onAdd}) => {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const commit = (): void => {
    const label = draft.trim();
    if (label) onAdd(label);
    setDraft('');
    setAdding(false);
  };
  if (!adding) {
    return (
      <button
        onClick={() => setAdding(true)}
        className="flex h-9 w-44 shrink-0 items-center gap-1 rounded-lg border border-dashed border-border/70 px-3 text-sm text-muted-foreground transition-colors hover:border-border hover:bg-muted/30 hover:text-foreground"
      >
        <Plus className="h-4 w-4" /> {t('database.board.newGroup')}
      </button>
    );
  }
  return (
    <div className="h-9 w-44 shrink-0 rounded-lg border border-border bg-muted/30 px-2 py-1">
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') {
            setDraft('');
            setAdding(false);
          }
        }}
        onBlur={commit}
        placeholder={t('database.board.name')}
        aria-label={t('database.board.newName')}
        className="w-full bg-transparent py-0.5 text-sm outline-hidden placeholder:text-placeholder-foreground"
      />
    </div>
  );
};

// ── Calendar ──────────────────────────────────────────────────────────────────


/** Normalise a cell value to a local `YYYY-MM-DD` day key, or null if undated. */
const dayKey = (value: unknown): string | null => {
  // dateStart unwraps both plain day strings and {start, end} range values —
  // ranges previously bucketed to null, leaving the calendar silently empty.
  const start = dateStart(value);
  if (!start) return null;
  // `date` properties are already `YYYY-MM-DD`; timestamps are full ISO strings.
  if (/^\d{4}-\d{2}-\d{2}/.test(start)) return start.slice(0, 10);
  const d = new Date(start);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

const ymd = (y: number, m: number, d: number): string =>
  `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** Calendar: rows laid out on a month grid by a date property. */
export const CalendarView: React.FC<{
  db: UseDatabase;
  view: DbView;
  properties: DatabaseProperty[];
  /** Properties to show as chips under each tile's title (the date drives placement). */
  cardProperties?: DatabaseProperty[];
}> = ({db, view, properties, cardProperties}) => {
  const dateProp = properties.find((p) => p.id === view.datePropertyId);
  const tileProps = (cardProperties ?? []).filter((p) => p.id !== view.datePropertyId);
  const today = new Date();
  const [cursor, setCursor] = useState({year: today.getFullYear(), month: today.getMonth()});
  const [dragRow, setDragRow] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);

  // Only manual `date` properties are reschedulable (timestamps are derived).
  const viewOnly = useReadOnlyHere();
  const editable = dateProp?.type === 'date' && !viewOnly;

  /** Drop a row on a day: set its date (shifting a range's end by the same delta). */
  const reschedule = (rowId: string, key: string): void => {
    if (!dateProp || !editable) return;
    const row = db.visibleRows.find((r) => r.id === rowId);
    if (!row) return;
    const raw = row.properties[dateProp.id];
    if (dateProp.dateRange) {
      const oldStart = parseDay(dateStart(raw));
      const oldEnd = parseDay(dateEnd(raw));
      const newStart = parseDay(key);
      if (oldStart && oldEnd && newStart) {
        const shifted = new Date(oldEnd.getTime() + (newStart.getTime() - oldStart.getTime()));
        void db.setRowProperty(rowId, dateProp.id, {start: key, end: ymd(shifted.getFullYear(), shifted.getMonth(), shifted.getDate())});
      } else {
        void db.setRowProperty(rowId, dateProp.id, {start: key, end: null});
      }
    } else {
      void db.setRowProperty(rowId, dateProp.id, key);
    }
    setDragRow(null);
    setOverKey(null);
  };

  /** Create a row dated to a clicked day (a range starts and ends that day). */
  const createOn = (key: string): void => {
    if (!dateProp || !editable) return;
    void db.addRow({[dateProp.id]: dateProp.dateRange ? {start: key, end: null} : key});
  };

  if (!dateProp) {
    return <ViewSetupCard kind="calendar" db={db} view={view} properties={properties} />;
  }

  // Bucket rows by their day key.
  const byDay = new Map<string, DatabaseRow[]>();
  for (const row of db.visibleRows) {
    const key = dayKey(cellValue(row, dateProp, properties));
    if (!key) continue;
    const list = byDay.get(key) ?? [];
    list.push(row);
    byDay.set(key, list);
  }

  const first = new Date(cursor.year, cursor.month, 1);
  const startOffset = first.getDay();
  const daysInMonth = new Date(cursor.year, cursor.month + 1, 0).getDate();
  const cells: (number | null)[] = [];
  for (let i = 0; i < startOffset; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  const shift = (delta: number): void => {
    const m = cursor.month + delta;
    setCursor({year: cursor.year + Math.floor(m / 12), month: ((m % 12) + 12) % 12});
  };

  const locale = getLocale();
  const weekday = new Intl.DateTimeFormat(locale, {weekday: 'short'});
  const todayKey = ymd(today.getFullYear(), today.getMonth(), today.getDate());

  return (
    <div className="rounded-lg border border-border">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="text-sm font-medium">
          {new Date(cursor.year, cursor.month).toLocaleDateString(locale, {month: 'long', year: 'numeric'})}
        </div>
        <div className="flex items-center gap-1">
          <button onClick={() => setCursor({year: today.getFullYear(), month: today.getMonth()})} className="rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
            {t('database.board.today')}
          </button>
          <IconButton size="sm" onClick={() => shift(-1)} aria-label={t('database.board.previous')}>
            <ChevronLeft className="h-4 w-4" />
          </IconButton>
          <IconButton size="sm" onClick={() => shift(1)} aria-label={t('database.board.next')}>
            <ChevronRight className="h-4 w-4" />
          </IconButton>
        </div>
      </div>
      <div className="grid grid-cols-7 border-b border-border bg-muted/20 text-center text-xs font-medium text-muted-foreground">
        {Array.from({length: 7}, (_, w) => (
          <div key={w} className="py-1">
            {weekday.format(new Date(2023, 0, 1 + w))}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {cells.map((day, i) => {
          const key = day ? ymd(cursor.year, cursor.month, day) : null;
          const rows = key ? byDay.get(key) ?? [] : [];
          return (
            <div
              key={i}
              data-day-key={key ?? undefined}
              onDragOver={(e) => {
                if (key && editable && dragRow) {
                  e.preventDefault();
                  setOverKey(key);
                }
              }}
              onDrop={() => key && reschedule(dragRow!, key)}
              className={cn(
                'group/day min-h-22 border-b border-r border-border/60 p-1 last:border-r-0 [&:nth-child(7n)]:border-r-0',
                !day && 'bg-muted/10',
                overKey === key && key && 'bg-accent/50 ring-1 ring-inset ring-brand/40',
              )}
            >
              {day && (
                <div className="mb-1 flex items-center justify-between">
                  {editable ? (
                    <IconButton
                      size="inline"
                      onClick={() => createOn(key!)}
                      aria-label={t('database.board.addOn', {date: key!})}
                      className="text-muted-foreground/80 opacity-0 transition-[opacity,background-color,color] group-hover/day:opacity-100"
                    >
                      <Plus className="h-3 w-3" />
                    </IconButton>
                  ) : (
                    <span />
                  )}
                  <span className={cn('text-xs', key === todayKey ? 'font-semibold text-brand' : 'text-muted-foreground')}>{day}</span>
                </div>
              )}
              <div className="flex flex-col gap-0.5">
                {rows.map((row) => {
                  const accent = rowColor(row, view, db.rollupProperties, db.rollupRows);
                  return (
                    <RowContextMenu key={row.id} db={db} rowId={row.id}>
                      <button
                        draggable={editable}
                        onDragStart={() => setDragRow(row.id)}
                        onDragEnd={() => setDragRow(null)}
                        onClick={() => db.openRow(row.id)}
                        style={accent ? {borderLeft: `3px solid ${accent}`} : undefined}
                        className={cn(
                          'flex flex-col gap-0.5 rounded-sm bg-card px-1 py-0.5 text-left text-xs text-foreground shadow-sm ring-1 ring-border transition-colors hover:bg-hover',
                          editable && 'cursor-grab active:cursor-grabbing',
                          dragRow === row.id && 'opacity-40',
                        )}
                        title={row.name ?? t('common.untitled')}
                      >
                        <span className="flex items-center gap-1 truncate">
                          <PageIcon value={readPageIcon(row.id)} className="shrink-0 leading-none" />
                          <span className="truncate">{row.name?.trim() || t('common.untitled')}</span>
                        </span>
                        {tileProps.length > 0 && <RowChips row={row} properties={tileProps} rows={db.rollupRows} resolveProperties={db.rollupProperties} pending={db.pendingRollups} />}
                      </button>
                    </RowContextMenu>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
