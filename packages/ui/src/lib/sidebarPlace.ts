import {useEffect, useLayoutEffect, useSyncExternalStore} from 'react';

/**
 * The open page can have a row under Favorites, Suggested and Pages at once. Only one of them
 * is marked: the one the person pressed, or else the first of these that shows the page.
 */
const PLACES = ['pages', 'favorites', 'suggested'] as const;
export type SidebarPlace = (typeof PLACES)[number];

/** The page whose row each place has on screen as the open one. */
const shown = new Map<SidebarPlace, string>();
let pressed: {place: SidebarPlace; pageId: string} | null = null;
let marked: SidebarPlace | undefined;
const listeners = new Set<() => void>();

const update = (): void => {
  const next = pressed && shown.get(pressed.place) === pressed.pageId ? pressed.place : PLACES.find((place) => shown.has(place));
  if (next === marked) return;
  marked = next;
  listeners.forEach((cb) => cb());
};
const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** Call when a person presses a page's row, before opening the page. */
export function pressSidebarRow(place: SidebarPlace, pageId: string): void {
  pressed = {place, pageId};
  update();
}

/** Forgets the press once another page is open: coming back to it can be by another way. */
export function useForgetSidebarPress(currentPageId: string | null): void {
  useEffect(() => {
    if (pressed && pressed.pageId !== currentPageId) pressed = null;
  }, [currentPageId]);
}

/** Whether to mark this row. A row that isn't on screen, in a closed section or folder, leaves
 *  the mark to another place. */
export function useSidebarMark(place: SidebarPlace, pageId: string, open: boolean): boolean {
  useLayoutEffect(() => {
    if (!open) return;
    shown.set(place, pageId);
    update();
    return () => {
      if (shown.get(place) !== pageId) return;
      shown.delete(place);
      update();
    };
  }, [place, pageId, open]);
  // Before any row is on screen Pages has the mark, so the first drawing shows it already.
  return useSyncExternalStore(subscribe, () => open && (marked ?? 'pages') === place, () => false);
}
