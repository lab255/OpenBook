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

/** On a phone, or beside a split, the title and Back need the room, so progress is only
 *  spoken. A problem has to be read, so it gets a line of its own under the header. */
export const HEADER_BAR = '@container/header';
export const SAVE_PROGRESS = '@max-lg/header:sr-only';
export const SAVE_PROBLEM = 'contents @max-4xl/header:absolute @max-4xl/header:inset-x-0 @max-4xl/header:top-full @max-4xl/header:flex @max-4xl/header:flex-wrap @max-4xl/header:items-center @max-4xl/header:border-b @max-4xl/header:border-border @max-4xl/header:bg-background @max-4xl/header:px-2.5 @max-4xl/header:py-1.5';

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
