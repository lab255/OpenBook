/**
 * Tailwind classes only the app's menus, selects and palette use.
 *
 * The export viewer renders the old menu geometry (ruling 8) but inlines every
 * class Tailwind finds in this package. Its build skips this file
 * (`vite.viewer.config.js`), so nothing here adds weight to a shared document.
 * Keep app-only menu utilities here rather than in the components.
 */

// Secondary text and key caps need more ink on the lit row: plain muted drops
// to 3.5:1 there in dark.
export const APP_LIT = 'data-highlighted:[--color-muted-foreground:hsl(var(--foreground)/0.88)] data-highlighted:[--color-muted-foreground-strong:hsl(var(--foreground))]';
export const APP_OPTION = 'hover:[--color-muted-foreground:hsl(var(--foreground)/0.88)] focus-visible:[--color-muted-foreground:hsl(var(--foreground)/0.88)] flex min-h-control-sm w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm leading-4 outline-hidden';
export const APP_DIVIDER = '-mx-1 my-1 h-px bg-border';
export const APP_COMMAND_ROW = 'aria-selected:[--color-muted-foreground:hsl(var(--foreground)/0.88)] aria-selected:[--color-muted-foreground-strong:hsl(var(--foreground))] relative flex min-h-control-sm cursor-pointer select-none items-center rounded-md px-2 py-1.5 text-sm leading-4 outline-hidden aria-[current=page]:font-medium aria-selected:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 [&_*]:pointer-events-none';

/** The travelling fill; it steps back on a parent row while its submenu has focus. */
export const APP_FILL = 'transition-[background-color] duration-(--motion-fast) bg-(--menu-fill) data-aside:bg-(--menu-fill-aside)';
/** The palette's fill also fades: while a search is out, no row may be lit. */
export const APP_PALETTE_FILL = 'transition-[background-color,opacity] duration-(--motion-fast) bg-(--menu-fill)';
export const APP_BUTTON_ROW = 'relative flex min-h-control-sm w-full cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm leading-4 outline-hidden transition-colors hover:bg-(--menu-fill) focus-visible:bg-(--menu-fill)';

// Leading glyphs sit one step back from the label; a destructive row overrides the ink.
export const APP_ICON = '[&>svg]:shrink-0 [&>svg:first-child]:text-[var(--menu-icon,hsl(var(--muted-foreground)))]';
export const APP_CHECKED = 'data-[state=checked]:font-medium';
export const APP_LABEL = 'px-2 pb-1 pt-1.5 font-medium text-muted-foreground';
export const APP_SHORTCUT = '-my-1 ml-auto flex shrink-0 items-center pl-6 text-xs text-muted-foreground';
export const APP_DESTRUCTIVE = '[--color-destructive:hsl(var(--danger-ink))] data-highlighted:[--color-destructive:var(--danger-ink-lit)] [--menu-icon:currentColor] [--menu-fill:var(--danger-fill)]';
/** A small text button that opens the rest of a list: a full row under a finger. */
export const APP_FOLD = 'pointer-coarse:min-h-9 pointer-coarse:w-full pointer-coarse:text-left';
export const APP_WIDTH = {sm: 'w-max min-w-40 max-w-80', md: 'w-max min-w-52 max-w-80', lg: 'w-max min-w-60 max-w-80'};

/** A long press opens the menu beside the finger, and Radix only moves it up or down to
 *  fit, so on a phone its far edge left the screen. This slides it back in. Touch only:
 *  under a mouse it would put a row beneath the pointer, and the release would pick it. */
export const APP_KEEP_INSIDE = 'pointer-coarse:max-w-[calc(100vw-20px)] pointer-coarse:data-[side=right]:[translate:min(0px,calc(var(--radix-context-menu-content-available-width)-100%))] pointer-coarse:data-[side=left]:[translate:max(0px,calc(100%-var(--radix-context-menu-content-available-width)))]';

/** A submenu shown as a list in place: its title is the row's text without the icon. */
export const APP_LIST_LABEL = '[&>svg]:hidden';
export const APP_LIST_ROWS = 'w-auto min-w-0 max-w-none';

/** A round colour swatch in a menu: a row's minimum height would make it an oval. */
export const APP_SWATCH = 'min-h-0! pointer-coarse:size-7';

/** The sidebar row a right-click menu belongs to stays lit while the menu is open. */
export const APP_MENU_OWNER = 'data-[state=open]:bg-[hsl(var(--sheet-1-foreground)/0.1)]';

/* The palette field is pinned to a fixed top edge and the list grows and shrinks
   below it, so the input never moves while you type. Rows are 28px, as in every
   menu; the 18px key caps must not stretch them.
   A fade marks rows still below; the scroll padding keeps the lit row clear of it. */
export const APP_PINNED = 'self-start mt-[max(6vh,calc(50vh-236px))]';
export const APP_PALETTE = '**:[[cmdk-list]]:max-h-[min(420px,60vh)] **:[[cmdk-list]]:h-[calc(var(--cmdk-list-height,420px)+16px)] **:[[cmdk-list]]:scroll-pt-2 **:[[cmdk-list]]:scroll-pb-8 **:[[cmdk-list]]:p-2 **:[[cmdk-list]]:transition-[height] **:[[cmdk-list]]:duration-(--motion-base) **:[[cmdk-list]]:ease-out-soft **:[[cmdk-list-sizer]]:relative [&_[data-more]]:[mask-image:linear-gradient(to_bottom,black_calc(100%-28px),transparent)] '
  + '**:[[cmdk-group]]:p-0 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:pb-1 **:[[cmdk-group-heading]]:pt-3 [&_[data-fluid-hover]+[cmdk-group]_[cmdk-group-heading]]:pt-1 **:[[cmdk-item]]:px-2 [&_[cmdk-item]_kbd]:-my-1 '
  + '**:[[cmdk-input-wrapper]]:px-4 **:[[cmdk-input]]:h-12';
export const APP_ESC = '-mr-1 ml-2 flex h-control-sm shrink-0 cursor-pointer items-center rounded-md px-1 outline-hidden focus-visible:shadow-[var(--ring-control)]';

/** A person in a list or at the sidebar's foot: avatar, name, and the address under it. */
export const PERSON_TEXT = 'flex min-w-0 flex-1 flex-col text-left leading-4';
export const PERSON_NAME = 'truncate text-sm font-medium leading-5';
export const PERSON_DETAIL = 'truncate text-xs font-normal text-muted-foreground';
/** The sidebar's foot has two lines, so it is taller than a one-line control. */
export const PERSON_FOOT = 'h-auto! min-h-control-lg min-w-0 grow justify-start gap-2 px-2 py-1';
/** The plain figure of somebody without a name. */
export const PERSON_FIGURE = 'h-3/5 w-3/5';
export const PERSON_AVATAR = 'h-7 w-7 text-[11px] [&[data-avatar-kind=emoji]]:text-base';
export const PERSON_MENU = 'w-72 max-w-[calc(100vw-20px)]';
/** Five and a half rows of 44px, so a longer list shows that it scrolls. */
export const PERSON_LIST = 'flex max-h-[242px] flex-col overflow-y-auto overscroll-contain';
export const PERSON_ROW = 'min-h-11! shrink-0 gap-2 py-1 aria-checked:bg-brand/10';
/** Under a name, so it reads as part of that account. */
export const PERSON_ACTION = 'pl-11';
/** Settings' list of accounts. In a narrow window a signed-out account's state and its
 *  way back go under the name, so the name keeps its room. */
export const ACCOUNT_LIST = '@container flex flex-col gap-1.5';
export const ACCOUNT_SIGNED_OUT = '@max-[30rem]:flex-wrap';
export const ACCOUNT_WAY_BACK = 'flex shrink-0 items-center gap-3 @max-[30rem]:order-last @max-[30rem]:basis-full @max-[30rem]:justify-between @max-[30rem]:pl-12';
/** In a narrow window the list marks only the account in use and the signed-out ones. */
export const ACCOUNT_DORMANT = '@max-[30rem]:hidden';
/** A button that names the account: a long address wraps inside it. */
export const ACCOUNT_LEAVE = 'h-auto! min-h-control-sm max-w-full whitespace-normal! py-1 text-left';
/** A long address wraps, so the action before or after it is never cut off. */
export const PERSON_WRAP = 'min-w-0 [overflow-wrap:anywhere]';

/** A button that shows while its row is hovered shows all the time where nothing hovers. */
export const ROW_BUTTON_ON_TOUCH = '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100';
/** Such a button in a row with one line of text, which keeps its height. */
export const ROW_BUTTON_IN_LINE = '-my-1';
