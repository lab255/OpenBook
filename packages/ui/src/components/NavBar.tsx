import BackForwardCluster from '@/components/BackForwardCluster';
import SideNavToggle from '@/components/SideNavToggle';
import BreadcrumbCluster from '@/components/BreadcrumbCluster';
import PageActionsCluster from '@/components/PageActionsCluster';
import WindowActionsCluster from '@/components/WindowActionsCluster';
import {useAssistant} from '@/components/useAssistant';
import {useLibraryClosed} from '@/lib/libraryClosed';
import {useNavigation} from '@/providers';
import {useNewPage} from '@/lib/newPage';
import {useCovered} from '@/lib/pageDocActions';
import {HEADER_ACTIONS_WAITING, PAGE_HEADER_BAR} from '@/screens/page-app-classes';
import {cn} from '@/lib/utils';

export default function NavBar() {
  // On desktop the sidebar toggle and back/forward live in the titlebar instead.
  // The page-actions cluster ("…" menu + status/copy/star) lives here in the
  // breadcrumb nav bar on every platform, acting on the *primary* pane; the
  // split view's right pane carries its own cluster (see SplitPane).
  const {inWindowTabs, panes, currentPageId} = useNavigation();
  const assistant = useAssistant();
  const {covers} = useLibraryClosed();
  const primaryPageId = covers ? null : panes[0]?.pageId ?? currentPageId;
  const arriving = useNewPage(primaryPageId);
  const covered = useCovered(primaryPageId) || !!arriving;
  return (
    <nav className={cn('sticky top-0 z-overlay flex h-12 items-center justify-between gap-2 border-b border-border bg-background/80 px-2 backdrop-blur-md print:hidden', PAGE_HEADER_BAR)}>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {!inWindowTabs && <SideNavToggle />}
        {!inWindowTabs && <BackForwardCluster />}
        <BreadcrumbCluster />
      </div>
      <div className={cn('flex items-center gap-1', primaryPageId === null && HEADER_ACTIONS_WAITING)}>
        <PageActionsCluster pageId={covered ? null : primaryPageId} arriving={arriving} assistant={assistant}>
          <WindowActionsCluster assistant={assistant} />
        </PageActionsCluster>
      </div>
    </nav>
  );
}
