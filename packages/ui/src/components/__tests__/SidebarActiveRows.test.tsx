import {afterEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {useResizeObserver} from 'use-resize-observer';
import type {PageMeta} from '@book.dev/sdk';
import FavoritesNav from '@/components/FavoritesNav';
import {SidebarPageRow} from '@/components/SidebarSections';
import {Tree} from '@/components/ui/tree';

const mocks = vi.hoisted(() => ({
  currentPageId: 'selected',
  pages: [] as PageMeta[],
  selectPageInPane: vi.fn(),
}));

vi.mock('@/providers', () => ({
  useNavigation: () => ({
    currentPageId: mocks.currentPageId,
    pages: mocks.pages,
    selectPageInPane: mocks.selectPageInPane,
  }),
  useTranslation: () => ({t: (key: string) => (key === 'nav.favorites' ? 'Favorites' : key)}),
}));

vi.mock('@/components/PageContextMenu', () => ({PageMenuItems: () => null}));
vi.mock('use-resize-observer', () => ({
  useResizeObserver: vi.fn(() => ({ref: () => {}, width: 320, height: 480})),
}));

const page = (id: string, name: string): PageMeta => ({
  id,
  name,
  icon: null,
  hostedDatabaseId: null,
  parentId: null,
  deletedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
});

// The selection treatment stays the brand tint (APPFIT-3.9), but is expressed
// through the `--color-sidebar-selection*` tokens instead of `*-primary`
// literals: on the opt-in ACCENT sidebar the sheet IS the primary, so primary
// ink measured 1.00–1.17:1 against it (sidebar-accent-contrast.spec). The
// tokens resolve to primary/15 · primary · primary/20 on the tinted default,
// and to the sheet veil + flipped sheet foreground under `.ob-accent-chrome`.
function expectPersistentSelection(row: HTMLElement): void {
  const classes = row.className.split(/\s+/);
  expect(classes).toContain('bg-sidebar-selection-wash');
  expect(classes).toContain('text-sidebar-selection');
  expect(classes).toContain('hover:bg-sidebar-selection-wash-strong');
  expect(classes).toContain('before:w-0.5');
  expect(classes).toContain('before:bg-sidebar-selection');
  expect(classes).not.toContain('font-medium');
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  mocks.pages = [];
  mocks.selectPageInPane.mockClear();
});

describe('sidebar tree sizing', () => {
  it.each([
    [undefined, undefined, '', ''],
    [0, 0, '', ''],
    [0, 480, '', '480px'],
    [320, 0, '320px', ''],
  ] as const)('leaves unmeasured or collapsed axes auto-sized at %s × %s', (width, height, cssWidth, cssHeight) => {
    vi.mocked(useResizeObserver).mockReturnValueOnce({ref: () => {}, width, height});
    const data = [{id: 'selected', name: 'Tree page'}];
    const {rerender} = render(<Tree data={data} />);
    const area = screen.getByRole('treeitem').closest('[data-radix-scroll-area-viewport]')!.parentElement!;
    expect(area.style.width).toBe(cssWidth);
    expect(area.style.height).toBe(cssHeight);

    rerender(<Tree data={data} />);
    expect(area.style.width).toBe('320px');
    expect(area.style.height).toBe('480px');
  });
});

describe('selected sidebar page rows', () => {
  it('uses a sheet-relative foreground wash for unselected row hover', () => {
    mocks.currentPageId = 'other';
    render(<SidebarPageRow page={page('unselected', 'Unselected page')} />);
    expect(screen.getByText('Unselected page').parentElement!.className.split(/\s+/)).toContain(
      'hover:bg-[hsl(var(--sheet-1-foreground)/0.06)]',
    );
    mocks.currentPageId = 'selected';
  });

  it('keeps the Favorites row strong on hover and adds a metric-free rail', () => {
    mocks.pages = [page('selected', 'Favorite page')];
    localStorage.setItem('openbook.favorites', JSON.stringify(['selected']));
    render(<FavoritesNav />);

    expectPersistentSelection(screen.getByText('Favorite page').parentElement!);
  });

  it('keeps the flat section row strong on hover and adds a metric-free rail', () => {
    render(<SidebarPageRow page={page('selected', 'Suggested page')} />);

    expectPersistentSelection(screen.getByText('Suggested page').parentElement!);
  });

  it('brings the current page into view once the tree has its height, until the person scrolls', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const rect = (top: number, bottom: number) => ({top, bottom}) as DOMRect;
    // The list shows 0–100; the current row sits at 480–508 of its content.
    const measure = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const scrolled = this.closest('[data-radix-scroll-area-viewport]')?.scrollTop ?? 0;
      return this.hasAttribute('data-tree-current') ? rect(480 - scrolled, 508 - scrolled) : rect(0, 100);
    });
    const size = (height?: number) => vi.mocked(useResizeObserver).mockReturnValueOnce({ref: () => {}, width: 320, height});
    const data = [{id: 'first', name: 'First page'}, {id: 'last', name: 'Last page'}];

    size(undefined);
    const {rerender} = render(<Tree data={data} selectedItemId="last" />);
    const viewport = screen.getByText('Last page').closest('[data-radix-scroll-area-viewport]')!;
    expect(viewport.scrollTop).toBe(0);
    size(100);
    rerender(<Tree data={data} selectedItemId="last" />);
    expect(viewport.scrollTop).toBe(408);

    fireEvent.wheel(viewport);
    viewport.scrollTop = 0;
    size(90);
    rerender(<Tree data={data} selectedItemId="last" />);
    expect(viewport.scrollTop).toBe(0);
    // Scrolling the row itself would also move the boxes around a closed sidebar.
    expect(scrollIntoView).not.toHaveBeenCalled();
    measure.mockRestore();
  });

  it('keeps the tree row strong on hover and adds a metric-free rail', () => {
    render(<Tree data={[{id: 'selected', name: 'Tree page'}]} selectedItemId="selected" />);

    expectPersistentSelection(screen.getByRole('treeitem'));
  });
});
