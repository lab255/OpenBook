import {pageDocActions, pageDocActionsVersion, subscribePageDocActions} from '@/lib/pageDocActions';
import {Button} from '@/components/ui/button';
import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import {useEffect, useRef, useState, useSyncExternalStore, type ReactNode} from 'react';
import {Check, Globe, Link2, Presentation, Share2, Star, TriangleAlert} from 'lucide-react';
import {useHud, useNavigation, useTranslation} from '@/providers';
import {useOptionalAccount} from '@/providers/AccountProvider';
import {accountPerson} from '@/components/account/accountPerson';
import {useOpenAddress} from '@/lib/useOpenAddress';
import {useData} from '@/data';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {IconButton} from '@/components/ui/icon-button';
import type {NewPage} from '@/lib/newPage';
import type {Assistant} from '@/components/useAssistant';
import NavContextMenu from '@/components/NavContextMenu';
import {useSharingCapability} from '@/components/ShareDialog';
import {requestShareDialog} from '@/lib/shareDialog';
import {effectiveScope} from '@/lib/sharePages';
import {useCopyPageLink} from '@/lib/useCopyPageLink';
import {useNetworkViewOnly} from '@/lib/networkView';
import {useRights} from '@/lib/rights';
import {isFavorite, subscribeFavorites, toggleFavorite} from '@/lib/favorites';
import {HEADER_FOLDS, HEADER_FOLDS_ON_TOUCH, HEADER_GIVES_WAY, PUBLISHED_SHARE_ICON, SAVE_STATUS} from '@/screens/page-app-classes';
import {pageSaveStatus, pageSaveStatusVersion, subscribePageSaveStatus, type SaveStatus} from '@/lib/pageSaveStatus';
import {FLOW_PANE_ID, HOME_PAGE_ID} from '@/lib/homePage';
import {cn} from '@/lib/utils';
import type {TKey} from '@/i18n';

const PUBLISHED_INK = cn(STATUS_INK_CLASS.ok, 'hover:text-[var(--data-green-chip-fg)]');

const STATUS_LABEL: Record<string, TKey | ''> = {
  idle: '',
  saving: 'page.saving',
  saved: 'page.saved',
  'save failed': 'page.saveFailed',
  trashed: 'page.saveTrashed',
  conflict: 'page.saveConflict',
  'view only': 'networkView.unsaved',
  'not yours': 'unsaved.otherAccount',
};

const isProblem = (status: SaveStatus): boolean => status === 'save failed' || status === 'trashed' || status === 'conflict' || status === 'view only' || status === 'not yours';

/** A failed save retries by itself every few seconds. The problem stays up until a save
 *  succeeds, or it would blink with every try and close its menu. */
function useSettledStatus(pageId: string | null): SaveStatus {
  const status = pageSaveStatus(pageId);
  const [problem, setProblem] = useState<{pageId: string | null; status: SaveStatus} | null>(null);
  const held = status === 'saving' && problem?.pageId === pageId ? problem : isProblem(status) ? {pageId, status} : null;
  if (held?.status !== problem?.status || held?.pageId !== problem?.pageId) setProblem(held);
  return held?.status ?? status;
}

/**
 * The page-actions cluster for one page: last-saved status, a copy-link button,
 * a favourite star, then the "…" actions menu. It acts on the given
 * {@link pageId}, so the nav bar mounts one for the primary page and the split
 * pane mounts its own for the right pane — each owns its page's actions.
 *
 * The save status and the published globe come and go, so they sit left of every
 * button, including the ones passed as `children`; nothing moves when they appear.
 *
 * `arriving` is a new page that the library doesn't have yet: every button has its place already.
 */
export default function PageActionsCluster({pageId, arriving, assistant, children}: {pageId: string | null; arriving?: NewPage; assistant?: Assistant | null; children?: ReactNode}) {
  const {t} = useTranslation();
  const {pages, inWindowTabs, splitOpen} = useNavigation();
  const {setHud} = useHud();

  const targetPageId = pageId;
  const actionable = !!targetPageId && targetPageId !== HOME_PAGE_ID && targetPageId !== FLOW_PANE_ID;
  // Present applies to document pages, not database hosts (same gate as the
  // "…" menu's Present submenu). Derived from the nav list — it can briefly
  // lag a just-created DB page; self-heals on the next page-list refresh.
  const isDatabase = actionable && !!pages.find((p) => p.id === targetPageId)?.hostedDatabaseId;
  const canPresent = arriving ? !arriving.database : actionable && !isDatabase;

  useSyncExternalStore(subscribePageSaveStatus, pageSaveStatusVersion, pageSaveStatusVersion);
  const status = useSettledStatus(targetPageId);
  const viewOnly = useNetworkViewOnly();
  const {settled, can} = useRights(targetPageId);
  const reads = settled && !can('edit');
  const problem = isProblem(status);
  const statusKey = reads && !problem ? '' : STATUS_LABEL[status];
  const long = problem && status !== 'save failed';
  useSyncExternalStore(subscribePageDocActions, pageDocActionsVersion, pageDocActionsVersion);
  const recovery = pageDocActions(targetPageId)?.conflict;

  // Changes of another account: by the name the app shows for it, as long as it does.
  const account = useOptionalAccount();
  const author = account?.accounts.find(({subject}) => subject !== undefined && subject === recovery?.typedBy);
  const whose = author && accountPerson(author, t).label;
  const statusText = !statusKey ? '' : whose ? t('unsaved.byAccount', {name: whose}) : t(status === 'view only' && !viewOnly ? 'unsaved.refused' : statusKey);
  const elses = status === 'not yours';
  const reloadText = t(elses ? 'unsaved.discard' : 'page.conflictReload');
  const problemMenu = (
    <DropdownMenuContent align="end" className={SAVE_STATUS.menu}>
      <DropdownMenuLabel className={SAVE_STATUS.message}>{statusText}</DropdownMenuLabel>
      {account && author && author.id !== account.activeAccountId && (
        <DropdownMenuItem onSelect={() => account.setActiveAccount(author.id)}>{t('account.switcher.switchTo', {name: whose!})}</DropdownMenuItem>
      )}
      {recovery && <>
        {recovery.exportLocal && <DropdownMenuItem onSelect={() => { void recovery.exportLocal?.(); }}>{t('page.conflictExport')}</DropdownMenuItem>}
        {recovery.reload && <DropdownMenuItem onSelectAfterClose={() => { void recovery.reload?.(whose); }}>{reloadText}</DropdownMenuItem>}
      </>}
    </DropdownMenuContent>
  );

  const fav = useSyncExternalStore(
    subscribeFavorites,
    () => actionable && isFavorite(targetPageId!),
    () => false,
  );

  // The people of the library who don't manage sharing see who can open the page.
  const sharing = useSharingCapability();
  const shares = can('member') && sharing.supported !== false;
  const published = usePublishedLabel(actionable && shares && sharing.supported ? targetPageId : null);
  // Guards the desktop dead-link case (SHR-1): copy on an unpublished desktop
  // toasts + points at publishing rather than silently copying a dead link.
  const copyLink = useCopyPageLink();
  // A new object for each copy, so that copying again starts the time again.
  const [lastCopy, setLastCopy] = useState<{pageId: string} | null>(null);
  const copied = !!lastCopy && lastCopy.pageId === targetPageId;
  useEffect(() => {
    if (!lastCopy) return;
    const timer = window.setTimeout(() => setLastCopy(null), 1500); // as in the share dialog
    return () => window.clearTimeout(timer);
  }, [lastCopy]);
  // CSS folds the buttons into "…" by the header's width; the menu asks what it did.
  const copyRef = useRef<HTMLButtonElement>(null);
  const isFolded = (): boolean => !!copyRef.current && getComputedStyle(copyRef.current).display === 'none';

  return (
    <div className="flex items-center gap-0.5">
      {statusKey && (
        <span
          className={cn('px-1.5 text-xs text-muted-foreground transition-opacity', problem && 'text-destructive', elses ? 'sr-only' : long ? SAVE_STATUS.long : SAVE_STATUS.short)}
          aria-live="polite"
        >
          {statusText}
        </span>
      )}
      {/* That sentence and its actions need more room than a header has, so they are in a menu. */}
      {elses && (
        <span className={SAVE_STATUS.actions}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className={SAVE_STATUS.icon}>
                <TriangleAlert className="h-4 w-4" />
                <span className={SAVE_STATUS.who}>{whose ? t('unsaved.shortBy', {name: whose}) : t('unsaved.shortOther')}</span>
              </Button>
            </DropdownMenuTrigger>
            {problemMenu}
          </DropdownMenu>
        </span>
      )}
      {recovery && !elses && (
        <span className={SAVE_STATUS.actions}>
          {recovery.exportLocal && <Button variant="ghost" size="sm" onClick={() => { void recovery.exportLocal?.(); }}>{t('page.conflictExport')}</Button>}
          {recovery.reload && <Button variant="ghost" size="sm" onClick={() => { void recovery.reload?.(); }}>{reloadText}</Button>}
        </span>
      )}
      {/* At-a-glance "this page is live at your address" indicator (GATE-6). Only
          renders (and only fetches) while the library is actually published; a
          click opens the Share dialog, where the page can be unpublished or its
          audience changed. */}
      {published && (
        <IconButton
          onClick={() => requestShareDialog(targetPageId!)}
          aria-label={published}
          title={published}
          className={cn(PUBLISHED_INK, HEADER_GIVES_WAY)}
        >
          <Globe className="h-4 w-4" />
        </IconButton>
      )}
      {/* Opening a split narrows this header, so the button that closes it stays. */}
      <div className={cn('contents', splitOpen ? HEADER_FOLDS_ON_TOUCH : HEADER_FOLDS)}>{children}</div>
      {/* A narrow header has no room for the text, so a problem takes Present's place
          as an icon, and its menu says what the text would. Present is also in "…". */}
      {problem && statusKey && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton aria-label={statusText} title={statusText} className={cn(SAVE_STATUS.icon, long ? SAVE_STATUS.longIcon : SAVE_STATUS.shortIcon)}>
              <TriangleAlert className="h-4 w-4" />
            </IconButton>
          </DropdownMenuTrigger>
          {problemMenu}
        </DropdownMenu>
      )}
      {/* Present (IA-8): a visible one-click way into the slide deck — it was
          buried in the "…" submenu + palette. Click = full-screen deck (the
          primary action); the presenter console stays in the "…" ▸ Present
          submenu. Hidden (not disabled) on database hosts, like the submenu. */}
      {canPresent && (
        <IconButton
          disabled={!actionable}
          onClick={() =>
            setHud((d) => {
              d.present = {open: true, mode: 'fullscreen', pageId: targetPageId!};
              return d;
            })
          }
          aria-label={t('page.present')}
          title={t('command.presentFull')}
          className={cn(HEADER_FOLDS, problem && HEADER_GIVES_WAY)}
        >
          <Presentation className="h-4 w-4" />
        </IconButton>
      )}
      {/* Until it is known who is here its place is kept, so the others don't move. */}
      {(actionable || arriving) && !shares && !settled && <span className={cn('h-7 w-7', HEADER_FOLDS)} aria-hidden />}
      {(actionable || arriving) && shares && (
        <IconButton
          disabled={!actionable}
          onClick={() => requestShareDialog(targetPageId!)}
          aria-label={t('share.open')}
          aria-description={published ?? undefined}
          title={published ?? t('share.open')}
          className={published ? undefined : HEADER_FOLDS}
        >
          {/* The globe opens the same dialog, so a narrow header shows it here, and it
              stays when the other buttons fold into "…". */}
          <Share2 className={cn('h-4 w-4', published && HEADER_GIVES_WAY)} />
          {published && <Globe className={cn('h-4 w-4', PUBLISHED_INK, PUBLISHED_SHARE_ICON)} />}
        </IconButton>
      )}
      <IconButton
        ref={copyRef}
        disabled={!actionable}
        onClick={() => targetPageId && void copyLink(targetPageId).then((ok) => ok && setLastCopy({pageId: targetPageId}))}
        aria-label={t('menu.copyLink')}
        title={t(copied ? 'share.copied' : 'menu.copyLink')}
        className={HEADER_FOLDS}
      >
        {copied ? <Check className="h-4 w-4" /> : <Link2 className="h-4 w-4" />}
      </IconButton>
      <span aria-live="polite" className="sr-only">{copied && t('share.copied')}</span>
      <IconButton
        disabled={!actionable}
        onClick={() => targetPageId && toggleFavorite(targetPageId)}
        aria-label={fav ? t('menu.unfavorite') : t('menu.favorite')}
        title={fav ? t('menu.unfavorite') : t('menu.favorite')}
        className={cn(HEADER_FOLDS, fav && 'text-primary hover:text-primary')}
      >
        <Star className={cn('h-4 w-4', fav && 'fill-current')} />
      </IconButton>
      {/* With window tabs, Back and Forward are in the title bar. A split pane never has
          them (nor `children`): history belongs to the tab, not the pane. */}
      <NavContextMenu pageId={targetPageId} isFolded={isFolded} assistant={assistant} forward={!!children && !inWindowTabs} />
    </div>
  );
}

/**
 * The titlebar "Published" indicator (GATE-6). Renders a live-status Globe only
 * when the page is actually reachable at the site address: the library is
 * published (`publishedHost`), the address serves public pages to signed-out
 * visitors (`public`/`published` scope), and this page is `public`, by itself or
 * through a page above it. Clicking opens the Share dialog to change or revoke it.
 *
 * Where only the library's default makes it public, this says nothing: that keeps
 * it to a single cheap `getPageVisibility` read with no extra instance probe, and
 * the Share dialog owns the nuanced effective story. The fetch is gated on `publishedHost`, so an unpublished library (every
 * web build, most desktop) does no work here.
 */
function usePublishedLabel(pageId: string | null): string | null {
  const {t} = useTranslation();
  const client = useData();
  const {publishedHost, siteVisibility} = useOpenAddress();
  const siteServesPublic = siteVisibility === 'public' || siteVisibility === 'published';
  const [isPublic, setIsPublic] = useState(false);

  useEffect(() => {
    if (!pageId || !publishedHost || !siteServesPublic) {
      setIsPublic(false);
      return;
    }
    let live = true;
    client
      .getPageVisibility(pageId)
      .then((settings) => live && setIsPublic(!!settings && effectiveScope(settings.visibility, settings, null) === 'public'))
      .catch(() => live && setIsPublic(false));
    return () => {
      live = false;
    };
  }, [client, pageId, publishedHost, siteServesPublic]);

  if (!pageId || !publishedHost || !siteServesPublic || !isPublic) return null;
  return t('page.publishedAt', {host: publishedHost});
}
