import type {ComponentPropsWithoutRef, KeyboardEvent, PointerEvent} from 'react';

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

/**
 * A button inside a menu row. The row chooses itself when a pointer is released on it and when
 * Enter or Space is pressed, so the button keeps all of these. Other keys still reach the menu.
 */
export function MenuRowButton({onClick, ...props}: ComponentPropsWithoutRef<'button'>) {
  return (
    <button
      type="button"
      {...props}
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
