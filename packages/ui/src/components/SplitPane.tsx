import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Maximize2, PanelRightClose} from 'lucide-react';
import {ScrollArea} from '@/components/ui/scroll-area';
import {IconButton} from '@/components/ui/icon-button';
import PageActionsCluster from '@/components/PageActionsCluster';
import {ConnectedPageDocument, DataflowView, HomeScreen} from '@/screens';
import {AGENT_PANE_ID, CONFIG_PANE_ID, CUSTOMISE_PANE_ID, FLOW_PANE_ID, GRAPH_PANE_ID, HISTORY_PANE_ID, HOME_PAGE_ID, LINKS_PANE_ID, REVIEW_PANE_ID} from '@/lib/homePage';
import {closeKitPanel, getKitPanel, setKitPanelHost, subscribeKitPanel} from '@/blockeditor/kit/kitPanel';
import {PageCustomiseBody} from '@/components/appearance/PageCustomiseBody';
import {ReviewPaneBody} from '@/components/review/ReviewPaneBody';
import {LinksPaneBody} from '@/components/links/LinksPaneBody';
import {GraphPaneBody} from '@/components/graph/GraphPaneBody';
import {HistoryPaneBody} from '@/components/history/HistoryPaneBody';
import {AgentPanel} from '@/components/AgentPanel';
import {useNavigation, useTranslation} from '@/providers';
import {cn} from '@/lib/utils';
import {HEADER_BAR, PANE_DIVIDER, PANE_COVERS} from '@/screens/page-app-classes';
import {NARROW, useMediaQuery} from '@/lib/useMediaQuery';
import {suppressContextMenu} from '@/lib/suppressContextMenu';

/**
 * The expanded block-settings pane: a host element the interactive block's live
 * config fields portal into (see `blockeditor/kit/kitPanel.ts`). Publishing the
 * host on mount and clearing the panel on unmount keeps the bridge in step with
 * what the side pane is actually showing.
 */
function KitConfigPaneBody() {
  const [panel, setPanel] = useState(getKitPanel());
  useEffect(() => subscribeKitPanel(() => setPanel(getKitPanel())), []);
  const hostRef = useCallback((el: HTMLDivElement | null) => setKitPanelHost(el), []);
  useEffect(
    () => () => {
      setKitPanelHost(null);
      closeKitPanel({keepPane: true}); // the pane is already going away
    },
    [],
  );
  const {t} = useTranslation();
  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-border px-4 py-2.5">
        <p className="truncate text-sm font-semibold">{panel?.title || t('pane.config')}</p>
        <p className="text-xs text-muted-foreground">{t('pane.config')}</p>
      </div>
      <div ref={hostRef} className="min-h-0 flex-1 overflow-y-auto p-4">
        {!panel && <p className="text-xs text-muted-foreground">{t('pane.configEmpty')}</p>}
      </div>
    </div>
  );
}

/** Beside the page, in px. A phone turned on its side needs it as much as a drag does. */
const MIN_WIDTH = 320;
const normalWidth = () => (typeof window === 'undefined' ? 480 : Math.min(560, Math.max(MIN_WIDTH, Math.round(window.innerWidth * 0.42))));

/**
 * The split view's secondary page: a full-height pane docked at the window's
 * right edge (alongside the assistant panel), sliding in like a side peek
 * rather than carving the document area in two. Its left edge drags to
 * resize; the header closes it. The primary document keeps the NavBar and
 * the full editing surface. In a narrow window the pane covers the page instead.
 */
export function SplitPane() {
  const {t} = useTranslation();
  const {panes, focusedPaneId, splitOpen, focusPane, closeSplit, closePane, activeTabId, primaryPageId} = useNavigation();
  const narrow = useMediaQuery(NARROW);
  const paneRef = useRef<HTMLElement>(null);
  // Pane width in px; the drag clamps it between a readable minimum and most
  // of the window, so the primary document never collapses entirely.
  const [width, setWidth] = useState(normalWidth);
  const dragged = useRef(false);
  // The window may have been narrow until now, so measure it again, unless a drag chose the width.
  useLayoutEffect(() => {
    if (!narrow && !dragged.current) setWidth(normalWidth());
  }, [narrow]);
  const dragRef = useRef<{startX: number; startWidth: number} | null>(null);

  // Pointer capture keeps every move routed to the handle for the whole drag —
  // window-level listeners lose events to the documents on either side.
  const onDividerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {startX: e.clientX, startWidth: width};
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    },
    [width],
  );

  const onDividerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragged.current = true;
    const next = drag.startWidth + (drag.startX - e.clientX);
    setWidth(Math.min(Math.round(window.innerWidth * 0.7), Math.max(MIN_WIDTH, Math.round(next))));
  }, []);

  const onDividerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    document.body.style.removeProperty('cursor');
    document.body.style.removeProperty('user-select');
  }, []);

  // In a narrow window the pane hides the page, so going somewhere in the page has to uncover it.
  const shown = useRef({activeTabId, primaryPageId});
  useEffect(() => {
    const before = shown.current;
    shown.current = {activeTabId, primaryPageId};
    const moved = before.activeTabId === activeTabId && before.primaryPageId && before.primaryPageId !== primaryPageId;
    if (narrow && splitOpen && moved) closeSplit();
  }, [activeTabId, closeSplit, narrow, primaryPageId, splitOpen]);

  // Focus can't stay in the hidden page. Once the pane closes, it returns to the button
  // that opened it, or that opened the menu it was chosen from.
  const covering = narrow && splitOpen;
  const contents = panes[1]?.pageId;
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    const pane = paneRef.current;
    if (!covering || !pane) return;
    const enter = () => {
      if (!pane.contains(document.activeElement)) pane.focus({preventScroll: true});
    };
    let timer: number | undefined;
    const active = document.activeElement;
    const menu = active?.closest('[role="menu"], [role="dialog"]');
    // A closing menu keeps focus until it is gone, then offers it to its own button.
    const closed = new MutationObserver(() => {
      if (menu?.isConnected) return;
      closed.disconnect();
      timer = window.setTimeout(enter);
    });
    if (menu) {
      opener.current ??= document.getElementById(menu.getAttribute('aria-labelledby') ?? '');
      closed.observe(document.body, {childList: true});
    } else if (!pane.contains(active)) {
      opener.current ??= active;
      enter();
    }
    return () => {
      closed.disconnect();
      window.clearTimeout(timer);
      if (paneRef.current) return; // Still open, showing something else or beside the page.
      if (opener.current instanceof HTMLButtonElement && opener.current.isConnected) opener.current.focus({preventScroll: true});
      opener.current = null;
    };
  }, [contents, covering]);

  if (!splitOpen || panes.length < 2) return null;
  const pane = panes[1];
  const focused = pane.id === focusedPaneId;
  const isFlow = pane.pageId === FLOW_PANE_ID;
  const isConfig = pane.pageId === CONFIG_PANE_ID;
  const isCustomise = pane.pageId === CUSTOMISE_PANE_ID;
  const isReview = pane.pageId === REVIEW_PANE_ID;
  const isLinks = pane.pageId === LINKS_PANE_ID;
  const isGraph = pane.pageId === GRAPH_PANE_ID;
  const isAgent = pane.pageId === AGENT_PANE_ID;
  const isHistory = pane.pageId === HISTORY_PANE_ID;
  const isPage = !isFlow && !isConfig && !isCustomise && !isReview && !isLinks && !isGraph && !isAgent && !isHistory; // a real document — gets make-main + the actions cluster

  return (
    <aside
      ref={paneRef}
      tabIndex={covering ? -1 : undefined}
      data-split-pane
      aria-label={t('pane.splitView')}
      style={{width}}
      onMouseDownCapture={() => focusPane(pane.id)}
      className={cn(
        'ob-sheet relative flex shrink-0 flex-col',
        'animate-in fade-in slide-in-from-right-4 duration-(--motion-slow) print:hidden',
        focused && 'ring-1 ring-inset ring-primary/15',
        PANE_COVERS,
      )}
    >
      {/* The drag handle: a slim hit area straddling the left border. */}
      <div
        onPointerDown={onDividerDown}
        onPointerMove={onDividerMove}
        onPointerUp={onDividerUp}
        onPointerCancel={onDividerUp}
        onContextMenu={suppressContextMenu}
        role="separator"
        aria-orientation="vertical"
        className={cn('absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize transition-colors hover:bg-primary/30', PANE_DIVIDER)}
      />
      {/* The split pane owns its page's chrome: hide / expand on the left, and
          the page-actions cluster ("…" menu + status/copy/star) on the right.
          It matches the primary nav bar's height (h-12) and carries no bottom
          border, so the secondary pane reads as a calm peek rather than a second
          framed toolbar. */}
      <div className={cn('relative flex h-12 shrink-0 items-center justify-between gap-1 px-2', HEADER_BAR)}>
        <div className="flex items-center gap-0.5">
          <IconButton onClick={() => closeSplit()} aria-label={t('pane.hide')} title={t('pane.hide')}>
            <PanelRightClose className="h-4 w-4" />
          </IconButton>
          {isPage && (
            <IconButton
              onClick={() => closePane('primary')}
              aria-label={t('pane.makeMain')}
              title={t('pane.makeMain')}
            >
              <Maximize2 className="h-4 w-4" />
            </IconButton>
          )}
        </div>
        {isPage && <PageActionsCluster pageId={pane.pageId} />}
      </div>
      {isFlow ? (
        // react-flow owns its own pan/zoom viewport — no ScrollArea around it.
        <div className="min-h-0 flex-1">
          <DataflowView />
        </div>
      ) : isGraph ? (
        // The page-link graph also owns its own react-flow viewport.
        <div className="min-h-0 flex-1">
          <GraphPaneBody />
        </div>
      ) : isConfig ? (
        <div className="min-h-0 flex-1">
          <KitConfigPaneBody />
        </div>
      ) : isCustomise ? (
        <div className="min-h-0 flex-1">
          <PageCustomiseBody />
        </div>
      ) : isReview ? (
        <div className="min-h-0 flex-1">
          <ReviewPaneBody />
        </div>
      ) : isLinks ? (
        <div className="min-h-0 flex-1">
          <LinksPaneBody />
        </div>
      ) : isHistory ? (
        <div className="min-h-0 flex-1">
          <HistoryPaneBody />
        </div>
      ) : isAgent ? (
        <div className="min-h-0 flex-1">
          <AgentPanel />
        </div>
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          {pane.pageId === HOME_PAGE_ID ? <HomeScreen /> : <ConnectedPageDocument key={pane.pageId} pageId={pane.pageId} />}
        </ScrollArea>
      )}
    </aside>
  );
}

export default SplitPane;
