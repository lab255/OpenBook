import {useCallback, useEffect} from 'react';
import {dismissToast, showToast} from '@/components/ui/toast';
import {useLibrary, useOptionalAccount, useTranslation} from '@/providers';
import type {Library, RemovedLibrary} from '@/providers/LibraryProvider';
import {useLibraryLabel} from './libraryName';

/** Opening another library can replace the provider of the list, and Undo goes on. */
let restore: ((removed: RemovedLibrary) => void) | null = null;
const offers = new Set<number>();
let offeredTo: string | null = null;

/** Takes a library off the list, and offers Undo for as long as the toast is there. What Undo
 *  needs is only in that toast. */
export function useRemoveLibrary(): (library: Library) => void {
  const {t} = useTranslation();
  const {removeLibrary} = useLibrary();
  const labelOf = useLibraryLabel();
  return useCallback((library) => {
    const removed = removeLibrary(library.id);
    if (!removed) return;
    offers.add(showToast({
      message: t('library.removed', {name: labelOf(library)}),
      actionLabel: t('common.undo'),
      onAction: () => restore?.(removed),
    }));
  }, [removeLibrary, labelOf, t]);
}

/** Once for the app: ends the offers when somebody else uses it. */
export function useRemovedLibraries(): void {
  const {restoreLibrary} = useLibrary();
  const person = useOptionalAccount()?.activeAccountId ?? null;
  useEffect(() => { restore = restoreLibrary; }, [restoreLibrary]);
  useEffect(() => {
    if (person !== offeredTo) {
      offers.forEach(dismissToast);
      offers.clear();
    }
    offeredTo = person;
  }, [person]);
}
