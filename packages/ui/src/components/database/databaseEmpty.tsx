import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef} from 'react';
import {Plus} from 'lucide-react';
import {applyView, type DatabaseView as DbView} from '@book.dev/sdk';
import {Button} from '@/components/ui/button';
import {EmptyState} from '@/components/ui/empty-state';
import {dismissToast, showToast} from '@/components/ui/toast';
import {cn} from '@/lib/utils';
import {useTranslation} from '@/providers';
import type {UseDatabase} from './useDatabase';

interface Recovery {
  /** Filters are saved on the view, so someone who can't edit can't clear them. */
  canEdit: boolean;
  clear: (view: DbView, what: {search: boolean; filters: boolean}) => void;
}
const RecoveryContext = createContext<Recovery>({canEdit: false, clear: () => {}});

/**
 * Brings hidden rows back. The notice unmounts as soon as they return, so this
 * wraps the view to own what comes after: focus, and Undo for the saved filters.
 */
export const DatabaseRecovery: React.FC<{
  db: UseDatabase;
  canEdit: boolean;
  searchRef: React.RefObject<HTMLInputElement | null>;
  children: React.ReactNode;
}> = ({db, canEdit, searchRef, children}) => {
  const {t} = useTranslation();
  // `updateView` saves the whole schema it was rendered with. Undo has to go
  // through the latest one, or it would revert edits made since.
  const latest = useRef(db);
  useEffect(() => {
    latest.current = db;
  }, [db]);
  const undo = useRef<{toast: number; viewId: string; cleared: boolean} | null>(null);
  const dropUndo = useCallback(() => {
    if (undo.current) dismissToast(undo.current.toast);
    undo.current = null;
  }, []);
  // Past this database there is no live schema to restore into.
  const databaseId = db.database?.id;
  useEffect(() => dropUndo, [databaseId, dropUndo]);
  // Once the view has new filters, or is gone, Undo would overwrite them.
  const views = db.database?.schema.views;
  useEffect(() => {
    if (!undo.current) return;
    const view = views?.find((v) => v.id === undo.current?.viewId);
    if (view && !view.filterRoot?.filters.length && !view.filters?.length) undo.current.cleared = true;
    else if (!view || undo.current.cleared) dropUndo();
  }, [views, dropUndo]);

  const clear = useCallback<Recovery['clear']>((view, what) => {
    // On touch, focusing the field would open the keyboard over the rows.
    const focusSearch = (): void => {
      if (!window.matchMedia?.('(pointer: coarse)').matches) searchRef.current?.focus();
    };
    if (what.search) latest.current.setSearch('');
    if (what.filters) {
      const {filterRoot, filters} = view;
      void latest.current.updateView(view.id, {filterRoot: undefined, filters: []});
      dropUndo();
      const toast = showToast({
        message: t('database.empty.filtersCleared'),
        actionLabel: t('common.undo'),
        onAction: () => {
          void latest.current.updateView(view.id, {filterRoot, filters});
          focusSearch();
        },
      });
      undo.current = {toast, viewId: view.id, cleared: false};
    }
    focusSearch();
  }, [dropUndo, searchRef, t]);

  const value = useMemo(() => ({canEdit, clear}), [canEdit, clear]);
  return <RecoveryContext.Provider value={value}>{children}</RecoveryContext.Provider>;
};

/** One look for every layout with no rows. */
const DatabaseNotice: React.FC<{title: string; hint?: string; action?: React.ReactNode; className?: string}> = ({title, hint, action, className}) => (
  <EmptyState
    className={cn('px-4', className)}
    title={<span className="font-medium text-foreground">{title}</span>}
    hint={hint}
    action={action}
  />
);

/** What leaves the view empty, and how many rows it hides. Filters that let rows
 *  through are not to blame: the search hides those, and clearing it is enough. */
export function hiddenBy(db: UseDatabase, view: DbView): {cause: 'search' | 'filters' | 'both'; count: number} | null {
  if (db.rows.length === 0) return null;
  const filtered = applyView(db.rows, view, db.rollupProperties, db.rollupRows).length;
  if (filtered > 0) return {cause: 'search', count: filtered};
  return {cause: db.search.trim() ? 'both' : 'filters', count: db.rows.length};
}

/** Why a view shows no rows, with the way out. */
export const DatabaseEmpty: React.FC<{db: UseDatabase; view: DbView; onAdd?: () => void; className?: string}> = ({db, view, onAdd, className}) => {
  const {t} = useTranslation();
  const {canEdit, clear} = useContext(RecoveryContext);
  const hidden = hiddenBy(db, view);

  if (!hidden) {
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

  const {cause, count} = hidden;
  const clearSearch = cause !== 'filters';
  const clearFilters = cause !== 'search' && canEdit;
  return (
    <DatabaseNotice
      title={t('database.empty.noMatches')}
      hint={t(({search: 'database.empty.hiddenBySearch', filters: 'database.empty.hiddenByFilters', both: 'database.empty.hiddenByBoth'} as const)[cause], {count})}
      className={className}
      action={(clearSearch || clearFilters) && (
        <Button variant="outline" size="sm" onClick={() => clear(view, {search: clearSearch, filters: clearFilters})}>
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
