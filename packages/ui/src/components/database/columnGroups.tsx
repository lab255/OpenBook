import React from 'react';
import {ChevronRight, MoreHorizontal, Pencil, Trash2} from 'lucide-react';
import {
  encodeVisiblePropertyIds,
  explicitPropertyIds,
  type DatabaseProperty,
  type DatabaseSchema,
  type PropertyGroup,
} from '@book.dev/sdk';
import {ContextMenu, ContextMenuContent, ContextMenuTrigger} from '@/components/ui/context-menu';
import {DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {IconButton} from '@/components/ui/icon-button';
import {MENU_COMPONENTS, MENU_DESTRUCTIVE_CLASS, MENU_WIDTH_MD} from '@/components/ui/menu-components';
import {cn} from '@/lib/utils';
import {useTranslation} from '@/providers';

/** One column of the table. A folded group keeps a single column, with the group in place of a property. */
export interface ColumnTrack {
  key: string;
  property?: DatabaseProperty;
  folded?: PropertyGroup;
}

/** Neighbouring columns of one group, or of none. */
export interface ColumnBand {
  key: string;
  group?: PropertyGroup;
  span: number;
  /** How many columns are folded away. An open band has none. */
  foldedCount: number;
  /** A column dropped on the band lands after this one. */
  lastId: string;
}

/**
 * Works out the band above the columns without moving any of them. A group whose
 * columns are apart gets one band for each stretch. Folding it leaves one column,
 * where its first stretch was. No bands when nothing on show is in a group.
 */
export function layoutColumns(columns: DatabaseProperty[], groups: PropertyGroup[] = [], folded: ReadonlySet<string> = new Set()): {tracks: ColumnTrack[]; bands: ColumnBand[]} {
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const tracks: ColumnTrack[] = [];
  const bands: ColumnBand[] = [];
  for (const [index, property] of columns.entries()) {
    const group = property.groupId ? groupById.get(property.groupId) : undefined;
    const isFolded = !!group && folded.has(group.id);
    const own = bands.filter((b) => b.group === group);
    const last = bands[bands.length - 1];
    if (isFolded && own[0]) {
      own[0].foldedCount += 1;
      // A drop on the folded band stays beside the stretch it stands for.
      if (columns[index - 1].id === own[0].lastId) own[0].lastId = property.id;
      continue;
    }
    tracks.push(isFolded ? {key: `folded:${group.id}`, folded: group} : {key: property.id, property});
    if (last && last.group === group) {
      last.span += 1;
      last.lastId = property.id;
    } else {
      bands.push({key: `${group?.id ?? ''}:${own.length}`, group, span: 1, foldedCount: isFolded ? 1 : 0, lastId: property.id});
    }
  }
  return {tracks, bands: bands.some((b) => b.group) ? bands : []};
}

/** Where a dragged column lands. */
export interface ColumnTarget {
  id: string;
  side: 'before' | 'after';
  /** The group of the place it lands in, if any. */
  groupId?: string;
}

/**
 * Moves a column and sets its group in one edit. A view with its own column order
 * keeps the move to itself; the group belongs to the property, so it changes everywhere.
 * Only a group that exists can be joined or left. Otherwise the table shows no group to
 * move between, and the column keeps the one it names. Returns the same schema when
 * nothing changes.
 */
export function placeColumn(schema: DatabaseSchema, viewId: string, propertyId: string, target: ColumnTarget): DatabaseSchema {
  const move = (ids: string[]): string[] => {
    const rest = ids.filter((id) => id !== propertyId);
    const at = rest.indexOf(target.id);
    if (at < 0) return ids;
    rest.splice(target.side === 'after' ? at + 1 : at, 0, propertyId);
    return rest;
  };
  const exists = (groupId?: string): boolean => !!schema.propertyGroups?.some((g) => g.id === groupId);
  const properties = schema.properties.map((p) =>
    p.id === propertyId && p.groupId !== target.groupId && exists(target.groupId ?? p.groupId) ? {...p, groupId: target.groupId} : p);
  const pinned = explicitPropertyIds(schema.views.find((v) => v.id === viewId));
  const from = pinned ?? properties.map((p) => p.id);
  const to = move(from);
  if (to.every((id, i) => id === from[i]) && properties.every((p, i) => p === schema.properties[i])) return schema;
  if (pinned) {
    const visiblePropertyIds = encodeVisiblePropertyIds(to);
    return {...schema, properties, views: schema.views.map((v) => (v.id === viewId ? {...v, visiblePropertyIds} : v))};
  }
  const byId = new Map(properties.map((p) => [p.id, p]));
  return {...schema, properties: to.map((id) => byId.get(id)!)};
}

/** What a group's name offers, from its `⋯` button and from a right-click. */
const GroupNameItems: React.FC<{menu: 'context' | 'dropdown'; onRename: () => void; onDelete: () => void}> = ({menu, onRename, onDelete}) => {
  const {t} = useTranslation();
  const C = MENU_COMPONENTS[menu];
  return (
    <>
      <C.Item onSelectAfterClose={onRename}>
        <Pencil className="mr-2 h-3.5 w-3.5" /> {t('database.board.rename')}
      </C.Item>
      <C.Separator />
      <C.Item onSelectAfterClose={onDelete} className={MENU_DESTRUCTIVE_CLASS}>
        <Trash2 className="mr-2 h-3.5 w-3.5" /> {t('database.columnMenu.deletePropertyGroup')}
      </C.Item>
    </>
  );
};

/** The quiet row of group names above the column names. */
export const ColumnGroupRow: React.FC<{
  bands: ColumnBand[];
  /** The group a dragged column would join if dropped now. */
  joining?: string;
  onToggle: (groupId: string) => void;
  onRename: (groupId: string, name: string) => void;
  onDelete: (groupId: string) => void;
  /** Set while a column is being dragged. */
  onDrop?: (target: ColumnTarget) => void;
}> = ({bands, joining, onToggle, onRename, onDelete, onDrop}) => {
  const {t} = useTranslation();
  /** The band whose name is being edited, as a group in two places has two, and the name it had then. */
  const [renaming, setRenaming] = React.useState<{key: string; from: string} | null>(null);
  const row = React.useRef<HTMLTableRowElement>(null);
  const focusAfterRename = React.useRef<string | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  const dropProps = (key: string, target: ColumnTarget): React.HTMLAttributes<HTMLElement> => onDrop ? {
    onDragOver: (e) => {
      e.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver(null),
    onDrop: () => {
      setOver(null);
      onDrop(target);
    },
  } : {};
  /** Focus leaves a group before it goes: to the next group's name, or the first control of the column names. */
  const focusPast = (index: number, groupId: string): void => {
    const next = bands.findIndex((b, i) => i > index && b.group && b.group.id !== groupId);
    // The first cell of the row stands over the frozen column.
    const from = next < 0 ? row.current?.nextElementSibling : row.current?.cells[next + 1];
    from?.querySelector<HTMLElement>('button, input')?.focus({preventScroll: true});
  };
  const lit = (key: string): boolean => !!onDrop && over === key;
  return (
    <tr ref={row} className="text-left text-xs text-muted-foreground">
      <td className="sticky left-0 z-sticky border-r border-border bg-background" />
      {bands.map(({key, group, span, foldedCount, lastId}, index) => {
        const target: ColumnTarget = {id: lastId, side: 'after', groupId: group?.id};
        if (!group) return <td key={key} colSpan={span} className={cn('border-l border-border', lit(key) && 'bg-hover')} {...dropProps(key, target)} />;
        const actions = {
          onRename: () => setRenaming({key, from: group.name}),
          onDelete: () => {
            focusPast(index, group.id);
            onDelete(group.id);
          },
        };
        return (
          <ContextMenu key={key}>
            <ContextMenuTrigger asChild>
              <th
                scope="colgroup"
                colSpan={span}
                className={cn('group border-l border-border p-0 font-medium', !foldedCount && 'border-b', (lit(key) || joining === group.id) && 'bg-hover text-foreground')}
                {...dropProps(key, target)}
              >
                {/* The name stays beside the frozen first column while its columns scroll past. */}
                <div className={cn('sticky left-[220px] flex w-fit max-w-full items-center', renaming?.key === key && '*:[button]:invisible')}>
                  <button
                    ref={(button) => {
                      if (!button || renaming || focusAfterRename.current !== key) return;
                      focusAfterRename.current = null;
                      button.focus({preventScroll: true});
                    }}
                    type="button"
                    onClick={() => onToggle(group.id)}
                    aria-expanded={!foldedCount}
                    className="ob-compact flex h-6 min-w-0 items-center gap-1 pl-2 pr-1 transition-colors hover:text-foreground"
                  >
                    <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 transition-transform', !foldedCount && 'rotate-90')} aria-hidden />
                    <span className="max-w-40 truncate">{group.name}</span>
                    {foldedCount > 0 && <span className="font-normal tabular-nums">{foldedCount}</span>}
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <IconButton
                        size="inline"
                        className="text-muted-foreground/80 opacity-0 transition-[opacity,background-color,color] group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 print:hidden"
                        aria-label={t('database.columnMenu.propertyGroupOptions')}
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </IconButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className={MENU_WIDTH_MD}>
                      <GroupNameItems menu="dropdown" {...actions} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {/* Over the name rather than in its place, so no column changes width. */}
                  {renaming?.key === key && (
                    <input
                      autoFocus
                      defaultValue={renaming.from}
                      onFocus={(e) => {
                        const field = e.currentTarget;
                        field.select();
                        // It may be wider than the name, but not than the group.
                        field.style.maxWidth = `${field.closest('th')!.getBoundingClientRect().right - field.getBoundingClientRect().left}px`;
                      }}
                      onBlur={(e) => {
                        setRenaming(null);
                        const name = e.target.value.trim();
                        // An untouched field never undoes a rename made elsewhere.
                        if (name && name !== renaming.from) onRename(group.id, name);
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
                        e.stopPropagation();
                        // Focus moves to the name, which this same Enter would press.
                        e.preventDefault();
                        focusAfterRename.current = key;
                        if (e.key === 'Enter') e.currentTarget.blur();
                        else setRenaming(null);
                      }}
                      className="absolute inset-y-0 left-0 z-raised w-40 min-w-full bg-accent px-2 text-xs font-medium text-foreground outline-hidden"
                      aria-label={t('database.table.groupName')}
                    />
                  )}
                </div>
              </th>
            </ContextMenuTrigger>
            <ContextMenuContent className={MENU_WIDTH_MD}>
              <GroupNameItems menu="context" {...actions} />
            </ContextMenuContent>
          </ContextMenu>
        );
      })}
      <td className={cn('border-l border-border', lit('end') && 'bg-hover')} {...dropProps('end', {id: bands[bands.length - 1].lastId, side: 'after'})} />
    </tr>
  );
};
