/** Red ink on a surface: app only, so the export viewer never scans this file
 *  (see vite.viewer.config.js). `--danger-ink` is made for text; the button red is
 *  a fill and too faint to read. The hover wash is red, not the accent, and the ink
 *  deepens with it, so the label is never harder to read than at rest. */
export const DANGER_HOVER = 'hover:bg-[hsl(var(--danger-ink)/0.08)] hover:text-[color-mix(in_srgb,hsl(var(--danger-ink)),hsl(var(--foreground)))] active:bg-[hsl(var(--danger-ink)/0.12)] focus-visible:text-[hsl(var(--danger-ink))]';
export const DANGER_INK = 'text-[hsl(var(--danger-ink))]';
export const DANGER_OUTLINE = `${DANGER_INK} ${DANGER_HOVER}`;
