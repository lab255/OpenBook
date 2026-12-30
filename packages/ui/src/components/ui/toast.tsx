import {useSyncExternalStore} from 'react';
import {X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {IconButton} from '@/components/ui/icon-button';
import {cn} from '@/lib/utils';
import {exitFallbackMs, spring} from '@/lib/springs';
import {t} from '@/i18n';
import {TOAST, TOAST_BODY, TOAST_ENTER, TOAST_LEAVE} from './toast-app-classes';

/**
 * A minimal toast layer: a module-singleton queue (the same bridge pattern as
 * `pageSaveStatus`) so any code — providers, menus, plain libs — can call
 * {@link showToast} without threading React context, and a single
 * {@link ToastHost} mounted in DefaultLayout renders the stack.
 *
 * First consumer: the "Moved to trash — Undo" affordance. Deliberately small —
 * no variants, no promise tracking — grow it only when a real need appears.
 *
 * A11y notes (adversarial review, 2026-07-03): the live region is mounted
 * permanently (content arriving *with* a fresh `aria-live` node is not
 * announced by most screen readers), items carry no extra `role` (the
 * container already announces), and hovering or focusing the stack pauses
 * auto-dismiss so an Undo is reachable at leisure (WCAG 2.2.1).
 */

export interface ToastInput {
  message: string;
  /** Optional action rendered as a button (e.g. "Undo"). Dismisses the toast. */
  actionLabel?: string;
  onAction?: () => void;
  /** The person closed it with its close button. */
  onClose?: () => void;
  /** The one way back to something: no close button, and it stays, also after its action, until {@link dismissToast}. */
  keep?: boolean;
  /** Auto-dismiss delay; defaults to 7s (toasts with an action deserve slack).
   *  Pass `Infinity` for a persistent toast that only dismisses explicitly
   *  (close button / action) — e.g. "security update ready, restart". */
  durationMs?: number;
}

interface ToastItem extends ToastInput {
  id: number;
  durationMs: number;
  /** Dismissed and fading out; no longer interactive. */
  leaving?: boolean;
}


let items: ToastItem[] = [];
let seq = 0;
let version = 0;
let paused = false;
let hovered = false;
let focusedToast: number | null = null;
let returnTo: HTMLElement | null = null;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const notify = (): void => {
  version += 1;
  listeners.forEach((cb) => cb());
};

export function dismissToast(id: number): void {
  if (!__OB_SAFE_EXPORT_VIEWER__ && !items.some((item) => item.id === id && !item.leaving)) return;
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
  if (__OB_SAFE_EXPORT_VIEWER__) {
    items = items.filter((item) => item.id !== id);
    notify();
    return;
  }
  items = items.map((item) => (item.id === id ? {...item, leaving: true} : item));
  if (!items.some((item) => !item.leaving)) hovered = false;
  // Inert can clear focus without a blur. Move it while the button is still live.
  if (focusedToast === id) {
    const target = returnTo;
    focusedToast = null;
    returnTo = null;
    if (target?.isConnected) target.focus({preventScroll: true});
    else document.querySelector<HTMLElement>('main')?.focus({preventScroll: true});
  }
  if (!hovered && focusedToast === null) resumeAll();
  notify();
  setTimeout(() => {
    items = items.filter((item) => item.id !== id);
    notify();
  }, exitFallbackMs(spring.moderate));
}

/** Whether it is still up, rather than closed or timed out. */
export const isToastOpen = (id: number): boolean => items.some((item) => item.id === id && !item.leaving);

const arm = (item: ToastItem): void => {
  // Persistent toast: no timer at all (setTimeout would coerce Infinity to 0
  // and dismiss immediately). Dismissal is the close button or the action.
  if (!Number.isFinite(item.durationMs)) return;
  timers.set(
    item.id,
    setTimeout(() => dismissToast(item.id), item.durationMs),
  );
};

/** Pause auto-dismiss while the pointer or focus is on the stack. */
const pauseAll = (): void => {
  if (paused) return;
  paused = true;
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
};

/** Resume auto-dismiss (each surviving toast gets its full duration again). */
const resumeAll = (): void => {
  if (!paused) return;
  paused = false;
  for (const item of items) if (__OB_SAFE_EXPORT_VIEWER__ || !item.leaving) arm(item);
};

/** Show a toast. Returns its id (usable with {@link dismissToast}). */
export function showToast(input: ToastInput): number {
  const id = ++seq;
  const item: ToastItem = {...input, id, durationMs: input.durationMs ?? 7000};
  items = [...items, item];
  if (!paused) arm(item);
  notify();
  return id;
}

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const getVersion = (): number => version;

function Toast({item}: {item: ToastItem}) {
  return (
    <div
      data-toast-id={item.id}
      inert={item.leaving}
      className={cn(TOAST, item.leaving ? TOAST_LEAVE : TOAST_ENTER)}
      style={item.leaving ? {animationDuration: `${spring.moderate.exit.duration}s`} : undefined}
    >
      <div className={TOAST_BODY}>
        {/* The least width before the action moves below: 8rem, or enough for two lines.
            A short message needs less. */}
        <span className="flex-1 pr-2" style={{minWidth: `min(100%, max(${item.message.length / 4}em, min(8rem, ${item.message.length / 2}em)))`}}>{item.message}</span>
        {item.actionLabel && (
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => {
              item.onAction?.();
              if (__OB_SAFE_EXPORT_VIEWER__ || !item.keep) dismissToast(item.id);
            }}
          >
            {item.actionLabel}
          </Button>
        )}
      </div>
      {(__OB_SAFE_EXPORT_VIEWER__ || !item.keep) && <IconButton
        aria-label={t('common.close')}
        onClick={() => {
          item.onClose?.();
          dismissToast(item.id);
        }}
      >
        <X className="h-4 w-4" />
      </IconButton>}
    </div>
  );
}

/** The toast stack — bottom-centred, above everything. Mount exactly once.
 *  The live region stays mounted even while empty (see the a11y note above). */
export function ToastHost() {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return (
    <div
      data-toast-host
      className="pointer-events-none fixed inset-x-0 bottom-6 z-toast flex flex-col items-center gap-2 print:hidden"
      aria-live="polite"
      onMouseEnter={__OB_SAFE_EXPORT_VIEWER__ ? pauseAll : () => {
        hovered = true;
        pauseAll();
      }}
      onMouseLeave={__OB_SAFE_EXPORT_VIEWER__ ? resumeAll : () => {
        hovered = false;
        if (focusedToast === null) resumeAll();
      }}
      onFocus={__OB_SAFE_EXPORT_VIEWER__ ? pauseAll : (event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          returnTo = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
        }
        focusedToast = Number(event.target.closest<HTMLElement>('[data-toast-id]')?.dataset.toastId);
        pauseAll();
      }}
      onBlur={__OB_SAFE_EXPORT_VIEWER__ ? resumeAll : (event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        focusedToast = null;
        returnTo = null;
        if (!hovered) resumeAll();
      }}
    >
      {/* Exports keep the old toast until the export mirror work rules on it. */}
      {items.map((item) => __OB_SAFE_EXPORT_VIEWER__ ? (
        <div
          key={item.id}
          className="pointer-events-auto flex items-center gap-2 rounded-md border border-border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-overlay"
        >
          <span className="min-w-0">{item.message}</span>
          {item.actionLabel && (
            <button
              type="button"
              className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 font-medium text-primary transition-colors hover:bg-hover"
              onClick={() => {
                item.onAction?.();
                dismissToast(item.id);
              }}
            >
              {item.actionLabel}
            </button>
          )}
          <IconButton size="sm" aria-label={t('common.close')} onClick={() => dismissToast(item.id)}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
      ) : <Toast key={item.id} item={item} />)}
    </div>
  );
}
