import type {MenuDensity} from './menu-density';
import {APP_CHECKED, APP_ICON, APP_LABEL, APP_LIT, APP_SHORTCUT} from './menu-app-classes';

/**
 * One row recipe for both Radix menu families, so a right-click menu and a
 * dropdown cannot drift apart. The export viewer keeps its own geometry (ruling 8).
 *
 * One fill per list: the travelling FluidHover fill means "Enter acts here" and
 * nothing else. Checked and current rows carry a mark, never a second fill.
 * Marks use text ink, not the accent: some accents are too weak to read on white.
 */
const VIEWER = __OB_SAFE_EXPORT_VIEWER__;

/** The two families differ only in the viewer, which keeps each one's own classes. */
type MenuFamily = 'dropdown' | 'context';

const VIEWER_ROWS = {
  dropdown: {
    item: 'relative flex cursor-pointer select-none items-center rounded-sm px-2 outline-hidden focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
    check: 'relative flex cursor-pointer select-none items-center rounded-sm pl-8 pr-2 data-[state=checked]:bg-hover-strong outline-hidden focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
    sub: 'flex cursor-pointer select-none items-center rounded-sm px-2 outline-hidden data-[state=open]:bg-hover-strong',
    label: 'px-2 font-semibold',
  },
  context: {
    item: 'relative flex cursor-pointer select-none items-center rounded-sm px-2 outline-hidden transition-colors focus:bg-hover focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
    check: 'relative flex cursor-pointer select-none items-center rounded-sm pl-8 pr-2 outline-hidden transition-colors focus:bg-hover focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
    sub: 'flex cursor-pointer select-none items-center rounded-sm px-2 outline-hidden transition-colors focus:bg-hover focus:text-accent-foreground data-[state=open]:bg-hover',
    label: 'px-2 font-semibold text-foreground',
  },
};

// cursor-pointer: WKWebView only dispatches clicks to elements it treats as
// clickable, so a div menu item without it is dead on the desktop.
const ROW = 'relative flex cursor-pointer select-none items-center rounded-sm outline-hidden focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50';
const APP_ROWS = VIEWER ? null : {
  item: `${ROW} px-2 ${APP_ICON} ${APP_LIT}`,
  check: `${ROW} pl-8 pr-2 ${APP_CHECKED} ${APP_LIT}`,
  sub: `${ROW} px-2 ${APP_ICON} ${APP_LIT}`,
  label: APP_LABEL,
};

const row = (part: keyof typeof VIEWER_ROWS.dropdown) => (density: MenuDensity, family: MenuFamily): string => {
  const compact = density === 'compact';
  if (!APP_ROWS) return `${VIEWER_ROWS[family][part]} ${compact ? 'py-1 text-xs' : 'py-1.5 text-sm'}`;
  if (part === 'label') return `${APP_ROWS.label} ${compact ? 'text-[11px]' : 'text-xs'}`;
  return `${APP_ROWS[part]} ${compact ? 'py-1 text-xs' : 'min-h-control-sm py-1.5 text-sm leading-4'}`;
};

export const menuItemRow = row('item');
export const menuCheckRow = row('check');
export const menuSubTriggerRow = row('sub');
export const menuLabel = row('label');

/** Slot for the check, or for the row's own icon while it is unchecked. */
export const MENU_MARK = `absolute left-2 flex items-center justify-center ${VIEWER ? 'h-3.5 w-3.5' : 'h-4 w-4'}`;

export const menuSeparator = (family: MenuFamily): string => `-mx-1 my-1 h-px ${VIEWER && family === 'dropdown' ? 'bg-muted' : 'bg-border'}`;

export const menuShortcut = (family: MenuFamily): string => {
  if (!VIEWER) return APP_SHORTCUT;
  return family === 'dropdown' ? 'ml-auto text-xs tracking-widest opacity-60' : 'ml-auto pl-4 text-xs tracking-widest text-muted-foreground';
};

/** 2px clear of the parent panel, first row level with its trigger (4px padding + 1px border). */
export const SUBMENU_OFFSET = VIEWER ? {} : {sideOffset: 7, alignOffset: -5};
