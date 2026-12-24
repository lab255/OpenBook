import {useId, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {IconButton} from '@/components/ui/icon-button';
import {MENU_WIDTH_LG} from '@/components/ui/menu-components';
import {ChevronLeft} from 'lucide-react';
import {DotsVerticalIcon} from '@radix-ui/react-icons';
import {useNavigation, useTranslation} from '@/providers';
import {pageDocActions, pageDocActionsVersion, subscribePageDocActions} from '@/lib/pageDocActions';
import {PageExportItems, PageMenuItems} from '@/components/PageContextMenu';
import {MENU_STEP} from '@/screens/page-app-classes';

interface FoldProps {
  /** Whether the header's buttons are folded into this menu; read as it opens. */
  isFolded?: () => boolean;
  /** The header also has Back and Forward. */
  forward?: boolean;
}

/** A narrow window has no room for two pages side by side (the shell's own limit). */
const NARROW_WINDOW = 768;

function HeaderMenuItems({pageId, isFolded, forward}: FoldProps & {pageId: string | null}) {
  const {canGoForward, goForward} = useNavigation();
  const {t} = useTranslation();
  const [folded] = useState(() => isFolded?.() ?? false);
  // Folded, Export shows its formats in place of the menu's rows: a submenu would open
  // off the edge of a phone. `null` until the first switch, when focus is the menu's.
  const [formats, setFormats] = useState<boolean | null>(null);
  const backRef = useRef<HTMLDivElement>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const labelId = useId();
  // The formats keep the width of the rows they replace, so only the height changes.
  const actionsRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>();
  const showFormats = () => {
    setWidth(actionsRef.current?.offsetWidth);
    setFormats(true);
  };
  useLayoutEffect(() => {
    if (formats !== null) (formats ? backRef : exportRef).current?.focus();
  }, [formats]);

  if (formats) {
    return (
      <div
        key="formats"
        role="group"
        aria-labelledby={labelId}
        className={MENU_STEP}
        style={{minWidth: width}}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setFormats(false);
        }}
      >
        <DropdownMenuItem
          ref={backRef}
          onSelect={(e) => {
            e.preventDefault();
            setFormats(false);
          }}
        >
          <ChevronLeft className="mr-2 h-4 w-4" />
          {t('nav.back')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel id={labelId}>{t('page.export')}</DropdownMenuLabel>
        <PageExportItems pageId={pageId} menu="dropdown" />
      </div>
    );
  }
  return (
    <div key="actions" ref={actionsRef} className={formats === false ? MENU_STEP : undefined}>
      <PageMenuItems
        pageId={pageId}
        surface="page"
        menu="dropdown"
        folded={folded ? {onForward: forward && canGoForward ? goForward : undefined, onExport: showFormats, exportRef} : undefined}
        omit={{openSplit: folded && window.innerWidth < NARROW_WINDOW}}
      />
    </div>
  );
}

/**
 * The page "…" actions menu. Targets {@link pageId} (defaults to the focused
 * page) so the split view's cluster can act on the right pane's page. Renders
 * the shared {@link PageMenuItems} `page` surface, so the click dropdown offers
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
