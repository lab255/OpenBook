import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import type {PageMeta} from '@book.dev/sdk';
import SideNav from '@/components/SideNav';
import {SidebarSection} from '@/components/SidebarSections';

const nav = vi.hoisted(() => ({pages: [] as PageMeta[], loading: true, currentPageId: 'a'}));
vi.mock('@/providers', () => ({
  useNavigation: () => nav,
  useHud: () => ({hud: {sideNav: {open: true, docked: true}}, setHud: () => undefined}),
  usePlatformCapabilities: () => ({servedSameOrigin: true}),
  useTranslation: () => ({t: (key: string) => key}),
}));
vi.mock('@/components', () => ({Drawer: ({children}: {children: React.ReactNode}) => children}));
vi.mock('@/components/HomeButton', () => ({default: () => null}));
vi.mock('@/components/ProfileMenu', () => ({default: () => null}));
vi.mock('@/components/TrashDialog', () => ({default: () => null}));
vi.mock('@/components/LibrarySelectMenu', () => ({default: () => null}));
vi.mock('@/components/SettingsButton', () => ({default: () => null}));
vi.mock('@/components/CommandToggle', () => ({default: () => null}));
vi.mock('@/components/OnboardingNudge', () => ({default: () => null}));
vi.mock('@/lib/libraryClosed', () => ({useLibraryClosed: () => ({refusal: null})}));
vi.mock('@/lib/networkView', () => ({useNetworkViewOnly: () => false}));
vi.mock('@/lib/rights', () => ({useLibraryRights: () => ({settled: true, change: true})}));
vi.mock('@/components/PageContextMenu', () => ({PageMenuItems: () => null}));
vi.mock('use-resize-observer', () => ({useResizeObserver: () => ({ref: () => {}, width: 320, height: 480})}));

afterEach(() => { cleanup(); localStorage.clear(); });

it('shows the pages together with what stands above them, when the list is there', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const {rerender} = render(<SideNav />);
  expect(screen.getByText('nav.pages').closest('.invisible')).not.toBeNull();
  Object.assign(nav, {loading: false, pages: ['a', 'b'].map((id) => ({id, name: id, parentId: null, icon: null, hostedDatabaseId: null, deletedAt: null, createdAt: at, updatedAt: at}))});
  rerender(<SideNav />);
  expect(screen.getByText('nav.pages').closest('.invisible')).toBeNull();
});

it('never opens a section that was left closed', () => {
  localStorage.setItem('openbook.sidebar.sections', JSON.stringify({suggested: false}));
  const seen: boolean[] = [];
  const Row = () => { seen.push(true); return null; };
  render(<SidebarSection id="suggested" label="Suggested"><Row /></SidebarSection>);
  expect(seen).toEqual([]);
});

it('draws a line under the heading of the pages while the list is scrolled', () => {
  Object.assign(nav, {loading: false});
  const {container, rerender} = render(<SideNav />);
  const heading = screen.getByText('nav.pages').parentElement!;
  const list = container.querySelector('[data-radix-scroll-area-viewport]')!;
  expect(heading.classList).toContain('border-transparent');
  for (const [top, line] of [[40, 'border-border'], [0, 'border-transparent']] as const) {
    list.scrollTop = top;
    fireEvent.scroll(list);
    expect(heading.classList).toContain(line);
  }
  // Another library starts at its top.
  list.scrollTop = 40;
  fireEvent.scroll(list);
  Object.assign(nav, {loading: true});
  rerender(<SideNav />);
  expect(heading.classList).toContain('border-transparent');
});

it('has one quiet line where the pages will be, and no second set of first steps', () => {
  Object.assign(nav, {loading: false, pages: []});
  render(<SideNav />);
  expect(document.querySelector('[data-pages-empty]')?.textContent).toBe('nav.emptyPagesHint');
  expect(document.querySelectorAll('[data-pages-empty] button')).toHaveLength(0);
});
