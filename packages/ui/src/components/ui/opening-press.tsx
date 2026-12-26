import * as React from 'react';

/** The finger or pen that is down now. A menu asks as it mounts, which is after the press began. */
let down: number | null = null;

if (!__OB_SAFE_EXPORT_VIEWER__ && typeof window !== 'undefined') {
  const lift = (event: PointerEvent) => {
    if (event.pointerId === down) down = null;
  };
  window.addEventListener('pointerdown', (event) => {
    down = event.pointerType === 'mouse' ? null : event.pointerId;
  }, true);
  window.addEventListener('pointerup', lift, true);
  window.addEventListener('pointercancel', lift, true);
}

/** A browser sends a tap's click right after the release; the longest wait is for a double tap. */
const OWN_CLICK_MS = 350;

/**
 * Kept on screen, a menu can lie under the finger whose long press opened it, and lifting
 * that finger would click a row. This drops that one click and nothing else: a screen
 * reader may click with no press at all, so the guard ends with the press that opened the
 * menu, and never starts if none was down. The events' own times decide, not a timer.
 */
export function IgnoreOpeningPress() {
  const ref = React.useRef<HTMLSpanElement>(null);
  React.useLayoutEffect(() => {
    const opening = down;
    const menu = ref.current?.closest('[role=menu]');
    if (opening === null || !menu) return;
    const guard = new AbortController();
    const on = {capture: true, signal: guard.signal};
    let released: number | null = null;
    window.addEventListener('pointerup', (event) => {
      if (event.pointerId === opening) released = event.timeStamp;
    }, on);
    window.addEventListener('pointercancel', (event) => {
      if (event.pointerId === opening) guard.abort();
    }, on);
    window.addEventListener('pointerdown', () => guard.abort(), on);
    window.addEventListener('click', (event) => {
      // Keyboard and scripted clicks have no detail.
      if (released === null || !event.detail) return;
      guard.abort();
      if (event.timeStamp - released > OWN_CLICK_MS || !menu.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
    }, on);
    return () => guard.abort();
  }, []);
  return <span ref={ref} hidden />;
}
