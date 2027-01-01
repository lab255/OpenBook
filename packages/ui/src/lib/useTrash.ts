import {useCallback, useRef, useState} from 'react';
import {showToast} from '@/components/ui/toast';
import type {DataClient, PageMeta, TrashOperationBlockedError} from '@book.dev/sdk';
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
  /** Permanently delete a page (guarded by a confirm). Not from a computer that connects directly. */
  purge?: (item: PageMeta) => Promise<void>;
  /** Permanently delete everything in the trash (guarded by a confirm). Only for whoever
   *  manages the library, because it is everybody's. */
  emptyTrash?: () => Promise<void>;
}

/** How many pages are asked about at the same time. */
const AT_ONCE = 6;

/** The pages that whoever is here may put back: a reader sees more in the trash than that.
 *  `known` keeps the answers, so that the next look asks only about what is new. */
async function whatIsTheirs(client: DataClient, all: PageMeta[], known: Map<string, boolean>): Promise<PageMeta[]> {
  const ask = all.filter(({id}) => !known.has(id));
  const next = async (): Promise<void> => {
    for (let page = ask.shift(); page; page = ask.shift()) {
      const {id} = page;
      // Without an answer the page stays in the list. The server still decides.
      await client.getMyPageAccess!(id, {again: true}).then((access) => known.set(id, !!access?.edit), () => undefined);
    }
  };
  await Promise.all(Array.from({length: AT_ONCE}, next));
  return all.filter(({id}) => known.get(id) !== false);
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
  const {change, manage, erase, settled} = useLibraryRights();
  const theirs = useRef(new Map<string, boolean>());
  const latest = useRef(0);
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

  const list = useCallback(async () => {
    // A slower look from before must not bring back what is gone since.
    const look = ++latest.current;
    setLoading(true);
    // Who is here decides what to ask. This is called again once that is known.
    if (!settled) return;
    try {
      const all = await client.listTrash();
      const mine = change || !client.getMyPageAccess ? all : await whatIsTheirs(client, all, theirs.current);
      if (look === latest.current) setItems(mine);
    } finally {
      if (look === latest.current) setLoading(false);
    }
  }, [client, change, settled]);
  const refresh = useCallback(() => {
    theirs.current = new Map();
    return list();
  }, [list]);

  const restore = useCallback(
    async (id: string) => {
      setBusy(id);
      try {
        const page = await client.restorePage(id);
        await list();
        if (page) onRestored?.(page.id);
      } catch (error) {
        showToast({message: explain(error)});
      } finally {
        setBusy(null);
      }
    },
    [client, list, onRestored, explain],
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
        await list();
      } catch (error) {
        showToast({message: explain(error)});
      } finally {
        setBusy(null);
      }
    },
    [client, list, confirm, t, explain],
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
      await list();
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
  }, [client, list, confirm, t, explain]);

  return {items, loading, busy, refresh, restore, purge: erase ? purge : undefined, emptyTrash: manage ? emptyTrash : undefined};
}
