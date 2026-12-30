import {afterEach, describe, expect, it, vi} from 'vitest';
import type {PageMeta} from '@book.dev/sdk';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {SidebarSection, SuggestedNav} from '@/components/SidebarSections';

const pages = vi.hoisted(() => [] as PageMeta[]);
vi.mock('@/providers', () => ({
  useNavigation: () => ({pages, currentPageId: null}),
  useTranslation: () => ({t: (key: string) => key}),
}));
vi.mock('@/components/PageContextMenu', () => ({PageMenuItems: () => null}));

afterEach(cleanup);

describe('sidebar section header context menu', () => {
  it('suppresses native context-menu fallthrough and keeps the collapse action', () => {
    render(
      <SidebarSection id="favorites" label="Favorites">
        <div>Favorite rows</div>
      </SidebarSection>,
    );

    const header = screen.getByRole('button', {name: 'Favorites'});
    expect(fireEvent.contextMenu(header)).toBe(false);
    expect(header.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(header);
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Favorite rows')).toBeNull();
  });
});

describe('Suggested', () => {
  const page = (id: string, name: string | null, more: Partial<PageMeta> = {}): PageMeta => ({
    id, name, icon: null, hostedDatabaseId: null, parentId: null, deletedAt: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...more,
  });
  const suggested = () => [...document.querySelectorAll('[data-sidebar-page-row] .grow')].map((el) => el.textContent);

  it('leaves out empty pages without a title, so they take no place from others', () => {
    const blank = (id: string) => page(id, null, {empty: true, updatedAt: '2026-01-05T00:00:00.000Z'});
    pages.splice(0, pages.length, blank('e1'), blank('e2'), blank('e3'), blank('e4'),
      page('written', null, {updatedAt: '2026-01-04T00:00:00.000Z'}), page('plan', 'Plan', {updatedAt: '2026-01-03T00:00:00.000Z'}));
    render(<SuggestedNav />);
    expect(suggested()).toEqual(['Untitled', 'Plan']);
  });

  it('keeps one that has subpages, and hides the section when nothing is left', () => {
    pages.splice(0, pages.length, page('folder', null, {empty: true}), page('sub', 'Sub', {parentId: 'folder', updatedAt: '2026-01-02T00:00:00.000Z'}));
    render(<SuggestedNav />);
    expect(suggested()).toEqual(['Sub', 'Untitled']);
    cleanup();
    pages.splice(0, pages.length, page('e', null, {empty: true}));
    render(<SuggestedNav />);
    expect(document.querySelector('[data-sidebar-section]')).toBeNull();
  });
});
