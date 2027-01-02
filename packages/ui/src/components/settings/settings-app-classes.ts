/** Class strings the export viewer never renders. vite.viewer.config.js keeps this
 *  file out of its Tailwind scan so exported documents don't carry them. */

/** The segmented control until the Able one loads: the same track, height and colours. */
export const SEGMENT_TRACK = 'ob-ring-inside flex h-control-sm gap-0.5 rounded-md bg-muted p-0.5 contrast-more:border contrast-more:border-foreground';
export const SEGMENT = 'flex h-full min-w-0 flex-auto basis-auto cursor-pointer items-center justify-center gap-1.5 rounded-[4px] px-2.5 text-sm transition-colors focus-visible:outline-hidden focus-visible:shadow-[var(--ring-control)]';
/** Forced colours drop fills and shadows, so the segment gets a system outline there. */
export const SEGMENT_ON = 'bg-background text-foreground shadow-xs ring-1 ring-foreground/15 contrast-more:ring-foreground dark:bg-foreground/15 forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]';
export const SEGMENT_OFF = 'text-muted-foreground hover:text-foreground';

// Size the palette from its pane. Leave room for the longest translated
// name beside the colour dot even in a compact two-column row.
export const SWATCH_GRID = 'grid gap-2 @min-[324px]:grid-cols-2 @min-[490px]:grid-cols-3';
export const SWATCH = 'flex h-control-lg cursor-pointer items-center gap-1 rounded-md border pl-2 pr-1 @min-[532px]:gap-2 @min-[532px]:px-2.5 text-sm transition-colors focus-visible:outline-hidden focus-visible:shadow-[var(--ring-control)]';
export const SWATCH_ON = 'border-foreground/50 bg-hover font-medium contrast-more:border-foreground forced-colors:outline-2 forced-colors:outline-[Highlight]';
export const SWATCH_OFF = 'border-border hover:bg-hover';

export const SETTINGS_RAIL = 'ob-accent-chrome flex w-full shrink-0 flex-col gap-1 bg-sheet-1 px-3 pb-3 pt-3 text-sheet-1-foreground sm:w-[210px]';
/** Icon buttons on the rail keep its ink on hover, not the page's. */
export const SETTINGS_RAIL_ICON = 'in-data-[sidebar=accent]:hover:text-sheet-1-foreground';
/** In the narrow layout the window controls sit on the rail. */
export const SETTINGS_RAIL_CONTROLS = 'ob-accent-chrome in-data-[sidebar=accent]:[&>button]:hover:text-sheet-1-foreground';
export const SETTINGS_RAIL_CORNERS = 'rounded-t-xl sm:rounded-l-xl sm:rounded-tr-none';
/** On the field, not the rail: its ink must not follow a full-accent rail. */
export const SETTINGS_SEARCH_ICON = 'pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-placeholder-foreground';
/** The accent ring can't show on a full-accent rail, so fields take the rail's own ink there. */
export const SETTINGS_RAIL_FIELD = 'bg-background text-foreground in-data-[sidebar=accent]:focus-visible:shadow-[0_0_0_2px_hsl(var(--sheet-1-foreground))]';
export const SETTINGS_SEARCH_FIELD = `${SETTINGS_RAIL_FIELD} pl-7`;
/** The travelling fill alone marks the active result. It carries the forced-colours
 *  outline too, because menuInk.css clears outlines on listbox options there. */
export const SETTINGS_RESULT_FILL = 'bg-sidebar-selection-wash forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]';
export const SETTINGS_RAIL_LIST = 'relative isolate -mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 max-sm:max-h-64';
/** Selection is colour only: an accent fill and icon, never a weight. The label keeps
 *  full ink. Hover is neutral (sidebarColours.css), so the two can't be confused. */
export const SETTINGS_TAB = 'flex shrink-0 justify-start gap-2 px-2 text-sm font-normal hover:bg-transparent';
export const SETTINGS_TAB_ON = 'bg-sidebar-selection-wash text-sheet-1-foreground hover:bg-sidebar-selection-wash hover:text-sheet-1-foreground [&>svg]:text-sidebar-selection forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]';

// On narrow screens the controls sit in the rail. Otherwise start the scroll
// viewport below them (12px inset + 28/36px button + 8px clearance).
export const SETTINGS_PANEL_INSET = 'max-sm:pt-6 sm:mt-12 sm:pointer-coarse:mt-14';

/** One version with its button. On a phone the button has a line of its own, whatever its label. */
export const UPDATE_ROW = 'flex flex-col items-start gap-3 rounded-md border border-border px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6';
export const WHATS_NEW = 'mt-0.5 w-fit rounded-[4px] text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-hidden focus-visible:shadow-[var(--ring-control)]';
