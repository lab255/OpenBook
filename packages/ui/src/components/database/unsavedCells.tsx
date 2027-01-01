import {useSyncExternalStore} from 'react';
import {useOptionalData} from '@/data/DataProvider';
import {useNetworkViewOnly} from '@/lib/networkView';
import {RotateCw} from 'lucide-react';
import type {DatabaseRow} from '@book.dev/sdk';
import {IconButton} from '@/components/ui/icon-button';
import {watchPerson} from '@/lib/person';
import {isHere, isValueStuck, originOf, tryValuesAgain, watchProperties, type Origin} from '@/lib/unsavedProperties';
import {cn} from '@/lib/utils';
import {KEPT_VALUE} from '@/screens/page-app-classes';
import {t as bareT} from '@/i18n';
import {useTranslation} from '@/providers';

/**
 * What was put into a database's cells and refused, because the library, its database or the row
 * can only be read. Nothing saved it, so the rows keep the library's own value, and the cell goes
 * on showing this one, marked, until one is saved there or the connection ends.
 */
interface UnsavedCell {
  value: unknown;
  /** What stands in the way, if it isn't the row itself. */
  why?: string;
}

/** Nobody but who put it in sees it. */
const cells = new WeakMap<object, Map<string, {cell: UnsavedCell; from: Origin}>>();
const listeners = new Set<() => void>();
const keyOf = (rowId: string, propertyId: string): string => `${rowId}:${propertyId}`;

/** Text fields report their value whenever they are left, trimmed or as a number. */
const comparable = (value: unknown): string =>
  value == null || value === false || (Array.isArray(value) && value.length === 0) ? ''
    : typeof value === 'object' ? JSON.stringify(value) : String(value).trim();

/** Keep `value` for the cell to show, unless it is what the library has anyway. */
export function keepUnsavedCell(client: object, rowId: string, propertyId: string, saved: unknown, value: unknown, why?: string): void {
  const kept = cells.get(client) ?? new Map<string, {cell: UnsavedCell; from: Origin}>();
  const key = keyOf(rowId, propertyId);
  const before = unsavedCell(client, rowId, propertyId);
  if (comparable(value) === comparable(before ? before.value : saved)) return;
  cells.set(client, kept.set(key, {cell: {value, why}, from: originOf(client)}));
  listeners.forEach((listener) => listener());
}

export const unsavedCell = (client: object, rowId: string, propertyId: string): UnsavedCell | undefined => {
  const kept = cells.get(client)?.get(keyOf(rowId, propertyId));
  return kept && isHere(kept.from) ? kept.cell : undefined;
};

/** What was put in last was saved there, so nothing is unsaved any more. */
export function dropUnsavedCell(client: object, rowId: string, propertyId: string): void {
  if (cells.get(client)?.delete(keyOf(rowId, propertyId))) listeners.forEach((listener) => listener());
}

/**
 * Changes on their way to the library. A second one to the same cell starts from a value that
 * only this screen has, so what the library has is remembered until every one is answered.
 */
export class SentChanges {
  private readonly cells = new Map<string, {saved: unknown; latest: unknown; waiting: number}>();

  /** `shown` is what the row had before this change. */
  sent(rowId: string, propertyId: string, shown: unknown, value: unknown): void {
    const key = keyOf(rowId, propertyId);
    const cell = this.cells.get(key) ?? {saved: shown, latest: value, waiting: 0};
    this.cells.set(key, {saved: cell.saved, latest: value, waiting: cell.waiting + 1});
  }

  /** What the library has, and what was put in last. More answers are to come. */
  now(rowId: string, propertyId: string): {saved: unknown; latest: unknown} {
    return this.cells.get(keyOf(rowId, propertyId))!;
  }

  /** Whether this is what was put in last. Something newer can still be on its way, or refused. */
  accepted(rowId: string, propertyId: string, value: unknown): boolean {
    const cell = this.answered(rowId, propertyId);
    cell.saved = value;
    return comparable(value) === comparable(cell.latest);
  }

  /** What the library has, and what was put in last. */
  refused(rowId: string, propertyId: string): {saved: unknown; latest: unknown} {
    return this.answered(rowId, propertyId);
  }

  private answered(rowId: string, propertyId: string): {saved: unknown; latest: unknown} {
    const key = keyOf(rowId, propertyId);
    const cell = this.cells.get(key)!;
    cell.waiting -= 1;
    if (cell.waiting === 0) this.cells.delete(key);
    return cell;
  }
}

const listen = (listener: () => void) => {
  listeners.add(listener);
  const stop = watchPerson(listener);
  return () => { listeners.delete(listener); stop(); };
};

export function useUnsavedCell(rowId: string, propertyId: string): UnsavedCell | undefined {
  const client = useOptionalData();
  return useSyncExternalStore(listen, () => client ? unsavedCell(client, rowId, propertyId) : undefined, () => undefined);
}

/** Stands next to such a value. */
export function UnsavedMark({why}: {why?: string}) {
  const {t} = useTranslation();
  const viewOnly = useNetworkViewOnly();
  return (
    <span data-unsaved title={why ?? t(viewOnly ? 'networkView.notSaved' : 'unsaved.cell')} className="shrink-0 whitespace-nowrap pr-2 text-xs text-destructive">
      {t('networkView.mark')}
    </span>
  );
}

/** Whether a value couldn't be saved so far. It shows, and is tried again. */
export const useKeptValue = (rowId: string, propertyId: string): boolean =>
  useSyncExternalStore(watchProperties, () => isValueStuck(rowId, propertyId), () => false);

/** Lies over the end of such a cell, so that nothing moves. The cell around it is coloured. */
export function KeptMark({rowId, propertyId, pinned}: {rowId: string; propertyId: string; pinned?: boolean}) {
  const {t} = useTranslation();
  if (!useKeptValue(rowId, propertyId)) return null;
  return (
    <span data-kept="" className={pinned ? KEPT_VALUE.markPinned : KEPT_VALUE.mark}>
      <IconButton size="sm" className={KEPT_VALUE.retry} aria-label={t('unsaved.retry')} title={t('unsaved.retry')} onClick={() => tryValuesAgain(rowId)}>
        <RotateCw className="h-3.5 w-3.5" />
      </IconButton>
    </span>
  );
}

/** A row's name on a card or a bar. Those can't show which value isn't saved, so the name is red. */
export function RowName({row, className}: {row: Pick<DatabaseRow, 'id' | 'name'>; className?: string}) {
  const kept = useSyncExternalStore(watchProperties, () => isValueStuck(row.id), () => false);
  return (
    <span className={cn('truncate', className, kept && 'text-destructive')} title={kept ? bareT('networkView.mark') : undefined}>
      {row.name?.trim() || bareT('common.untitled')}{kept && <span className="sr-only">, {bareT('networkView.mark')}</span>}
    </span>
  );
}
