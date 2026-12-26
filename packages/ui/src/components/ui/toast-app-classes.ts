/** Class strings the export viewer never renders (see vite.viewer.config.js). */

export const TOAST = 'pointer-events-auto flex min-h-control-lg max-w-[min(28rem,calc(100vw-2rem))] items-center gap-1 rounded-lg border border-border bg-popover py-1 pl-3 pr-1 text-sm text-popover-foreground shadow-overlay';
/** Beside a long action, a message would be a tall, narrow column on a phone, so the
 *  action moves to a line of its own. */
export const TOAST_BODY = 'flex min-w-0 flex-1 flex-wrap items-center gap-1';
export const TOAST_ENTER = 'animate-in fade-in-0 slide-in-from-bottom-1 duration-(--motion-base) ease-out-soft';
/** Fades in place on the entrance tier's exit (`spring.moderate.exit`, set by the
 *  host), and stays faded until the host removes it. */
export const TOAST_LEAVE = 'pointer-events-none animate-out fade-out-0 fill-mode-forwards ease-in-out-soft';
