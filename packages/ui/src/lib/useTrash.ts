import {useCallback, useState} from 'react';
import {showToast} from '@/components/ui/toast';
import type {PageMeta, TrashOperationBlockedError} from '@book.dev/sdk';
import {useData} from '@/data';
import {useLibraryRights} from '@/lib/rights';
import {useConfirm, useTranslation} from '@/providers';
import {t as bareT} from '@/i18n';

const displayName = (name: string | null): string =>
  name && name.trim().length > 0 ? name : bareT('common.untitled');

export interface TrashController {
  items: PageMeta[];
  loading: boolean;
  /** The id of the item currently being restored/purged, `'__all__'` while
   *  emptying, or `null` when idle — so a row (or the whole view) can disable. */
  busy: string | null;
  /** Re-list the trashed pages from the store. */
  refresh: () => Promise<void>;
  /** Restore a page; `onRestored` runs with the restored page (e.g. to navigate). */
  restore: (id: string) => Promise<void>;
  /** Permanently delete a page (guarded by a confirm). */
  purge: (item: PageMeta) => Promise<void>;
  /** Permanently delete everything in the trash (guarded by a confirm). Only for whoever can
   *  change the library, because it is everybody's. */
  emptyTrash?: () => Promise<void>;
}

/**
 * The trash's data + actions, shared by the quick {@link TrashDialog} overlay and
 * the full-page `?page=trash` view ({@link TrashScreen}) so both stay in lockstep.
 * Pass `onRestored` to react to a restore with the recovered page's id (the dialog
 * closes itself and navigates; the screen just navigates to it).
 */
export function useTrash(onRestored?: (pageId: string) => void): TrashController {
  const client = useData();
  const confirm = useConfirm();
  const {t} = useTranslation();
  const {change} = useLibraryRights();
  const [items, setItems] = useState<PageMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const explain = useCallback((error: unknown): string => {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'trash-blocked') {
      const blocked = error as TrashOperationBlockedError;
      return blocked.reason === 'ancestor' ? t('trash.blockedAncestor')
        : blocked.page ? t('trash.blockedLive', {page: displayName(blocked.page.name)}) : t('trash.blockedInaccessible');
    }
    return error instanceof Error ? error.message : String(error);
  }, [t]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const all = await client.listTrash();
      // A reader sees more in there than they may put back.
      const mine = change || !client.getMyPageAccess ? null
        : await Promise.all(all.map(({id}) => client.getMyPageAccess!(id, {again: true}).then((access) => !!access?.edit, () => false)));
      setItems(mine ? all.filter((_, index) => mine[index]) : all);
    } finally {
      setLoading(false);
    }
  }, [client, change]);

  const restore = useCallback(
    async (id: string) => {
      setBusy(id);
      try {
        const page = await client.restorePage(id);
        await refresh();
        if (page) onRestored?.(page.id);
      } catch (error) {
        showToast({message: explain(error)});
      } finally {
        setBusy(null);
      }
    },
    [client, refresh, onRestored, explain],
  );

  const purge = useCallback(
    async (item: PageMeta) => {
      const ok = await confirm({
        title: t('trash.purgeTitle', {page: displayName(item.name)}),
        description: t('trash.cannotUndo'),
        confirmText: t('trash.deleteForever'),
        destructive: true,
      });
      if (!ok) return;
      setBusy(item.id);
      try {
        await client.purgePage(item.id);
        await refresh();
      } catch (error) {
        showToast({message: explain(error)});
      } finally {
        setBusy(null);
      }
    },
    [client, refresh, confirm, t, explain],
  );

  const emptyTrash = useCallback(async () => {
    const ok = await confirm({
      title: t('trash.emptyTitle'),
      description: t('trash.emptyBody'),
      confirmText: t('trash.emptyTrash'),
      destructive: true,
    });
    if (!ok) return;
    setBusy('__all__');
    try {
      const result = client.emptyTrashDetails ? await client.emptyTrashDetails()
        : {purged: await client.emptyTrash(), blockedCount: 0, blocked: []};
      await refresh();
      if (result.blockedCount) {
        const names = result.blocked.slice(0, 5).map(page => displayName(page.name));
        if (result.blockedCount > names.length) names.push(t('trash.moreNames', {count: result.blockedCount - names.length}));
        showToast({message: t('trash.blockedBulk', {count: result.blockedCount, pages: names.join(', ')})});
      }
    } catch (error) {
      showToast({message: explain(error)});
    } finally {
      setBusy(null);
    }
  }, [client, refresh, confirm, t, explain]);

  return {items, loading, busy, refresh, restore, purge, emptyTrash: change ? emptyTrash : undefined};
}
