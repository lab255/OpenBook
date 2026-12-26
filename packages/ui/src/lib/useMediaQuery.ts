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

/** A phone held upright: there is no room for two things side by side. Same as `max-sm:`. */
export const PHONE = '(max-width: 639px)';
/** The sidebar floats over the page as a drawer. Same as `max-md:`. */
export const DRAWER = '(max-width: 767px)';
