import React, {useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {
  AppWindow,
  ArrowRight,
  Bot,
  ClipboardCheck,
  Columns2,
  CopyPlus,
  CornerUpRight,
  Download,
  ExternalLink,
  FileCode,
  FilePlus2,
  FileText,
  FileType,
  GitFork,
  History,
  Link2,
  Maximize2,
  Monitor,
  Palette,
  Pencil,
  Presentation,
  Puzzle,
  Share2,
  Star,
  StarOff,
  StretchHorizontal,
  Table2,
  Trash2,
} from 'lucide-react';
import {ContextMenu, ContextMenuContent, ContextMenuTrigger} from '@/components/ui/context-menu';
import {MenuLists} from '@/components/ui/menu-lists';
import {useConfirm, useHud, useNavigation, usePlatformCapabilities, usePreferences, useTranslation} from '@/providers';
import {copyInternalLink, requestMovePage, requestRenamePage} from '@/lib/pageActions';
import {forTitle} from '@/lib/newPage';
import {forgetCursor} from '@/components/ui/cursor-return';
import {useRights, type Need} from '@/lib/rights';
import {useCopyPageLink} from '@/lib/useCopyPageLink';
import {showToast} from '@/components/ui/toast';
import {isFavorite, toggleFavorite} from '@/lib/favorites';
import {togglePageFullWidth, usePageFullWidth} from '@/lib/pageFullWidth';
import {ariaShortcut, SHORTCUTS} from '@/lib/shortcuts';
import {
  pageDocActions,
  pageDocActionsVersion,
  subscribePageDocActions,
  type ExportKind,
} from '@/lib/pageDocActions';
import {CUSTOMISE_PANE_ID, FLOW_PANE_ID, HISTORY_PANE_ID, HOME_PAGE_ID, REVIEW_PANE_ID} from '@/lib/homePage';
import {setPageCustomiseTarget} from '@/lib/pageCustomise';
import {setReviewTarget} from '@/lib/reviewPane';
import {setHistoryTarget} from '@/lib/historyPane';
import {requestShareDialog} from '@/lib/shareDialog';
import {AssistantDot} from '@/components/AssistantButton';
import type {Assistant} from '@/components/useAssistant';
import {useSharingCapability} from '@/components/ShareDialog';
import type {TKey} from '@/i18n';
import {passPageContextMenuToBrowser} from '@/blockeditor/nativeContextMenu';

/** Menu copy + icon per export format, in display order. Exported so the command
 *  palette renders the same set (one source of export truth for both surfaces). */
export const EXPORT_ITEMS: Array<{kind: ExportKind; labelKey: TKey; icon: typeof FileText}> = [
  {kind: 'md', labelKey: 'page.exportMarkdown', icon: FileText},
  {kind: 'html', labelKey: 'page.exportHtml', icon: FileCode},
  {kind: 'html-slides', labelKey: 'page.exportHtmlSlides', icon: Presentation},
  {kind: 'pdf-paged', labelKey: 'page.exportPdfPaged', icon: FileType},
  {kind: 'pdf-continuous', labelKey: 'page.exportPdfContinuous', icon: FileType},
  {kind: 'pdf-slides', labelKey: 'page.exportPdfSlides', icon: Presentation},
  {kind: 'plugin', labelKey: 'page.exportPlugin', icon: Puzzle},
];

// The canonical page-action list below renders through whichever Radix menu
// family its host provides — see {@link MENU_COMPONENTS} (shared with the
// database's row/column menu lists).
import {MENU_COMPONENTS, MENU_DESTRUCTIVE_CLASS, MENU_WIDTH_LG} from '@/components/ui/menu-components';
export {MENU_COMPONENTS, type MenuComponentSet} from '@/components/ui/menu-components';

type MenuFamily = 'context' | 'dropdown';

/** A menu closes when a row is chosen, so a notice says that it worked. */
const BRIEF_MS = 2000;

/** One row per format the open page can export to. */
function PageExportItems({pageId, menu}: {pageId: string | null; menu: MenuFamily}) {
  const {t} = useTranslation();
  useSyncExternalStore(subscribePageDocActions, pageDocActionsVersion, pageDocActionsVersion);
  const docActions = pageDocActions(pageId);
  const C = MENU_COMPONENTS[menu];
  return EXPORT_ITEMS.filter((item) => docActions?.exportKinds.includes(item.kind)).map(({kind, labelKey, icon: Icon}) => (
    <C.Item key={kind} onSelect={() => void docActions?.runExport(kind)}>
      <Icon className="mr-2 h-4 w-4" />
      {t(labelKey)}
    </C.Item>
  ));
}

/** The two ways to present. In a folded header's menu the first is just "Present". */
function PagePresentItems({pageId, menu, folded}: {pageId: string | null; menu: MenuFamily; folded?: boolean}) {
  const {t} = useTranslation();
  const {setHud} = useHud();
  const C = MENU_COMPONENTS[menu];
  const present = (mode: 'fullscreen' | 'presenter') =>
    pageId &&
    setHud((d) => {
      d.present = {open: true, mode, pageId};
      return d;
    });
  const FullIcon = folded ? Presentation : Maximize2;
  return (
    <>
      <C.Item onSelect={() => present('fullscreen')}>
        <FullIcon className="mr-2 h-4 w-4" />
        {t(folded ? 'page.present' : 'page.presentFull')}
      </C.Item>
      <C.Item onSelect={() => present('presenter')}>
        <Monitor className="mr-2 h-4 w-4" />
        {t('page.presentPresenter')}
      </C.Item>
    </>
  );
}

/** The rows of a submenu; where there is no room beside the menu, the menu shows them in place. */
const LISTS = {
  present: {labelKey: 'page.present', icon: Presentation, Items: PagePresentItems},
  export: {labelKey: 'page.export', icon: Download, Items: PageExportItems},
} satisfies Record<string, {labelKey: TKey; icon: typeof FileText; Items: React.ElementType}>;

function PageMenuListRow({list, pageId, menu}: {list: keyof typeof LISTS; pageId: string | null; menu: MenuFamily}) {
  const {t} = useTranslation();
  const C = MENU_COMPONENTS[menu];
  const {labelKey, icon: Icon, Items} = LISTS[list];
  return (
    <C.Sub>
      <C.SubTrigger>
        <Icon className="mr-2 h-4 w-4" />
        {t(labelKey)}
      </C.SubTrigger>
      <C.SubContent>
        <Items pageId={pageId} menu={menu} />
      </C.SubContent>
    </C.Sub>
  );
}

/** The full page menu, for the "…" button and a right-click or long press on the page.
 *  A header folds only where space is short, so its menu never opens a submenu. */
export function PageMenu({pageId, menu, folded, omit, assistant}: Pick<React.ComponentProps<typeof PageMenuItems>, 'folded' | 'omit' | 'assistant'> & {pageId: string | null; menu: MenuFamily}) {
  const items = <PageMenuItems pageId={pageId} surface="page" menu={menu} folded={folded} omit={omit} assistant={assistant} />;
  return folded ? <MenuLists always>{items}</MenuLists> : items;
}

/**
 * Which actions a menu surface shows:
 * - `row`  — a sidebar / favorites / library-tree row: the compact per-page set
 *            (favorite, open, rename, copy link, duplicate, move, new sub-, trash).
 * - `page` — the page you're looking at: the full superset, adding view options
 *            (full width), side panes (flow / customise / review), present,
 *            and export. Used by both
 *            the click "…" dropdown and the right-click page body, so those two
 *            offer an identical action set.
 */
export type PageMenuSurface = 'row' | 'page';

/** How long a menu waits for what somebody may do with its page. */
const MENU_WAIT_MS = 1_000;

/**
 * What a menu goes by for as long as it is open, so that its items never move under the pointer.
 * For a page that isn't open the answer has to be asked for: the items show once it is here. If
 * that takes too long they show without the ones it is about, and stay like that.
 */
function useRightsOnceOpen(pageId: string | null): {can: (need: Need) => boolean; waiting: boolean} {
  const {can, settled} = useRights(pageId);
  const [late, setLate] = useState(false);
  const goesBy = useRef<typeof can | null>(null);
  if (settled || late) goesBy.current ??= can;
  useEffect(() => {
    if (settled) return;
    const timer = setTimeout(() => setLate(true), MENU_WAIT_MS);
    return () => clearTimeout(timer);
  }, [settled]);
  return {can: goesBy.current ?? can, waiting: goesBy.current === null};
}

/** Keeps the menu out of sight while there is nothing to show in it. It is open all the same, so
 *  that the keyboard is in it and Escape closes it. */
function Unseen() {
  const space = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = space.current?.closest<HTMLElement>('[role="menu"]');
    // Important, because the menu fades in.
    menu?.style.setProperty('opacity', '0', 'important');
    return () => { menu?.style.removeProperty('opacity'); };
  }, []);
  // About as high as the items will be, so that the menu finds its place.
  return <div ref={space} className="h-44" aria-hidden />;
}

/**
 * The single source of truth for a page's actions, rendered from every entry
 * point. `surface` selects the compact row set vs. the full page set; `menu`
 * selects the Radix family (right-click context menu vs. click dropdown). All
 * hooks run unconditionally so hook order stays stable across surfaces.
 *
 * Rendered inside a {@link ContextMenuContent} (row/context) or a
 * `DropdownMenuContent` (page/dropdown) by the caller.
 */
export function PageMenuItems({
  pageId,
  surface = 'row',
  menu = 'context',
  omit,
  folded,
  assistant,
}: {
  pageId: string | null | undefined;
  surface?: PageMenuSurface;
  menu?: 'context' | 'dropdown';
  /** Suppress destinations already provided by a host menu; all other row actions remain unchanged. */
  omit?: Readonly<{openTab?: boolean; openWindow?: boolean; openSplit?: boolean}>;
  /** The page header has folded its own buttons into this menu. */
  folded?: {onForward?: () => void};
  /** The page header has no room for the assistant's button. */
  assistant?: Pick<Assistant, 'action' | 'activity' | 'state' | 'toggle'> | null;
}) {
  const {openInNew, openInSplit, createSubpage, duplicatePage, deletePage, selectPage, pages} =
    useNavigation();
  const confirm = useConfirm();
  const {preferences} = usePreferences();
  const {t} = useTranslation();
  const copyLink = useCopyPageLink();
  // "Copy internal link" (`openbook://page/<id>`) only means something where the
  // scheme is registered — the desktop shell, which advertises `deepLink`.
  const {deepLink} = usePlatformCapabilities();
  // False on a server that predates sharing.
  const sharing = useSharingCapability();

  const id = pageId ?? null;
  const {can, waiting} = useRightsOnceOpen(id);
  const isHome = id === HOME_PAGE_ID;
  // Present/full-width apply to editable document pages, not to database hosts.
  // Derived from the nav list (the only source that covers an arbitrary page id
  // here); it can briefly lag a just-created DB page, so the full-width control
  // may momentarily show OFF while the page itself renders full-width off the
  // reliable `hostedDatabaseId` prop. Self-heals on the next page list refresh.
  const isDatabase = !!id && !!pages.find((p) => p.id === id)?.hostedDatabaseId;
  const pageScoped = !!id && !isHome; // actions that need a real, non-home page

  // Full width is a per-page layout choice (see lib/pageFullWidth).
  const fullWidth = usePageFullWidth(pageScoped ? id! : '', isDatabase);

  // The open document registers what it can export; subscribe so the menu tracks
  // the current page (and its plugin-ness) live.
  useSyncExternalStore(subscribePageDocActions, pageDocActionsVersion, pageDocActionsVersion);
  const docActions = pageDocActions(id);
  const exportItems = EXPORT_ITEMS.filter((item) => docActions?.exportKinds.includes(item.kind));

  const onDelete = useCallback(async () => {
    if (!id) return;
    // Skip the confirm when the user has turned it off in General settings.
    if (preferences.general.confirmOnTrash) {
      const ok = await confirm({
        title: t('confirm.trashTitle'),
        description: t('confirm.trashBody'),
        confirmText: t('confirm.trashConfirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    void deletePage(id);
  }, [confirm, deletePage, id, preferences.general.confirmOnTrash, t]);

  // "Rename" focuses the page's title field: switch to the page first, then ask
  // its (possibly freshly mounted) editor to focus the title for editing.
  const onRename = useCallback(() => {
    if (!id) return;
    selectPage(id);
    requestRenamePage(id);
  }, [id, selectPage]);

  // Read at render — the menu re-mounts each time it opens, so this is current.
  const fav = pageScoped && isFavorite(id!);
  const isPage = surface === 'page';
  const canPresent = pageScoped && !isDatabase;
  const C = MENU_COMPONENTS[menu];
  const opens = !(omit?.openTab && omit.openWindow && omit.openSplit);

  const favoriteItem = (
    <C.Item disabled={!pageScoped} onSelect={() => {
      if (!id) return;
      toggleFavorite(id);
      if (!fav) showToast({message: t('menu.favoriteAdded'), durationMs: BRIEF_MS});
    }}>
      {fav ? <StarOff className="mr-2 h-4 w-4" /> : <Star className="mr-2 h-4 w-4" />}
      {fav ? t('menu.unfavorite') : t('menu.favorite')}
    </C.Item>
  );
  const copyLinkItem = (
    <C.Item disabled={!pageScoped} onSelect={() => id && void copyLink(id).then((ok) => ok && showToast({message: t('menu.linkCopied'), durationMs: BRIEF_MS}))}>
      <Link2 className="mr-2 h-4 w-4" />
      {t('menu.copyLink')}
    </C.Item>
  );
  // Opens the modal Share dialog via its imperative store.
  const shareItem = pageScoped && can('member') && sharing.supported !== false && (
    <C.Item
      onSelectAfterClose={() => id && requestShareDialog(id)}
    >
      <Share2 className="mr-2 h-4 w-4" />
      {t('share.open')}
    </C.Item>
  );
  if (waiting) return <Unseen />;
  // Order, on both surfaces: the page itself, where to open it, what to add
  // under it, how to look at it, how to take it out of the app, and last the one
  // action that removes it. App-level Settings and Trash live in the sidebar and
  // the palette: beside "Move to trash", a second "Trash" row reads as the same act.
  // When the header's buttons are folded in here, they come first, in the order the
  // header has them.
  return (
    <>
      {assistant && (
        <C.Item onSelectAfterClose={assistant.toggle}>
          <Bot className="mr-2 h-4 w-4" />
          {assistant.action}
          {assistant.state && (
            <C.Shortcut>
              {assistant.state}
              <AssistantDot activity={assistant.activity} inRow />
            </C.Shortcut>
          )}
        </C.Item>
      )}
      {assistant && !folded && <C.Separator />}
      {folded && (
        <>
          {/* One tap, like the button. */}
          {canPresent && <PagePresentItems pageId={id} menu={menu} folded />}
          {shareItem}
          {copyLinkItem}
          {favoriteItem}
          {/* Last, so the others keep their place when there is nowhere to go forward to. */}
          {folded.onForward && (
            <C.Item onSelect={folded.onForward}>
              <ArrowRight className="mr-2 h-4 w-4" />
              {t('nav.forward')}
            </C.Item>
          )}
          <C.Separator />
        </>
      )}
      {!folded && favoriteItem}
      {can('edit') && <C.Item onSelectAfterClose={onRename}>
        <Pencil className="mr-2 h-4 w-4" />
        {t('menu.rename')}
      </C.Item>}
      {pageScoped && can('change') && <C.Item onSelect={() => id && void duplicatePage(id)}>
        <CopyPlus className="mr-2 h-4 w-4" />
        {t('menu.duplicate')}
      </C.Item>}
      {can('edit') && <C.Item onSelectAfterClose={() => id && requestMovePage(id)}>
        <CornerUpRight className="mr-2 h-4 w-4" />
        {t('menu.moveTo')}
      </C.Item>}
      {/* Copy link (COPYLINK-AUDIT): on the compact `row` surface (sidebar /
          favorites / tree), the sole way to copy a link to a page you're NOT
          looking at. The `page` surface renders alongside the actions cluster,
          whose copy-link button covers the open page, so it is only here when
          that button is folded away. */}
      {!isPage && copyLinkItem}
      {/* Desktop only: an `openbook://page/<id>` link that reopens the page in the
          app even when it isn't published (where the shareable link is dead). */}
      {deepLink && (
        <C.Item
          disabled={!pageScoped}
          onSelect={() =>
            id &&
            void copyInternalLink(id).then((ok) => ok && showToast({message: t('menu.internalLinkCopied')}))
          }
        >
          <Link2 className="mr-2 h-4 w-4" />
          {t('menu.copyInternalLink')}
        </C.Item>
      )}
      {isPage && !folded && shareItem}

      {opens && <C.Separator />}
      {!omit?.openTab && (
        <C.Item disabled={!id} onSelect={() => id && openInNew(id, 'tab')}>
          <ExternalLink className="mr-2 h-4 w-4" />
          {t('menu.openTab')}
        </C.Item>
      )}
      {!omit?.openWindow && (
        <C.Item disabled={!id} onSelect={() => id && openInNew(id, 'window')}>
          <AppWindow className="mr-2 h-4 w-4" />
          {t('menu.openWindow')}
        </C.Item>
      )}
      {!omit?.openSplit && (
        <C.Item disabled={!id} onSelect={() => {
          if (!id) return;
          forgetCursor(); // the page beside this one is where to go on
          openInSplit(id);
        }}>
          <Columns2 className="mr-2 h-4 w-4" />
          {t('menu.openSplit')}
        </C.Item>
      )}

      {pageScoped && can('change') && <><C.Separator />
        <C.Item onSelect={() => id && void forTitle(() => createSubpage(id, 'page')).then(selectPage)}>
          <FilePlus2 className="mr-2 h-4 w-4" />
          {t('menu.addSubpage')}
        </C.Item>
        <C.Item onSelect={() => id && void forTitle(() => createSubpage(id, 'database')).then(selectPage)}>
          <Table2 className="mr-2 h-4 w-4" />
          {t('menu.addDatabase')}
        </C.Item></>}

      {isPage && (
        <>
          <C.Separator />
          {/* A real menu item (role=menuitemcheckbox), not a Switch inside a
              Label: Radix only routes activation to its menu items. `onSelect`
              preventDefault keeps the menu open so the layout change is visible. */}
          {can('edit') && <C.CheckboxItem
            icon={<StretchHorizontal className="h-4 w-4" />}
            aria-keyshortcuts={ariaShortcut(SHORTCUTS.toggleFullWidth)}
            checked={fullWidth}
            onCheckedChange={() => id && togglePageFullWidth(id, isDatabase)}
            onSelect={(e: Event) => e.preventDefault()}
          >
            {t('menu.fullWidth')}
            <C.Shortcut combo={SHORTCUTS.toggleFullWidth} />
          </C.CheckboxItem>}
          {can('edit') && <C.Item
            onSelect={() => {
              if (!id) return;
              setPageCustomiseTarget(id);
              openInSplit(CUSTOMISE_PANE_ID);
            }}
          >
            <Palette className="mr-2 h-4 w-4" />
            {t('command.customisePage')}
          </C.Item>}
          <C.Item disabled={!pageScoped} onSelect={() => openInSplit(FLOW_PANE_ID)}>
            <GitFork className="mr-2 h-4 w-4" />
            {t('flow.open')}
          </C.Item>
          {can('review') && <C.Item
            disabled={!pageScoped}
            onSelect={() => {
              if (!id) return;
              setReviewTarget(id);
              openInSplit(REVIEW_PANE_ID);
            }}
          >
            <ClipboardCheck className="mr-2 h-4 w-4" />
            {t('command.reviewSuggestions')}
          </C.Item>}
          {can('open') && <C.Item
            disabled={!pageScoped}
            onSelect={() => {
              if (!id) return;
              setHistoryTarget(id);
              openInSplit(HISTORY_PANE_ID);
            }}
          >
            <History className="mr-2 h-4 w-4" />
            {t('command.versionHistory')}
          </C.Item>}

          {((canPresent && !folded) || exportItems.length > 0) && <C.Separator />}
          {canPresent && !folded && <PageMenuListRow list="present" pageId={id} menu={menu} />}
          {exportItems.length > 0 && <PageMenuListRow list="export" pageId={id} menu={menu} />}
        </>
      )}

      {can('edit') && <><C.Separator />
        <C.Item
          {...(preferences.general.confirmOnTrash ? {onSelectAfterClose: onDelete} : {onSelect: onDelete})}
          className={MENU_DESTRUCTIVE_CLASS}
        >
          <Trash2 className="mr-2 h-4 w-4" />
          {t('menu.moveToTrash')}
        </C.Item></>}
    </>
  );
}

/**
 * Wrap the page body so right-clicking it opens the page's context menu — the
 * full page action set (same as the "…" dropdown). (The block editor supplies
 * its own per-block actions through the gutter handle; the sidebar tree wires
 * {@link PageMenuItems} in directly with the compact `row` surface.)
 */
export function PageContextMenu({pageId, children}: {pageId: string; children: React.ReactNode}) {
  return (
    <ContextMenu>
      {/* CTX-4 seam: keep collapsed anchor/link preemption ahead of this page-level selection passthrough. */}
      <ContextMenuTrigger asChild onContextMenuCapture={passPageContextMenuToBrowser}>
        <div className="contents">{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent className={MENU_WIDTH_LG}>
        <PageMenu pageId={pageId} menu="context" />
      </ContextMenuContent>
    </ContextMenu>
  );
}
