import {pageDocActions, pageDocActionsVersion, subscribePageDocActions} from '@/lib/pageDocActions';
import {Button} from '@/components/ui/button';
import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import {useEffect, useState, useSyncExternalStore, type ReactNode} from 'react';
import {Globe, Link2, Presentation, Share2, Star} from 'lucide-react';
import {useForwarding, useHud, useNavigation, useTranslation} from '@/providers';
import {useData} from '@/data';
import {IconButton} from '@/components/ui/icon-button';
import NavContextMenu from '@/components/NavContextMenu';
import {useSharingCapability} from '@/components/ShareDialog';
import {requestShareDialog} from '@/lib/shareDialog';
import {useCopyPageLink} from '@/lib/useCopyPageLink';
import {isFavorite, subscribeFavorites, toggleFavorite} from '@/lib/favorites';
import {SAVE_PROBLEM, SAVE_PROGRESS} from '@/screens/page-app-classes';
import {pageSaveStatus, pageSaveStatusVersion, subscribePageSaveStatus} from '@/lib/pageSaveStatus';
import {FLOW_PANE_ID, HOME_PAGE_ID} from '@/lib/homePage';
import {cn} from '@/lib/utils';
import type {TKey} from '@/i18n';

const STATUS_LABEL: Record<string, TKey | ''> = {
  idle: '',
  saving: 'page.saving',
  saved: 'page.saved',
  'save failed': 'page.saveFailed',
  trashed: 'page.saveTrashed',
  conflict: 'page.saveConflict',
};

/**
 * The page-actions cluster for one page: last-saved status, a copy-link button,
 * a favourite star, then the "…" actions menu. It acts on the given
 * {@link pageId}, so the nav bar mounts one for the primary page and the split
 * pane mounts its own for the right pane — each owns its page's actions.
 *
 * The save status and the published globe come and go, so they sit left of every
 * button, including the ones passed as `children`; nothing moves when they appear.
 */
export default function PageActionsCluster({pageId, children}: {pageId: string | null; children?: ReactNode}) {
  const {t} = useTranslation();
  const {pages} = useNavigation();
  const {setHud} = useHud();

  const targetPageId = pageId;
  const actionable = !!targetPageId && targetPageId !== HOME_PAGE_ID && targetPageId !== FLOW_PANE_ID;
  // Present applies to document pages, not database hosts (same gate as the
  // "…" menu's Present submenu). Derived from the nav list — it can briefly
  // lag a just-created DB page; self-heals on the next page-list refresh.
  const isDatabase = actionable && !!pages.find((p) => p.id === targetPageId)?.hostedDatabaseId;
  const canPresent = actionable && !isDatabase;

  useSyncExternalStore(subscribePageSaveStatus, pageSaveStatusVersion, pageSaveStatusVersion);
  const status = pageSaveStatus(targetPageId);
  const statusKey = STATUS_LABEL[status];
  const problem = status === 'save failed' || status === 'trashed' || status === 'conflict';
  useSyncExternalStore(subscribePageDocActions, pageDocActionsVersion, pageDocActionsVersion);
  const recovery = pageDocActions(targetPageId)?.conflict;

  const fav = useSyncExternalStore(
    subscribeFavorites,
    () => actionable && isFavorite(targetPageId!),
    () => false,
  );

  // The Share control shows whenever the server supports sharing — a
  // non-manager gets the read-only "who can access" view instead of nothing.
  const sharing = useSharingCapability();
  // Guards the desktop dead-link case (SHR-1): copy on an unpublished desktop
  // toasts + points at publishing rather than silently copying a dead link.
  const copyLink = useCopyPageLink();

  return (
    <div className="flex items-center gap-0.5">
      <div className={problem ? SAVE_PROBLEM : 'contents'}>
        {statusKey && (
          <span
            className={cn('px-1.5 text-xs text-muted-foreground transition-opacity', problem ? 'text-destructive' : SAVE_PROGRESS)}
            aria-live="polite"
          >
            {t(statusKey)}
          </span>
        )}
        {recovery && <>
          <Button variant="ghost" size="sm" onClick={() => { void recovery.exportLocal(); }}>{t('page.conflictExport')}</Button>
          <Button variant="ghost" size="sm" onClick={() => { void recovery.reload(); }}>{t('page.conflictReload')}</Button>
        </>}
      </div>
      {/* At-a-glance "this page is live at your address" indicator (GATE-6). Only
          renders (and only fetches) while the library is actually published; a
          click opens the Share dialog, where the page can be unpublished or its
          audience changed. */}
      {actionable && sharing.supported && <PagePublishIndicator pageId={targetPageId!} />}
      {children}
      {/* Present (IA-8): a visible one-click way into the slide deck — it was
          buried in the "…" submenu + palette. Click = full-screen deck (the
          primary action); the presenter console stays in the "…" ▸ Present
          submenu. Hidden (not disabled) on database hosts, like the submenu. */}
      {canPresent && (
        <IconButton
          onClick={() =>
            setHud((d) => {
              d.present = {open: true, mode: 'fullscreen', pageId: targetPageId!};
              return d;
            })
          }
          aria-label={t('page.present')}
          title={t('command.presentFull')}
        >
          <Presentation className="h-4 w-4" />
        </IconButton>
      )}
      {/* The server's answer arrives after the page. Until then the button is
          there and works, like Share in the "…" menu, so the others don't move. */}
      {actionable && sharing.supported !== false && (
        <IconButton
          onClick={() => requestShareDialog(targetPageId!)}
          aria-label={t('share.open')}
          title={t('share.open')}
        >
          <Share2 className="h-4 w-4" />
        </IconButton>
      )}
      <IconButton
        disabled={!actionable}
        onClick={() => targetPageId && copyLink(targetPageId)}
        aria-label={t('menu.copyLink')}
        title={t('menu.copyLink')}
      >
        <Link2 className="h-4 w-4" />
      </IconButton>
      <IconButton
        disabled={!actionable}
        onClick={() => targetPageId && toggleFavorite(targetPageId)}
        aria-label={fav ? t('menu.unfavorite') : t('menu.favorite')}
        title={fav ? t('menu.unfavorite') : t('menu.favorite')}
        className={cn(fav && 'text-primary hover:text-primary')}
      >
        <Star className={cn('h-4 w-4', fav && 'fill-current')} />
      </IconButton>
      <NavContextMenu pageId={targetPageId} />
    </div>
  );
}

/**
 * The titlebar "Published" indicator (GATE-6). Renders a live-status Globe only
 * when the page is actually reachable at the site address: the library is
 * published (`publishedHost`), the address serves public pages to signed-out
 * visitors (`public`/`published` scope), and this page's own visibility is
 * `public`. Clicking opens the Share dialog to change or revoke it.
 *
 * Deliberately keyed on the page's EXPLICIT `public` scope, not the resolved
 * `inherit` default — that keeps this to a single cheap `getPageVisibility` read
 * with no extra instance probe, and the Share dialog owns the nuanced effective
 * story. The fetch is gated on `publishedHost`, so an unpublished library (every
 * web build, most desktop) does no work here.
 */
function PagePublishIndicator({pageId}: {pageId: string}) {
  const {t} = useTranslation();
  const client = useData();
  const {publishedHost, siteVisibility} = useForwarding();
  const siteServesPublic = siteVisibility === 'public' || siteVisibility === 'published';
  const [isPublic, setIsPublic] = useState(false);

  useEffect(() => {
    if (!publishedHost || !siteServesPublic) {
      setIsPublic(false);
      return;
    }
    let live = true;
    client
      .getPageVisibility(pageId)
      .then((settings) => live && setIsPublic(settings?.visibility === 'public'))
      .catch(() => live && setIsPublic(false));
    return () => {
      live = false;
    };
  }, [client, pageId, publishedHost, siteServesPublic]);

  if (!publishedHost || !siteServesPublic || !isPublic) return null;
  const label = t('page.publishedAt', {host: publishedHost});
  return (
    <IconButton
      onClick={() => requestShareDialog(pageId)}
      aria-label={label}
      title={label}
      className={cn(STATUS_INK_CLASS.ok, 'hover:text-[var(--data-green-chip-fg)]')}
    >
      <Globe className="h-4 w-4" />
    </IconButton>
  );
}
