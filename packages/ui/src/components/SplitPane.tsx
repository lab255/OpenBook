import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {ChevronLeft, Maximize2, PanelRightClose} from 'lucide-react';
import {ScrollArea} from '@/components/ui/scroll-area';
import {Button} from '@/components/ui/button';
import {IconButton} from '@/components/ui/icon-button';
import PageActionsCluster from '@/components/PageActionsCluster';
import {PaneDocument, DataflowView, HomeScreen} from '@/screens';
import {AGENT_PANE_ID, CONFIG_PANE_ID, CUSTOMISE_PANE_ID, FLOW_PANE_ID, GRAPH_PANE_ID, HISTORY_PANE_ID, HOME_PAGE_ID, LINKS_PANE_ID, REVIEW_PANE_ID} from '@/lib/homePage';
import {closeKitPanel, getKitPanel, setKitPanelHost, subscribeKitPanel} from '@/blockeditor/kit/kitPanel';
import {PageCustomiseBody} from '@/components/appearance/PageCustomiseBody';
import {ReviewPaneBody} from '@/components/review/ReviewPaneBody';
import {LinksPaneBody} from '@/components/links/LinksPaneBody';
import {GraphPaneBody} from '@/components/graph/GraphPaneBody';
import {HistoryPaneBody} from '@/components/history/HistoryPaneBody';
import {AgentPanel} from '@/components/AgentPanel';
import {useLibraryClosed} from '@/lib/libraryClosed';
import {usePaneFocus} from '@/components/usePaneFocus';
import {useNavigation, useTranslation} from '@/providers';
import {cn} from '@/lib/utils';
import {useNewPage} from '@/lib/newPage';
import {useCovered} from '@/lib/pageDocActions';
import {HEADER_BAR, PANE_BACK, PANE_COVERS, PANE_DIVIDER} from '@/screens/page-app-classes';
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

/** What the page keeps beside a row, in px. Less, and the row covers it. */
const PAGE_MIN = 448;
/** Beside the page, in px. A phone turned on its side needs it as much as a drag does. */
const MIN_WIDTH = 320;
const normalWidth = () => (typeof window === 'undefined' ? 480 : Math.min(560, Math.max(MIN_WIDTH, Math.round(window.innerWidth * 0.42))));

/**
 * The split view's secondary page: a full-height pane docked at the window's
 * right edge (alongside the assistant panel), sliding in like a side peek
 * rather than carving the document area in two. Its left edge drags to
 * resize; the header closes it. The primary document keeps the NavBar and
 * the full editing surface. In a narrow window the pane covers the page instead, and a
 * database's row already does so where the page would be left too narrow.
 */
export function SplitPane() {
  const {t} = useTranslation();
  const {panes, focusedPaneId, splitOpen, focusPane, closeSplit, closePane, activeTabId, primaryPageId, pageLabel} = useNavigation();
  const {refusal} = useLibraryClosed();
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
  // The room both have together: the window without the sidebar.
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    const desk = paneRef.current?.parentElement;
    if (!splitOpen || !desk || typeof ResizeObserver === 'undefined') return;
    const measure = () => setRoom(desk.clientWidth);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(desk);
    return () => resize.disconnect();
  }, [splitOpen]);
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

  // Someone who made the pane wide themselves wants the page beside it.
  const crowded = !!panes[1]?.row && room - Math.min(width, normalWidth()) < PAGE_MIN;
  const covering = splitOpen && (narrow || crowded);

  // A pane that hides the page has to uncover it when someone goes elsewhere in the page.
  const shown = useRef({activeTabId, primaryPageId});
  useEffect(() => {
    const before = shown.current;
    shown.current = {activeTabId, primaryPageId};
    const moved = before.activeTabId === activeTabId && before.primaryPageId && before.primaryPageId !== primaryPageId;
    if (covering && moved) closeSplit();
  }, [activeTabId, closeSplit, covering, primaryPageId]);

  usePaneFocus({paneRef, splitOpen, covering, contents: panes[1]?.pageId, closeSplit});

  const arriving = useNewPage(panes[1]?.pageId);
  const covered = useCovered(panes[1]?.pageId) || !!arriving;
  if (!splitOpen || panes.length < 2) return null;
  const pane = panes[1];
  const focused = pane.id === focusedPaneId;
  const back = covering && pane.row && primaryPageId ? pageLabel(primaryPageId) : null;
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
      // Taking it away from a focused pane, when the window widens, would drop the focus.
      tabIndex={covering || (paneRef.current && paneRef.current === document.activeElement) ? -1 : undefined}
      data-split-pane
      data-covers={(crowded && !narrow) || undefined}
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
        <div className={cn('flex items-center gap-0.5', back && 'min-w-0')}>
          {back ? (
            <Button variant="ghost" size="xs" onClick={() => closeSplit()} aria-label={t('pane.backTo', {page: back})} className={PANE_BACK.button}>
              <ChevronLeft className={PANE_BACK.icon} />
              <span className={PANE_BACK.name}>{back}</span>
            </Button>
          ) : <IconButton onClick={() => closeSplit()} aria-label={t('pane.hide')} title={t('pane.hide')}>
            <PanelRightClose className="h-4 w-4" />
          </IconButton>}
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
        {isPage && (arriving || !covered) && <PageActionsCluster pageId={covered ? null : pane.pageId} arriving={arriving} />}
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
          {pane.pageId === HOME_PAGE_ID ? !refusal && <HomeScreen /> : <PaneDocument pageId={pane.pageId} />}
        </ScrollArea>
      )}
    </aside>
  );
}

export default SplitPane;
