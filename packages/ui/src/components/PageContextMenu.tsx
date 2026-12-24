import React, {useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {
  AppWindow,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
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
import {ContextMenu, ContextMenuContent, ContextMenuLabel, ContextMenuTrigger} from '@/components/ui/context-menu';
import {DropdownMenuLabel} from '@/components/ui/dropdown-menu';
import {MENU_STEP} from '@/screens/page-app-classes';
import {useConfirm, useHud, useNavigation, usePlatformCapabilities, usePreferences, useTranslation} from '@/providers';
import {copyInternalLink, requestMovePage, requestRenamePage} from '@/lib/pageActions';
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

/** A list of its own inside the page menu. */
type PageMenuList = 'present' | 'export';
const LISTS = {
  present: {labelKey: 'page.present', icon: Presentation, Items: PagePresentItems},
  export: {labelKey: 'page.export', icon: Download, Items: PageExportItems},
} satisfies Record<PageMenuList, {labelKey: TKey; icon: typeof FileText; Items: React.ElementType}>;

/** Opens a list in place of the menu's rows. Without it a list is a submenu. */
interface InPlace {
  open: (list: PageMenuList) => void;
  /** The list just left, whose row takes the focus back. */
  from: PageMenuList | null;
}

function PageMenuListRow({list, pageId, menu, inPlace}: {list: PageMenuList; pageId: string | null; menu: MenuFamily; inPlace?: InPlace}) {
  const {t} = useTranslation();
  const C = MENU_COMPONENTS[menu];
  const {labelKey, icon: Icon, Items} = LISTS[list];
  const ref = useRef<HTMLDivElement>(null);
  const back = inPlace?.from === list;
  useLayoutEffect(() => {
    if (back) ref.current?.focus();
  }, [back]);
  if (inPlace) {
    return (
      <C.Item
        ref={ref}
        onSelect={(e: Event) => {
          e.preventDefault(); // stay open: the list replaces these rows
          inPlace.open(list);
        }}
        onKeyDown={(e: React.KeyboardEvent) => {
          if (e.key === 'ArrowRight') inPlace.open(list);
        }}
      >
        <Icon className="mr-2 h-4 w-4" />
        {t(labelKey)}
        <ChevronRight aria-hidden className="ml-auto h-4 w-4 text-muted-foreground" />
      </C.Item>
    );
  }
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

/** The shell's own limit: below this a page menu has no sure room beside it for a
 *  submenu, and a page has none for a split. */
export const NARROW_WINDOW = 768;
const noRoomBeside = (): boolean =>
  window.innerWidth < NARROW_WINDOW && !!window.matchMedia?.('(pointer: coarse)').matches;

/**
 * The full page menu, for the "…" button and a right-click or long press on the page.
 * On a phone a submenu would open off the screen, so there Present and Export show
 * their lists in place of the menu's rows. Mounted afresh each time a menu opens.
 */
export function PageMenu({pageId, menu, folded, omit}: Pick<React.ComponentProps<typeof PageMenuItems>, 'folded' | 'omit'> & {pageId: string | null; menu: MenuFamily}) {
  const {t} = useTranslation();
  const [narrow] = useState(noRoomBeside);
  const [list, setList] = useState<PageMenuList | null>(null);
  const [from, setFrom] = useState<PageMenuList | null>(null);
  // A list keeps the width of the rows it replaces, so only the height changes.
  const [width, setWidth] = useState<number>();
  const rowsRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLDivElement>(null);
  const labelId = useId();
  useLayoutEffect(() => {
    if (list) backRef.current?.focus();
  }, [list]);

  if (list) {
    const C = MENU_COMPONENTS[menu];
    const Label = menu === 'dropdown' ? DropdownMenuLabel : ContextMenuLabel;
    const {labelKey, Items} = LISTS[list];
    const leave = () => {
      setFrom(list);
      setList(null);
    };
    return (
      <div
        key="list"
        role="group"
        aria-labelledby={labelId}
        className={MENU_STEP}
        style={{minWidth: width}}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') leave();
        }}
      >
        <C.Item
          ref={backRef}
          onSelect={(e: Event) => {
            e.preventDefault();
            leave();
          }}
        >
          <ChevronLeft className="mr-2 h-4 w-4" />
          {t('nav.back')}
        </C.Item>
        <C.Separator />
        <Label id={labelId}>{t(labelKey)}</Label>
        <Items pageId={pageId} menu={menu} />
      </div>
    );
  }
  const open = (next: PageMenuList) => {
    setWidth(rowsRef.current?.offsetWidth);
    setList(next);
  };
  return (
    <div key="rows" ref={rowsRef} className={from ? MENU_STEP : undefined}>
      <PageMenuItems
        pageId={pageId}
        surface="page"
        menu={menu}
        folded={folded}
        inPlace={folded || narrow ? {open, from} : undefined}
        omit={omit}
      />
    </div>
  );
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
  inPlace,
}: {
  pageId: string | null | undefined;
  surface?: PageMenuSurface;
  menu?: 'context' | 'dropdown';
  /** Suppress destinations already provided by a host menu; all other row actions remain unchanged. */
  omit?: Readonly<{openTab?: boolean; openWindow?: boolean; openSplit?: boolean}>;
  /** The page header has folded its own buttons into this menu. */
  folded?: {onForward?: () => void};
  inPlace?: InPlace;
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
  // Sharing capability of this server. Runs unconditionally (hook-order stable
  // across surfaces). `supported === false` on a server that predates sharing —
  // the Share item then shows disabled-with-hint rather than vanishing.
  const sharing = useSharingCapability();

  const id = pageId ?? null;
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

  const favoriteItem = (
    <C.Item disabled={!pageScoped} onSelect={() => id && toggleFavorite(id)}>
      {fav ? <StarOff className="mr-2 h-4 w-4" /> : <Star className="mr-2 h-4 w-4" />}
      {fav ? t('menu.unfavorite') : t('menu.favorite')}
    </C.Item>
  );
  const copyLinkItem = (
    <C.Item disabled={!pageScoped} onSelect={() => id && copyLink(id)}>
      <Link2 className="mr-2 h-4 w-4" />
      {t('menu.copyLink')}
    </C.Item>
  );
  // Share/Publish (PUB-DISC): kept visible even when the server doesn't support
  // sharing — disabled with a hint, rather than the cluster icon's vanish. Opens the
  // modal Share dialog via its imperative store.
  const shareItem = (
    <C.Item
      disabled={!pageScoped || sharing.supported === false}
      title={sharing.supported === false ? t('share.unsupportedHint') : undefined}
      onSelectAfterClose={() => id && requestShareDialog(id)}
    >
      <Share2 className="mr-2 h-4 w-4" />
      {t('share.open')}
    </C.Item>
  );
  // Order, on both surfaces: the page itself, where to open it, what to add
  // under it, how to look at it, how to take it out of the app, and last the one
  // action that removes it. App-level Settings and Trash live in the sidebar and
  // the palette: beside "Move to trash", a second "Trash" row reads as the same act.
  // When the header's buttons are folded in here, they come first, in the order the
  // header has them.
  return (
    <>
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
      <C.Item disabled={!pageScoped} onSelectAfterClose={onRename}>
        <Pencil className="mr-2 h-4 w-4" />
        {t('menu.rename')}
      </C.Item>
      <C.Item disabled={!pageScoped} onSelect={() => id && void duplicatePage(id)}>
        <CopyPlus className="mr-2 h-4 w-4" />
        {t('menu.duplicate')}
      </C.Item>
      <C.Item disabled={!pageScoped} onSelectAfterClose={() => id && requestMovePage(id)}>
        <CornerUpRight className="mr-2 h-4 w-4" />
        {t('menu.moveTo')}
      </C.Item>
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

      <C.Separator />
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
        <C.Item disabled={!id} onSelect={() => id && openInSplit(id)}>
          <Columns2 className="mr-2 h-4 w-4" />
          {t('menu.openSplit')}
        </C.Item>
      )}

      <C.Separator />
      <C.Item disabled={!id} onSelect={() => id && void createSubpage(id, 'page').then(selectPage)}>
        <FilePlus2 className="mr-2 h-4 w-4" />
        {t('menu.addSubpage')}
      </C.Item>
      <C.Item
        disabled={!id}
        onSelect={() => id && void createSubpage(id, 'database').then(selectPage)}
      >
        <Table2 className="mr-2 h-4 w-4" />
        {t('menu.addDatabase')}
      </C.Item>

      {isPage && (
        <>
          <C.Separator />
          {/* A real menu item (role=menuitemcheckbox), not a Switch inside a
              Label: Radix only routes activation to its menu items. `onSelect`
              preventDefault keeps the menu open so the layout change is visible. */}
          <C.CheckboxItem
            icon={<StretchHorizontal className="h-4 w-4" />}
            aria-keyshortcuts={ariaShortcut(SHORTCUTS.toggleFullWidth)}
            checked={fullWidth}
            disabled={!pageScoped}
            onCheckedChange={() => id && togglePageFullWidth(id, isDatabase)}
            onSelect={(e: Event) => e.preventDefault()}
          >
            {t('menu.fullWidth')}
            <C.Shortcut combo={SHORTCUTS.toggleFullWidth} />
          </C.CheckboxItem>
          <C.Item
            disabled={!pageScoped}
            onSelect={() => {
              if (!id) return;
              setPageCustomiseTarget(id);
              openInSplit(CUSTOMISE_PANE_ID);
            }}
          >
            <Palette className="mr-2 h-4 w-4" />
            {t('command.customisePage')}
          </C.Item>
          <C.Item disabled={!pageScoped} onSelect={() => openInSplit(FLOW_PANE_ID)}>
            <GitFork className="mr-2 h-4 w-4" />
            {t('flow.open')}
          </C.Item>
          <C.Item
            disabled={!pageScoped}
            onSelect={() => {
              if (!id) return;
              setReviewTarget(id);
              openInSplit(REVIEW_PANE_ID);
            }}
          >
            <ClipboardCheck className="mr-2 h-4 w-4" />
            {t('command.reviewSuggestions')}
          </C.Item>
          <C.Item
            disabled={!pageScoped}
            onSelect={() => {
              if (!id) return;
              setHistoryTarget(id);
              openInSplit(HISTORY_PANE_ID);
            }}
          >
            <History className="mr-2 h-4 w-4" />
            {t('command.versionHistory')}
          </C.Item>

          {((canPresent && !folded) || exportItems.length > 0) && <C.Separator />}
          {canPresent && !folded && <PageMenuListRow list="present" pageId={id} menu={menu} inPlace={inPlace} />}
          {exportItems.length > 0 && <PageMenuListRow list="export" pageId={id} menu={menu} inPlace={inPlace} />}
        </>
      )}

      <C.Separator />
      <C.Item
        disabled={!pageScoped}
        {...(preferences.general.confirmOnTrash ? {onSelectAfterClose: onDelete} : {onSelect: onDelete})}
        className={MENU_DESTRUCTIVE_CLASS}
      >
        <Trash2 className="mr-2 h-4 w-4" />
        {t('menu.moveToTrash')}
      </C.Item>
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
