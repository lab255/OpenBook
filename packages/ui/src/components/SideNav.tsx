import {useRef} from 'react';
import {Drawer} from '@/components';
import HomeButton from '@/components/HomeButton';
import {useHud, useNavigation, usePlatformCapabilities} from '@/providers';
import ProfileMenu from '@/components/ProfileMenu';
import TrashDialog from '@/components/TrashDialog';
import LibrarySelectMenu from '@/components/LibrarySelectMenu';
import SettingsButton from '@/components/SettingsButton';
import FavoritesNav from '@/components/FavoritesNav';
import {SuggestedNav} from '@/components/SidebarSections';
import LibraryNavigationTree from '@/components/LibraryNavigationTree';
import CommandToggle from '@/components/CommandToggle';
import OnboardingNudge from '@/components/OnboardingNudge';
import {suppressContextMenu} from '@/lib/suppressContextMenu';
import {NARROW, useMediaQuery} from '@/lib/useMediaQuery';
import {useLibraryRights} from '@/lib/rights';
import {cn} from '@/lib/utils';
import {SIDEBAR_PAGES, SIDEBAR_SCROLL, SIDEBAR_SHELF} from '@/screens/page-app-classes';

export default function SideNav() {
  const {hud} = useHud();
  // On desktop the library switcher lives in the titlebar instead.
  const {inWindowTabs, loading} = useNavigation();
  // The sidecar-served LAN UI renders for a network guest: drop the account
  // footer (ProfileMenu self-hides too) and its bordered strip — sign-in is
  // unsupported over a plain-LAN origin (STAB-9).
  const {servedSameOrigin} = usePlatformCapabilities();
  const {settled, person} = useLibraryRights();
  const drawer = useMediaQuery(NARROW);
  const pagesRef = useRef<HTMLDivElement>(null);
  return (
    <Drawer open={hud.sideNav.open} docked={hud.sideNav.docked}>
      <div className="flex h-full flex-col">
        {!inWindowTabs && (
          <div className="px-1 pt-2" onContextMenu={suppressContextMenu}>
            <LibrarySelectMenu />
          </div>
        )}
        {/* Every row and heading starts 12px in: a 4px gutter, then the row's own 8px. */}
        <div className="flex flex-col px-1 pb-1.5 pt-1" onContextMenu={suppressContextMenu}>
          <HomeButton />
          <CommandToggle />
          <SettingsButton />
          {/* Its place is kept until it is known who is here, so that nothing moves for most. */}
          {person ? <TrashDialog /> : !settled && <div className="h-7" aria-hidden />}
        </div>
        {/* Separate the action buttons from the navigable content below. */}
        <div className="mx-3 border-t border-border/60" />
        {/* Favourites and suggestions come out of the page list. Until it is there nothing shows, so
            that the pages are drawn once, where they stay. */}
        <div className={cn(SIDEBAR_SCROLL, loading && 'invisible')} data-sidebar-scroll>
          {/* Favourites + recent — scrollable, so a long list never crowds out the
              page tree (which keeps the remaining space). In a drawer everything
              scrolls together, and the pages come before our suggestions. */}
          <div className={cn('min-h-0 max-h-[42%] shrink-0 overflow-y-auto pb-1', SIDEBAR_SHELF)}>
            <FavoritesNav />
            {!drawer && <SuggestedNav />}
          </div>
          <div ref={pagesRef} className={cn('mt-1 min-h-0 flex-1 overflow-hidden border-t border-border/40', SIDEBAR_PAGES)}>
            <LibraryNavigationTree />
          </div>
          {drawer && <SuggestedNav />}
          <OnboardingNudge list={drawer ? undefined : pagesRef} />
        </div>
        {!servedSameOrigin && (
          <div className="flex items-center border-t border-border/60 px-1 py-1.5" onContextMenu={suppressContextMenu}>
            <ProfileMenu />
          </div>
        )}
      </div>
    </Drawer>
  );
}
