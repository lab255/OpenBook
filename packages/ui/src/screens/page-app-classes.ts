/** Class strings the export viewer never renders (see vite.viewer.config.js). */

/** A database fills a narrow window, so the block handles' reserve waits for room. */
export const DATABASE_PAGE_COLUMN = 'max-w-none sm:px-[var(--obe-gutter-room)]';

/** On the page tools' row: its first glyph lines up with the title's left edge, and the
 *  hover box hangs outside it. */
export const HEADER_TOOLS = '-ml-1.5 pointer-coarse:-ml-2.5';

/** The path measures its own bar, not the window: a split pane is narrow on a wide
 *  screen. Below 28rem only the current page shows. */
export const CRUMB_BAR = '@container min-w-20 flex-1';
export const CRUMB_WIDE = 'hidden @md:flex';

/** On a phone, or beside a split, the title and Back need the room, so the save status
 *  is only spoken there, and a problem shows as an icon. The messages for a trashed
 *  page and a conflict are long, so they need a wider header than the rest. */
export const HEADER_BAR = '@container/header';
/** The page's own header also has a title, which needs room with a mouse too. */
export const PAGE_HEADER_BAR = '[container:header_page-header/inline-size]';
export const SAVE_STATUS = {
  short: '@max-lg/header:sr-only',
  shortIcon: 'hidden @max-lg/header:inline-flex',
  long: '@max-4xl/header:sr-only',
  longIcon: 'hidden @max-4xl/header:inline-flex',
  actions: 'contents @max-4xl/header:hidden',
  icon: 'text-destructive hover:text-destructive',
  menu: 'max-w-64',
  who: 'max-w-80 truncate',
  message: 'whitespace-normal text-sm font-normal text-foreground',
};
/** In a narrow header a problem takes Present's place and the globe takes Share's, so
 *  neither pushes the title or moves a button. */
export const HEADER_GIVES_WAY = '@max-lg/header:hidden';
/** A narrow header keeps only the sidebar button, Back, the title and "…"; the rest are
 *  in "…". A container is measured inside its padding, so with a mouse 27rem is a 448px
 *  header. That keeps a page whole beside a split at 1280px (457px, or 479px, by where the
 *  split was opened) and beside the docked sidebar in any window. On touch, where buttons
 *  are 36px, it is 32rem. A split pane's header has no title, so it folds only on touch. */
export const HEADER_FOLDS_ON_TOUCH = 'pointer-coarse:@max-lg/header:hidden';
export const HEADER_FOLDS = 'pointer-coarse:@max-lg/header:hidden @max-[27rem]/page-header:hidden';
/** The title's limit goes on its bar and is inherited. Set on the title itself, inside
 *  the bar's own container, Chromium keeps the old one while the window is resized. */
export const HEADER_TITLE_ROOM = '[--title-max:200px] pointer-coarse:@max-lg/header:[--title-max:none] @max-[27rem]/page-header:[--title-max:none]';
export const HEADER_TITLE = 'max-w-(--title-max)';
/** The assistant's button leaves first, while the title still has all of its 200px. Its dot
 *  and its state are then on "…". Open, it takes the split button's place and stays. */
export const ASSISTANT_FOLDS = 'pointer-coarse:@max-[37rem]/page-header:hidden @max-lg/page-header:hidden';
export const ASSISTANT_STATE_ON_MENU = 'hidden pointer-coarse:@max-[37rem]/page-header:block pointer-coarse:@max-[37rem]/page-header:sr-only @max-lg/page-header:block @max-lg/page-header:sr-only';
export const ASSISTANT_DOT_ON_MENU = 'hidden pointer-coarse:@max-[37rem]/page-header:block @max-lg/page-header:block';
/** On the icon's corner, wherever the button's size puts it. */
export const ASSISTANT_DOT = {
  row: 'ml-2 size-2 shrink-0 rounded-full',
  corner: 'pointer-events-none absolute left-1/2 top-1/2 size-2 translate-x-1 -translate-y-2.5 rounded-full ring-2 ring-background',
  running: 'bg-muted-foreground',
  finished: 'bg-primary',
  // The text orange is brown on white, and has to outshine the blue.
  approval: 'bg-[hsl(24_95%_46%)] dark:bg-[var(--obe-fg-orange)]',
};
export const PUBLISHED_SHARE_ICON = 'hidden @max-lg/header:block';

/** The rows that replace a menu's contents fade in. */
export const MENU_STEP = 'motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-(--motion-base) motion-safe:ease-out-soft';

/** Which actions a page has isn't known until it is, so they all arrive with it. */
export const HEADER_ACTIONS_WAITING = 'invisible';

/** The database toolbar gives way by its own width, because a split is narrow on a
 *  wide screen: the row count goes, then the other views' names, then Group and Fields
 *  fold into View options, then the search field shortens, then it and the open view's
 *  name shrink to icons. From the fold on it is one line: views that don't fit scroll,
 *  and a menu lists them all. Phones scroll the whole line sideways instead. */
export const TOOLBAR = {
  bar: '@container/dbbar',
  // Asks for no width of its own, so the tools never wrap to a second line.
  views: 'sm:@max-lg/dbbar:min-w-0 sm:@max-lg/dbbar:grow sm:@max-lg/dbbar:basis-0 sm:@max-lg/dbbar:flex-nowrap sm:@max-3xs/dbbar:min-w-23',
  // The padding keeps focus rings from being cut off.
  strip: 'contents sm:@max-lg/dbbar:-m-1 sm:@max-lg/dbbar:flex sm:@max-lg/dbbar:min-w-0 sm:@max-lg/dbbar:items-center sm:@max-lg/dbbar:gap-0.5 sm:@max-lg/dbbar:overflow-x-auto sm:@max-lg/dbbar:p-1 sm:@max-lg/dbbar:[scrollbar-width:none]',
  stripCut: 'sm:@max-lg/dbbar:ob-edge-fade-x sm:@max-lg/dbbar:pr-5',
  // Scrolled: a view is cut off at the start as well.
  stripCutBoth: 'sm:@max-lg/dbbar:[mask-image:linear-gradient(to_right,transparent,black_1.25rem,black_calc(100%-1.25rem),transparent)] sm:@max-lg/dbbar:pr-5',
  // Narrower than its tools, as in a column of a page: they scroll in their line.
  tools: 'sm:@max-3xs/dbbar:-m-1 sm:@max-3xs/dbbar:min-w-0 sm:@max-3xs/dbbar:max-w-max sm:@max-3xs/dbbar:shrink sm:@max-3xs/dbbar:grow sm:@max-3xs/dbbar:basis-0 sm:@max-3xs/dbbar:overflow-x-auto sm:@max-3xs/dbbar:p-1 sm:@max-3xs/dbbar:[scrollbar-width:none]',
  newLabel: 'sm:@max-sm/dbbar:sr-only',
  count: 'whitespace-nowrap sm:@max-2xl/dbbar:hidden',
  label: 'whitespace-nowrap sm:@max-xl/dbbar:sr-only',
  activeLabel: 'whitespace-nowrap sm:@max-sm/dbbar:sr-only',
  sharedLabel: 'whitespace-nowrap sm:@max-xl/dbbar:max-w-24 sm:@max-xl/dbbar:truncate',
  // Takes no room but stays laid out: the Group chip opens its menu from here.
  fold: 'flex items-center gap-1 sm:@max-lg/dbbar:invisible sm:@max-lg/dbbar:-ml-1 sm:@max-lg/dbbar:w-0 sm:@max-lg/dbbar:overflow-hidden',
  searchInput: 'sm:@max-md/dbbar:w-14 sm:@max-sm/dbbar:not-focus:placeholder-shown:w-0',
  optionsIcon: 'sm:@max-lg/dbbar:hidden',
  moreIcon: 'hidden sm:@max-lg/dbbar:block',
};

/** What sits under the toolbar gives way with it: how the view is grouped, and folding
 *  all columns of a board, are both in View options. */
export const UNDER_TOOLBAR = {
  bar: '@container/dbunder',
  fold: '@max-lg/dbunder:hidden',
};

/** Columns that go on past a board's edge fade out there. Scrolled to the end, the last one is
 *  clear of the fade. */
export const BOARD_SCROLL = 'not-print:ob-edge-fade-x not-print:pr-5';

/** A table row's tools stand at the edge of its name, which gives way while they show, so
 *  they never cover it. Until then they wait there unseen. The cell counts as one fixed
 *  width in the table: otherwise every column would move when they come. On touch they
 *  always show, 36px apart. In a narrow window only "…" is left, whose menu has the others. */
export const ROW_TOOLS = {
  cell: 'relative not-print:[contain:inline-size] not-print:[contain-intrinsic-inline-size:12.5rem]',
  name: 'text-ellipsis',
  bar: 'absolute inset-y-0 right-0 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity print:hidden group-hover:static group-hover:pl-1 group-hover:opacity-100 focus-within:static focus-within:pl-1 focus-within:opacity-100 has-[[data-state=open]]:static has-[[data-state=open]]:pl-1 has-[[data-state=open]]:opacity-100 pointer-coarse:static pointer-coarse:gap-3 pointer-coarse:pl-2 pointer-coarse:opacity-100',
  tool: 'ob-hit',
  open: 'ob-hit max-sm:hidden',
  add: 'pointer-coarse:hidden max-sm:hidden',
};

/** A typed name that wasn't saved, always on one line. The rest of its row starts right of the
 *  Name column (at least 220px) and stays there when the table scrolls sideways. In a table
 *  too narrow for that, the buttons are icons beside the name. Fingers get 36px each. */
export const UNSAVED_NAME = {
  table: '@container',
  name: 'min-w-0 truncate text-sm',
  beside: 'flex shrink-0 items-center gap-1 pointer-coarse:gap-3.5 pointer-coarse:pl-2 @min-[30rem]:hidden',
  retryIcon: 'ob-hit text-destructive hover:text-destructive aria-disabled:opacity-50',
  rest: 'ob-fixed-controls sticky left-[calc(220px+0.5rem)] flex w-fit items-center gap-2 whitespace-nowrap',
  mark: 'text-xs text-destructive',
  after: 'flex items-center gap-1 pointer-coarse:gap-3 @max-[30rem]:hidden',
  trying: 'animate-spin motion-reduce:animate-none',
  inPlace: 'absolute',
  replaced: 'opacity-0',
  /** In a row that exists, the other columns have values, so all of it is in the Name column. */
  cell: '@container',
  tools: 'flex shrink-0 items-center gap-1 pl-1 print:hidden pointer-coarse:gap-3.5 pointer-coarse:pl-2',
  /** With no button beside it, something red has to be in sight. */
  markIcon: 'size-3.5 shrink-0 text-destructive',
  markIfNone: 'size-3.5 shrink-0 text-destructive @min-[18rem]:hidden',
  markIfRoom: 'whitespace-nowrap text-xs text-destructive @max-[18rem]:sr-only',
  foot: 'ob-fixed-controls sticky left-2 flex w-fit max-w-[calc(100cqw-1.25rem)] items-center gap-2 py-0.5',
  /** A long text has the button under it in a narrow table, with an outline, as nothing beside it
   *  says that it can be pressed. The outline is taken off the 36px for a finger, so they are given back. */
  footLong: '@max-[30rem]:flex-col @max-[30rem]:items-start @max-[30rem]:gap-1.5 @max-[30rem]:py-1.5 @max-[30rem]:[&>button]:border @max-[30rem]:[&>button]:border-input @max-[30rem]:pointer-coarse:[&>button]:before:-inset-y-[5px]',
  footText: 'min-w-0 text-xs text-destructive',
  action: 'relative shrink-0 aria-disabled:opacity-50 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-1',
};

/** A value of a row that isn't saved yet: in red, and with "Try again" over the end of its cell,
 *  or before the button that some cells have there. */
export const KEPT_VALUE = {
  cell: 'relative has-[[data-kept]]:text-destructive',
  mark: 'absolute right-0.5 top-1/2 flex -translate-y-1/2 rounded-md bg-background print:hidden',
  markPinned: 'absolute right-7 top-1/2 flex -translate-y-1/2 rounded-md bg-background print:hidden',
  retry: 'ob-hit text-destructive hover:text-destructive',
};

/** The page's own text, above its database. While that is one line of text, it sits close
 *  under the title, so an empty page has no gap there. The line keeps its height: focus
 *  must not move the database. Read-only pages hide an empty line anyway. */
export const DATABASE_PAGE_TEXT =
  'not-has-[.obe-compact>.obe-row~.obe-row]:has-[.obe-compact:not(.obe-readonly)>[data-block-type=paragraph]]:-mt-4 not-has-[.obe-compact>.obe-row~.obe-row]:has-[.obe-compact:not(.obe-readonly)>[data-block-type=paragraph]]:-mb-3';

/** In a narrow window the side pane covers the page instead of squeezing it, and so does a
 *  database's row where the page would be left too narrow (`data-covers`). The page keeps its
 *  size and scroll position underneath, hidden so taps, focus and screen readers skip it. */
export const PAGE_UNDER_PANE = 'not-print:max-md:has-[+[data-split-pane]]:invisible not-print:has-[+[data-covers]]:invisible';
export const PANE_COVERS =
  'outline-hidden max-md:-ml-[100%] max-md:w-full! max-md:[border-radius:var(--ob-page-radius)]! max-md:ring-0 max-md:before:hidden! data-covers:-ml-[100%] data-covers:w-full! data-covers:[border-radius:var(--ob-page-radius)]! data-covers:ring-0 data-covers:before:hidden!';
export const PANE_DIVIDER = 'max-md:hidden in-data-covers:hidden';
/** The way back from a row to the page it covers, by name. */
export const PANE_BACK = {button: 'min-w-0 max-w-64 gap-0.5 pl-1 pr-2 text-sm font-normal', icon: 'h-4 w-4 shrink-0', name: 'truncate'};
/** Long names, as in German, fit whole on the smallest phone. */
export const PANE_CHOICES = 'max-sm:[&>button]:px-1';
export const PANE_TILE = 'max-sm:px-1';
export const PANE_TILE_NAME = 'max-sm:gap-1';

/** Below the width that docks the sidebar, its lists share one scroll area, so a short
 *  screen isn't split between three. Wider sidebars keep the page tree's own. */
export const SIDEBAR_SCROLL = 'max-md:min-h-0 max-md:flex-1 max-md:overflow-y-auto md:contents';
export const SIDEBAR_SHELF = 'max-md:max-h-none max-md:overflow-visible max-md:pb-0';
export const SIDEBAR_PAGES = 'max-md:overflow-visible max-md:border-t-0';
export const SIDEBAR_TREE = 'max-md:h-auto!';
/** Touch has no hover to reveal the star, and unseen it would still take taps. A long press
 *  offers the same action. */
export const FAVORITE_REMOVE = 'pointer-coarse:hidden';

