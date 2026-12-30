/** App-only button states. vite.viewer.config.js keeps this file out of the export
 *  viewer's Tailwind scan; exported buttons keep their own hover (owner decision
 *  2026-12-22). `lib/fillStates.ts` computes the primary pair; the fallback is for
 *  hosts without a ThemeProvider. The red fill always has white text, so it darkens. */
export const APP_PRIMARY = 'bg-primary text-primary-foreground shadow-sm hover:bg-[var(--primary-hover,color-mix(in_srgb,hsl(var(--primary)),var(--press-ink)_8%))] active:bg-[var(--primary-press,color-mix(in_srgb,hsl(var(--primary)),var(--press-ink)_16%))]';
export const APP_DESTRUCTIVE = 'bg-destructive text-destructive-foreground shadow-xs hover:bg-[color-mix(in_srgb,hsl(var(--destructive)),black_8%)] active:bg-[color-mix(in_srgb,hsl(var(--destructive)),black_16%)]';
/** A small button that is tapped has the height of a large one. */
export const TOUCH_HEIGHT = 'pointer-coarse:h-control-lg';
