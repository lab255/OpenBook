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
/** Whether the library has said so, rather than this browser remembering it. */
let heard = false;
const listeners = new Set<() => void>();
const nameHere = (): string | null => (here === undefined ? (here = readKept()) : here);

/** `keep` is for the computer that has the library, where the name is there at the next start
 *  before the library answers. Elsewhere the next person at this browser may not know it.
 *  Undefined: the library doesn't say. */
export function setHereName(said: string | null | undefined, keep: boolean): void {
  const name = said ?? null;
  try {
    if (name && keep) localStorage.setItem(HERE_KEY, name);
    else localStorage.removeItem(HERE_KEY);
  } catch { /* then it is asked again */ }
  if (name === nameHere() && heard === (said !== undefined)) return;
  here = name;
  heard = said !== undefined;
  listeners.forEach((listener) => listener());
}

/** Somebody else uses the app now, or nobody. The library is asked again, and until it answers only
 *  the computer that has it knows its name. */
export function forgetHereName(): void {
  if (readKept() === null) setHereName(undefined, false);
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useHereName = (): string | null => useSyncExternalStore(subscribe, nameHere, () => null);
export const useHeardHereName = (): boolean => useSyncExternalStore(subscribe, () => heard, () => false);

/** The name a library gave for itself, as it may be shown: any server can answer anything. */
export const shownName = (name: unknown): string | null =>
  (typeof name === 'string' && plainLibraryName(name, LIBRARY_NAME_MAX)) || null;

/** What a library is called here: the name somebody gave its entry, else its own one, else as
 *  the entry was named by itself. */
export function useLibraryLabel(): (library: Library) => string {
  const own = useHereName();
  return useCallback(({serverUrl, name, ownName}) => {
    if (serverUrl === null) return own ?? name;
    return (name === libraryHostLabel(serverUrl) && shownName(ownName)) || name;
  }, [own]);
}
