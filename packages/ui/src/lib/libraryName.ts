import {useCallback, useSyncExternalStore} from 'react';
import {LIBRARY_NAME_MAX, plainLibraryName} from '@book.dev/sdk';
import {libraryHostLabel, type Library} from '@/providers/LibraryProvider';

/** What the library calls itself that opens without an address: on a computer the one that it
 *  keeps, on a web address the one that is there. */
const HERE_KEY = 'openbook.libraryName';

const readKept = (): string | null => {
  try {
    return localStorage.getItem(HERE_KEY);
  } catch {
    return null;
  }
};

let here: string | null | undefined;
const listeners = new Set<() => void>();
const nameHere = (): string | null => (here === undefined ? (here = readKept()) : here);

/** `keep` is for the computer that has the library, where the name is there at the next start
 *  before the library answers. Elsewhere the next person at this browser may not know it. */
export function setHereName(name: string | null, keep: boolean): void {
  try {
    if (name && keep) localStorage.setItem(HERE_KEY, name);
    else localStorage.removeItem(HERE_KEY);
  } catch { /* then it is asked again */ }
  if (name === nameHere()) return;
  here = name;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useHereName = (): string | null => useSyncExternalStore(subscribe, nameHere, () => null);

/** The name a library gave for itself, as it may be shown: any server can answer anything. */
export const shownName = (name: unknown): string | null =>
  (typeof name === 'string' && [...plainLibraryName(name)].slice(0, LIBRARY_NAME_MAX).join('')) || null;

/** What a library is called here: the name somebody gave its entry, else its own one, else as
 *  the entry was named by itself. */
export function useLibraryLabel(): (library: Library) => string {
  const own = useHereName();
  return useCallback(({serverUrl, name, ownName}) => {
    if (serverUrl === null) return own ?? name;
    return (name === libraryHostLabel(serverUrl) && shownName(ownName)) || name;
  }, [own]);
}
