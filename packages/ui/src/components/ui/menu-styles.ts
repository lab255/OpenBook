import type {MenuDensity} from './menu-density';

/**
 * One row recipe for both Radix menu families, so a right-click menu and a
 * dropdown cannot drift apart. The export viewer keeps its own geometry (ruling 8).
 *
 * One fill per list: the travelling FluidHover fill means "Enter acts here" and
 * nothing else. Checked and current rows carry a mark, never a second fill.
 * Marks use text ink, not the accent: some accents are too weak to read on white.
 */
const VIEWER = __OB_SAFE_EXPORT_VIEWER__;

// cursor-pointer: WKWebView only dispatches clicks to elements it treats as
// clickable, so a div menu item without it is dead on the desktop.
const ROW = 'relative flex cursor-pointer select-none items-center rounded-sm outline-hidden focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50';
// Leading glyphs sit one step back from the label; a destructive row overrides the ink.
const ICON = '[&>svg]:shrink-0 [&>svg:first-child]:text-[var(--menu-icon,hsl(var(--muted-foreground)))]';

// Secondary text needs more ink on the lit row: plain muted drops to 3.5:1 there in dark.
const LIT = VIEWER ? '' : 'data-highlighted:[--color-muted-foreground:hsl(var(--foreground)/0.88)]';

const size = (density: MenuDensity): string =>
  density === 'compact' ? 'py-1 text-xs' : VIEWER ? 'py-1.5 text-sm' : 'min-h-control-sm py-1.5 text-sm leading-4';

export const menuItemRow = (density: MenuDensity): string => `${ROW} px-2 ${VIEWER ? '' : ICON} ${LIT} ${size(density)}`;

export const menuCheckRow = (density: MenuDensity): string =>
  `${ROW} pl-8 pr-2 ${VIEWER ? 'data-[state=checked]:bg-hover-strong' : 'data-[state=checked]:font-medium'} ${LIT} ${size(density)}`;

export const menuSubTriggerRow = (density: MenuDensity): string =>
  `${ROW} px-2 ${VIEWER ? 'data-[state=open]:bg-hover-strong' : ICON} ${size(density)}`;

/** Slot for the check, or for the row's own icon while it is unchecked. */
export const MENU_MARK = `absolute left-2 flex items-center justify-center ${VIEWER ? 'h-3.5 w-3.5' : 'h-4 w-4'}`;

export const menuLabel = (density: MenuDensity): string => VIEWER
  ? `px-2 font-semibold ${density === 'compact' ? 'py-1 text-xs' : 'py-1.5 text-sm'}`
  : `px-2 pb-1 pt-1.5 font-medium text-muted-foreground ${density === 'compact' ? 'text-[11px]' : 'text-xs'}`;

export const MENU_SEPARATOR = `-mx-1 my-1 h-px ${VIEWER ? 'bg-muted' : 'bg-border'}`;

export const MENU_SHORTCUT = VIEWER
  ? 'ml-auto text-xs tracking-widest opacity-60'
  : '-my-1 ml-auto flex shrink-0 items-center pl-6 text-xs text-muted-foreground';

/** 2px clear of the parent panel, first row level with its trigger (4px padding + 1px border). */
export const SUBMENU_OFFSET = VIEWER ? {} : {sideOffset: 7, alignOffset: -5};
