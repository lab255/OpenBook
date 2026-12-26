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
/** The page's own header also has a title, which needs room with a mouse too. With window
 *  tabs, Back and Forward are in the title bar, so it runs out of room later. */
export const PAGE_HEADER_BAR = '[container:header_page-header/inline-size]';
export const TABBED_HEADER_BAR = '[container:header_tabbed-header/inline-size]';
export const SAVE_STATUS = {
  short: '@max-lg/header:sr-only',
  shortIcon: 'hidden @max-lg/header:inline-flex',
  long: '@max-4xl/header:sr-only',
  longIcon: 'hidden @max-4xl/header:inline-flex',
  actions: 'contents @max-4xl/header:hidden',
  icon: 'text-destructive hover:text-destructive',
  menu: 'max-w-64',
  message: 'whitespace-normal text-sm font-normal text-foreground',
};
/** In a narrow header a problem takes Present's place and the globe takes Share's, so
 *  neither pushes the title or moves a button. */
export const HEADER_GIVES_WAY = '@max-lg/header:hidden';
/** A narrow header keeps only the sidebar button, Back, the title and "…"; the rest are
 *  in "…". It folds just before a full-length title (200px) would start to shrink. A
 *  split pane's header has no title, so it folds only on touch, where buttons are 36px. */
export const HEADER_FOLDS_ON_TOUCH = 'pointer-coarse:@max-lg/header:hidden';
export const HEADER_FOLDS = 'pointer-coarse:@max-lg/header:hidden @max-lg/page-header:hidden @max-md/tabbed-header:hidden';
/** The title's limit goes on its bar and is inherited. Set on the title itself, inside
 *  the bar's own container, Chromium keeps the old one while the window is resized. */
export const HEADER_TITLE_ROOM = '[--title-max:200px] pointer-coarse:@max-lg/header:[--title-max:none] @max-lg/page-header:[--title-max:none] @max-md/tabbed-header:[--title-max:none]';
export const HEADER_TITLE = 'max-w-(--title-max)';
export const PUBLISHED_SHARE_ICON = 'hidden @max-lg/header:block';

/** The rows that replace a menu's contents fade in. */
export const MENU_STEP = 'motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-(--motion-base) motion-safe:ease-out-soft';

/** Which actions a page has isn't known until it is, so they all arrive with it. */
export const HEADER_ACTIONS_WAITING = 'invisible';

/** The database toolbar gives way by its own width, because a split is narrow on a
 *  wide screen: the row count goes, then the other views' names, then Group and Fields
 *  fold into View options, then the search field and the open view's name shrink. If
 *  that isn't enough, the tools move to a line of their own, never one by one. Phones
 *  scroll the line sideways instead. */
export const TOOLBAR = {
  bar: '@container/dbbar',
  tools: 'sm:@max-3xs/dbbar:flex-wrap sm:@max-3xs/dbbar:shrink',
  count: 'whitespace-nowrap sm:@max-2xl/dbbar:hidden',
  label: 'whitespace-nowrap sm:@max-xl/dbbar:sr-only',
  activeLabel: 'whitespace-nowrap sm:@max-sm/dbbar:sr-only',
  sharedLabel: 'whitespace-nowrap sm:@max-xl/dbbar:max-w-24 sm:@max-xl/dbbar:truncate',
  // Takes no room but stays laid out: the Group chip opens its menu from here.
  fold: 'flex items-center gap-1 sm:@max-lg/dbbar:invisible sm:@max-lg/dbbar:-ml-1 sm:@max-lg/dbbar:w-0 sm:@max-lg/dbbar:overflow-hidden',
  search: 'sm:@max-3xs/dbbar:basis-full',
  searchInput: 'sm:@max-md/dbbar:w-14',
  optionsIcon: 'sm:@max-lg/dbbar:hidden',
  moreIcon: 'hidden sm:@max-lg/dbbar:block',
};
