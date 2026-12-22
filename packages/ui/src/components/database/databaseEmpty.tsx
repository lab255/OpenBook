import React, {createContext, useContext} from 'react';
import {Plus} from 'lucide-react';
import {applyView, type DatabaseView as DbView} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {EmptyState} from '@/components/ui/empty-state';
import {cn} from '@/lib/utils';
import {useTranslation} from '@/providers';
import type {UseDatabase} from './useDatabase';

/** Whether the reader may change the view. Filters are saved on it, so a reader can't clear them. */
export const DatabaseCanEdit = createContext(true);

/** One look for every layout with no rows. */
const DatabaseNotice: React.FC<{title: string; hint?: string; action?: React.ReactNode; className?: string}> = ({title, hint, action, className}) => (
  <EmptyState
    className={cn('px-4', className)}
    title={<span className="font-medium text-foreground">{title}</span>}
    hint={hint}
    action={action}
  />
);

/** What hides the rows: only a filter that really drops rows counts. */
export function hiddenBy(db: UseDatabase, view: DbView): 'search' | 'filters' | 'both' | null {
  if (db.rows.length === 0) return null;
  const search = db.search.trim().length > 0;
  const filters = applyView(db.rows, view, db.rollupProperties, db.rollupRows).length < db.rows.length;
  if (search && filters) return 'both';
  return search ? 'search' : 'filters';
}

/** Why a view shows no rows, with the way out. */
export const DatabaseEmpty: React.FC<{db: UseDatabase; view: DbView; onAdd?: () => void; className?: string}> = ({db, view, onAdd, className}) => {
  const {t} = useTranslation();
  const canEdit = useContext(DatabaseCanEdit);
  const cause = hiddenBy(db, view);

  if (!cause) {
    return (
      <DatabaseNotice
        title={t('database.empty.noRows')}
        className={className}
        action={canEdit && onAdd && (
          <Button variant="outline" size="sm" onClick={onAdd}>
            <Plus className="h-4 w-4" aria-hidden />
            {t('database.empty.addRow')}
          </Button>
        )}
      />
    );
  }

  const clearSearch = cause !== 'filters';
  const clearFilters = cause !== 'search' && canEdit;
  const clear = (): void => {
    if (clearSearch) db.setSearch('');
    if (clearFilters) void db.updateView(view.id, {filterRoot: undefined, filters: []});
  };
  return (
    <DatabaseNotice
      title={t('database.empty.noMatches')}
      hint={t(({search: 'database.empty.hiddenBySearch', filters: 'database.empty.hiddenByFilters', both: 'database.empty.hiddenByBoth'} as const)[cause], {count: db.rows.length})}
      className={className}
      action={(clearSearch || clearFilters) && (
        <Button variant="outline" size="sm" onClick={clear}>
          {t(clearSearch && clearFilters ? 'database.empty.clearBoth' : clearSearch ? 'database.empty.clearSearch' : 'database.empty.clearFilters')}
        </Button>
      )}
    />
  );
};

/** Grouped layouts keep their groups on screen, so the notice sits above them. */
export const GroupedEmpty: React.FC<{db: UseDatabase; view: DbView}> = ({db, view}) =>
  db.visibleRows.length === 0 && db.rows.length > 0
    ? <DatabaseEmpty db={db} view={view} className="mb-3 rounded-lg border border-dashed border-border" />
    : null;

/** Centred in the part of the table you can see, however far it scrolls sideways. */
export const TableEmptyRow: React.FC<{db: UseDatabase; view: DbView; colSpan: number}> = ({db, view, colSpan}) => (
  <tr>
    <td colSpan={colSpan} className="p-0">
      <DatabaseEmpty db={db} view={view} className="sticky left-0 w-[100cqw]" />
    </td>
  </tr>
);
/** The scroller has to be the size container that `TableEmptyRow` measures. */
export const TABLE_EMPTY_SCROLLER = '@container';
