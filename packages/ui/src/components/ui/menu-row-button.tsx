import type {ComponentPropsWithoutRef, KeyboardEvent, PointerEvent} from 'react';
import {cn} from '@/lib/utils';
import {ROW_BUTTON_ON_TOUCH} from './menu-app-classes';

const stop = (event: Event): void => event.stopPropagation();

/** A press that begins on the button and ends beside it is one somebody thought better of. */
const press = (event: PointerEvent<HTMLButtonElement>): void => {
  event.stopPropagation();
  const button = event.currentTarget;
  const ended = (up: Event): void => {
    window.removeEventListener('pointerup', ended, true);
    window.removeEventListener('pointercancel', ended, true);
    if (button.contains(up.target as Node)) return;
    up.stopPropagation();
    window.addEventListener('click', stop, true); // on what holds both places, right after this
    setTimeout(() => window.removeEventListener('click', stop, true));
  };
  window.addEventListener('pointerup', ended, true);
  window.addEventListener('pointercancel', ended, true);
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
        // The second click of a double click would be on the row that has moved up.
        if (event.detail < 2) onClick?.(event);
      }}
    />
  );
}
