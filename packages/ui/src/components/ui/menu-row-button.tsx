import type {ComponentPropsWithoutRef, KeyboardEvent, PointerEvent} from 'react';
import {cn} from '@/lib/utils';
import {ROW_BUTTON_ON_TOUCH} from './menu-app-classes';

const stop = (event: Event): void => event.stopPropagation();

/** A press that begins on the button and ends beside it is one somebody thought better of. */
const press = (event: PointerEvent<HTMLButtonElement>): void => {
  if (event.button !== 0) return;
  event.stopPropagation();
  const button = event.currentTarget;
  const listening = new AbortController();
  const options = {capture: true, signal: listening.signal};
  const ended = (up: Event): void => {
    listening.abort();
    if (button.contains(up.target as Node)) return;
    window.addEventListener('click', stop, true); // the row's own, and the one on what holds both places
    setTimeout(() => window.removeEventListener('click', stop, true));
  };
  window.addEventListener('pointerup', ended, options);
  window.addEventListener('pointercancel', ended, options);
  // The release never came.
  window.addEventListener('pointerdown', () => listening.abort(), options);
};

/** Not every browser counts the taps of a double tap. Nobody aims at something else this fast. */
const FOLLOW_UP_MS = 400;
let usedAt = 0;
/** Using the button moves the rows. The rest of a double click would be on whatever is under
 *  the pointer then, so it does nothing. The next click, or a key, ends that. */
const skipFollowUp = (event: MouseEvent): void => {
  if (event.detail > 1 || (event.detail === 1 && event.timeStamp - usedAt < FOLLOW_UP_MS)) {
    event.preventDefault();
    event.stopPropagation();
  } else window.removeEventListener('click', skipFollowUp, true);
};

// It shows with its row, and can only be pressed while it shows.
const SHOWS_WITH_ROW = 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100';

/**
 * A button inside a menu row, which has the class `group`. The row chooses itself when a pointer is released on it and when
 * Enter or Space is pressed, so the button keeps all of these. Other keys still reach the menu.
 */
export function MenuRowButton({onClick, className, ...props}: ComponentPropsWithoutRef<'button'>) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        'flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-[color,background-color,border-color,opacity] hover:bg-hover hover:text-destructive focus-visible:border-ring',
        SHOWS_WITH_ROW,
        ROW_BUTTON_ON_TOUCH,
        className,
      )}
      onPointerDown={press}
      onPointerUp={(event) => event.stopPropagation()}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (event.detail > 0) { // a pointer, not a key
          usedAt = event.timeStamp;
          window.addEventListener('click', skipFollowUp, true);
        }
        onClick?.(event);
      }}
    />
  );
}
