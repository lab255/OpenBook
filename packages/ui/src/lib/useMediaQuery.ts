import {useCallback, useSyncExternalStore} from 'react';

/** Whether a media query matches. False on the server and where matchMedia is missing. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const media = window.matchMedia?.(query);
    media?.addEventListener('change', notify);
    return () => media?.removeEventListener('change', notify);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query)?.matches ?? false, () => false);
}

/** Too narrow for two things side by side: the sidebar floats over the page, and a side
 *  pane covers it. Same as `max-md:`. */
export const NARROW = '(max-width: 767px)';
