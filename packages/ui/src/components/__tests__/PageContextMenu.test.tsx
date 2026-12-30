import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {registerPageDocActions} from '@/lib/pageDocActions';
import NavContextMenu from '../NavContextMenu';
import {PageMenu, PageMenuItems} from '../PageContextMenu';
import {ContextMenu, ContextMenuContent, ContextMenuTrigger} from '../ui/context-menu';

const mocks = vi.hoisted(() => ({
  openInNew: vi.fn(),
  openInSplit: vi.fn(),
  goForward: vi.fn(),
  copyLink: vi.fn(async () => true),
  favorite: false,
  showToast: vi.fn(),
}));

const labels: Record<string, string> = {
  'menu.favorite': 'Add to favorites',
  'menu.openTab': 'Open in new tab',
  'menu.openWindow': 'Open in new window',
  'menu.openSplit': 'Open in split view',
  'menu.rename': 'Rename',
  'menu.copyLink': 'Copy link',
  'menu.duplicate': 'Duplicate',
  'menu.moveTo': 'Move to…',
  'menu.addSubpage': 'Add subpage',
  'menu.addDatabase': 'Add database',
  'menu.moveToTrash': 'Move to trash',
};

vi.mock('@/providers', () => ({
  useNavigation: () => ({
    openInNew: mocks.openInNew,
    openInSplit: mocks.openInSplit,
    canGoForward: true,
    goForward: mocks.goForward,
    currentPageId: 'page-1',
    createSubpage: vi.fn(),
    duplicatePage: vi.fn(),
    deletePage: vi.fn(),
    selectPage: vi.fn(),
    pages: [{id: 'page-1'}],
  }),
  usePlatformCapabilities: () => ({deepLink: false}),
  useTranslation: () => ({t: (key: string) => labels[key] ?? key}),
  useHud: () => ({setHud: vi.fn()}),
  useConfirm: () => vi.fn(),
  usePreferences: () => ({preferences: {general: {confirmOnTrash: false}}}),
}));

vi.mock('@/i18n', async (original) => ({...(await original<typeof import('@/i18n')>()), t: (key: string) => key}));
vi.mock('@/components/ShareDialog', () => ({useSharingCapability: () => ({supported: true})}));
vi.mock('@/lib/rights', () => ({
  useRights: () => ({settled: true, can: () => true}),
  useLibraryRights: () => ({settled: true, open: true, change: true, member: true, owner: true}),
  useSettingsTabWorks: () => () => true,
}));
vi.mock('@/lib/useCopyPageLink', () => ({useCopyPageLink: () => mocks.copyLink}));
vi.mock('@/lib/pageFullWidth', () => ({usePageFullWidth: () => false, togglePageFullWidth: vi.fn()}));
vi.mock('@/lib/favorites', () => ({isFavorite: () => mocks.favorite, toggleFavorite: vi.fn()}));
vi.mock('@/components/ui/toast', () => ({showToast: mocks.showToast}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderRowMenu(omit?: Readonly<{openTab?: boolean; openWindow?: boolean}>): void {
  render(
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button type="button">Page row</button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <PageMenuItems pageId="page-1" omit={omit} />
      </ContextMenuContent>
    </ContextMenu>,
  );
  fireEvent.contextMenu(screen.getByRole('button', {name: 'Page row'}));
}

function itemLabels(): string[] {
  return screen.getAllByRole('menuitem').map((item) => item.textContent ?? '');
}

describe('PageMenuItems row surface', () => {
  it('keeps the default sidebar row action set unchanged', () => {
    renderRowMenu();

    expect(itemLabels()).toEqual([
      'Add to favorites',
      'Rename',
      'Duplicate',
      'Move to…',
      'Copy link',
      'Open in new tab',
      'Open in new window',
      'Open in split view',
      'Add subpage',
      'Add database',
      'Move to trash',
    ]);
  });

  it('can omit host-redundant tab and window targets without changing other row actions', () => {
    renderRowMenu({openTab: true, openWindow: true});

    expect(itemLabels()).toEqual([
      'Add to favorites',
      'Rename',
      'Duplicate',
      'Move to…',
      'Copy link',
      'Open in split view',
      'Add subpage',
      'Add database',
      'Move to trash',
    ]);
  });
});

describe('a row that leaves nothing to see', () => {
  const choose = async (name: string) => {
    renderRowMenu();
    fireEvent.click(screen.getByRole('menuitem', {name}));
    await Promise.resolve();
    cleanup();
    return mocks.showToast.mock.calls.splice(0).map(([toast]) => toast.message);
  };

  it('confirms a copied link and an added favorite', async () => {
    expect(await choose('Copy link')).toEqual(['menu.linkCopied']);
    mocks.copyLink.mockResolvedValueOnce(false);
    expect(await choose('Copy link')).toEqual([]);
    expect(await choose('Add to favorites')).toEqual(['menu.favoriteAdded']);
    mocks.favorite = true;
    expect(await choose('menu.unfavorite')).toEqual([]);
    mocks.favorite = false;
  });
});

describe('the header menu', () => {
  const open = (folded: boolean): string[] => {
    render(<NavContextMenu pageId="page-1" isFolded={() => folded} forward />);
    fireEvent.keyDown(screen.getByRole('button'), {key: 'Enter'});
    return itemLabels();
  };
  afterEach(() => vi.unstubAllGlobals());

  it('takes in the buttons a narrow touch header folds away, each once', () => {
    vi.stubGlobal('innerWidth', 420);
    const items = open(true);
    expect(items.slice(0, 7)).toEqual(['page.present', 'page.presentPresenter', 'share.open', 'Copy link', 'Add to favorites', 'nav.forward', 'Rename']);
    expect(new Set(items).size).toBe(items.length);
    expect(items).not.toContain('Open in split view');
    fireEvent.click(screen.getByText('nav.forward'));
    expect(mocks.goForward).toHaveBeenCalledOnce();
  });

  it('shows the export formats in place, with a way back', () => {
    const runExport = vi.fn();
    const unregister = registerPageDocActions('page-1', {exportKinds: ['md', 'html'], runExport});
    open(true);
    // Nothing in the folded menu may open beside it.
    expect(document.querySelectorAll('[role=menuitem][data-state]')).toHaveLength(0);
    const exportRow = () => screen.getByRole('menuitem', {name: 'page.export'});
    expect(exportRow().hasAttribute('aria-haspopup')).toBe(false);
    fireEvent.click(exportRow());
    expect(itemLabels()).toEqual(['nav.back', 'page.exportMarkdown', 'page.exportHtml']);
    expect(screen.getByRole('group', {name: 'page.export'})).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('nav.back');
    fireEvent.keyDown(document.activeElement!, {key: 'ArrowLeft'});
    expect(document.activeElement).toBe(exportRow());
    fireEvent.keyDown(exportRow(), {key: 'ArrowRight'});
    fireEvent.click(screen.getByText('nav.back'));
    expect(document.activeElement).toBe(exportRow());
    fireEvent.click(exportRow());
    fireEvent.click(screen.getByText('page.exportHtml'));
    expect(runExport).toHaveBeenCalledWith('html');
    expect(screen.queryByRole('menu')).toBeNull();
    unregister();
  });

  it('keeps split view where the window has room for it', () => {
    vi.stubGlobal('innerWidth', 1024);
    expect(open(true)).toContain('Open in split view');
  });

  it('is unchanged beside a header that shows its buttons', () => {
    const items = open(false);
    expect(items.slice(0, 5)).toEqual(['Add to favorites', 'Rename', 'Duplicate', 'Move to…', 'share.open']);
    expect(items).not.toContain('Copy link');
    expect(items).not.toContain('nav.forward');
    expect(items).toContain('page.present');
  });
});

describe('the page menu from a right-click or long press', () => {
  const open = (width: number, touch: boolean): void => {
    vi.stubGlobal('innerWidth', width);
    vi.stubGlobal('matchMedia', (query: string) => ({matches: touch && query === '(pointer: coarse)', addEventListener: vi.fn(), removeEventListener: vi.fn()}));
    render(
      <ContextMenu>
        <ContextMenuTrigger>Page</ContextMenuTrigger>
        <ContextMenuContent>
          <PageMenu pageId="page-1" menu="context" />
        </ContextMenuContent>
      </ContextMenu>,
    );
    fireEvent.contextMenu(screen.getByText('Page'));
  };
  const submenus = () => screen.getAllByRole('menuitem').filter((row) => row.getAttribute('aria-haspopup') === 'menu').map((row) => row.textContent);
  let unregister: () => void;
  beforeEach(() => {
    unregister = registerPageDocActions('page-1', {exportKinds: ['md'], runExport: vi.fn()});
  });
  afterEach(() => {
    unregister();
    vi.unstubAllGlobals();
  });

  it('shows Present and Export in place on a phone, each with a way back', () => {
    open(390, true);
    expect(submenus()).toEqual([]);
    for (const [name, rows] of [
      ['page.present', ['nav.back', 'page.presentFull', 'page.presentPresenter']],
      ['page.export', ['nav.back', 'page.exportMarkdown']],
    ] as const) {
      fireEvent.click(screen.getByRole('menuitem', {name}));
      expect(itemLabels()).toEqual(rows);
      fireEvent.click(screen.getByText('nav.back'));
      expect(document.activeElement).toBe(screen.getByRole('menuitem', {name}));
    }
  });

  it.each([
    ['a mouse in a narrow window', 390, false],
    ['touch in a wide window', 1024, true],
  ])('keeps the submenus for %s', (_, width, touch) => {
    open(width, touch);
    expect(submenus()).toEqual(['page.present', 'page.export']);
  });
});
