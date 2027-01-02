/**
 * The focus ring shows only while somebody uses the keyboard. A press of the pointer hides it. A key
 * that moves the focus or opens something shows it, whichever key it is. Typing that moves nothing
 * doesn't, and neither does the key that closes a dialog, menu or popover: the focus then only goes
 * back, as it was when the overlay opened. A press inside the overlay still hides the ring, so after
 * that, Escape brings none, also where a key opened it. lib/focusRing.css does the hiding.
 * React Aria follows the same idea for Able's controls, which carry their own mark.
 */
const QUIET = 'data-focus-quiet';
/** These show the ring at once, on the control that has the focus. In a text they move the cursor. */
const MOVES = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'F6']);
const TEXT = 'textarea, select, [contenteditable], input:not([type="checkbox"], [type="radio"], [type="range"])';

/** The last thing used was a key other than Escape. */
let byKey = false;
let goingBack = false;
/** What had the focus when the window lost it. */
let left: Element | null = null;

const ringIsQuiet = (): boolean => document.documentElement.hasAttribute(QUIET);
const quiet = (on: boolean): void => { document.documentElement.toggleAttribute(QUIET, on); };

/** An overlay appears. Says whether it was opened with the pointer, for {@link focusGoesBack}. */
export function overlayOpens(): boolean {
  if (byKey) quiet(false);
  return ringIsQuiet();
}

/** An overlay is closing and gives the focus back. One that was opened with the pointer shows no ring. */
export function focusGoesBack(openedQuiet: boolean): void {
  if (openedQuiet) quiet(true);
  goingBack = true;
  // Radix moves the focus in the same task.
  queueMicrotask(() => { goingBack = false; });
}

/** Moves the focus from code. Safari has no ring then after an earlier click, so this asks for it;
 *  while the pointer is in use the style sheet still hides it. */
export function giveFocus(el: HTMLElement): void {
  el.focus({preventScroll: true, focusVisible: true} as FocusOptions);
}

/** Whether focus alone may open a tooltip: not when it only came back, or came without the keyboard. */
export const focusOpensTip = (): boolean => !goingBack && !ringIsQuiet();

if (!__OB_SAFE_EXPORT_VIEWER__ && typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => {
    byKey = false;
    quiet(true);
  }, true);
  window.addEventListener('keydown', ({key, ctrlKey, metaKey, altKey, target}) => {
    byKey = key !== 'Escape';
    if (MOVES.has(key) && !ctrlKey && !metaKey && !altKey && !(target as Element).closest?.(TEXT)) quiet(false);
  }, true);
  window.addEventListener('focusin', () => { if (byKey && !goingBack) quiet(false); }, true);
  // Tab from the address bar: only its release arrives here, with the focus on another control than
  // before. After Cmd+Tab or Alt+Tab the focus is where it was.
  window.addEventListener('blur', (event) => {
    if (event.target !== event.currentTarget) return; // a control in the page
    byKey = false;
    left = document.activeElement;
  }, true);
  window.addEventListener('keyup', ({key, ctrlKey, metaKey, altKey}) => {
    const now = document.activeElement;
    if (key === 'Tab' && !byKey && !ctrlKey && !metaKey && !altKey && left && now !== left && now !== document.body) quiet(false);
  }, true);
}
