import {useState, useSyncExternalStore} from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {IconButton} from '@/components/ui/icon-button';
import {MENU_WIDTH_LG} from '@/components/ui/menu-components';
import {DotsVerticalIcon} from '@radix-ui/react-icons';
import {useNavigation, useTranslation} from '@/providers';
import {pageDocActions, pageDocActionsVersion, subscribePageDocActions} from '@/lib/pageDocActions';
import {PageMenu} from '@/components/PageContextMenu';
import {NARROW_WINDOW} from '@/components/ui/menu-lists';

interface FoldProps {
  /** Whether the header's buttons are folded into this menu; read as it opens. */
  isFolded?: () => boolean;
  /** The header also has Back and Forward. */
  forward?: boolean;
}

function HeaderMenuItems({pageId, isFolded, forward}: FoldProps & {pageId: string | null}) {
  const {canGoForward, goForward} = useNavigation();
  const [folded] = useState(() => isFolded?.() ?? false);
  return (
    <PageMenu
      pageId={pageId}
      menu="dropdown"
      folded={folded ? {onForward: forward && canGoForward ? goForward : undefined} : undefined}
      omit={{openSplit: folded && window.innerWidth < NARROW_WINDOW}}
    />
  );
}

/**
 * The page "…" actions menu. Targets {@link pageId} (defaults to the focused
 * page) so the split view's cluster can act on the right pane's page. Renders
 * the shared {@link PageMenu}, so the click dropdown offers
 * the same actions as right-clicking the page body.
 */
export default function NavContextMenu({pageId, isFolded, forward}: FoldProps & {pageId?: string | null} = {}) {
  const {currentPageId: focusedPageId} = useNavigation();
  const {t} = useTranslation();
  const currentPageId = pageId !== undefined ? pageId : focusedPageId;

  // The open document registers its capabilities; subscribe so the trigger's
  // accessible name flips to "Page actions" once the page is ready to act on.
  useSyncExternalStore(subscribePageDocActions, pageDocActionsVersion, pageDocActionsVersion);
  const docActions = pageDocActions(currentPageId);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* The accessible name flips to "Page actions" once the open document
            has registered its capabilities — it doubles as the signal (for
            assistive tech and tests alike) that the page is ready to act on.
            Registration happens in post-mount effects, so the first client
            render still matches the server HTML. */}
        <IconButton aria-label={docActions ? t('page.actions') : t('menu.options')}>
          <DotsVerticalIcon className="h-4 w-4"/>
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent className={MENU_WIDTH_LG}>
        <HeaderMenuItems pageId={currentPageId} isFolded={isFolded} forward={forward} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
