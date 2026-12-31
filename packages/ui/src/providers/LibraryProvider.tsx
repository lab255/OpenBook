import React, {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {getServerUrlOverride, onServerOverrideChange, setServerUrlOverride} from '@book.dev/sdk';
import {forgetServer} from '@/lib/forgetServer';

/**
 * A library is a named connection to a server. Switching libraries re-points
 * the app at that server (via the shared server-URL override) and reloads, so
 * the page list and documents come from the selected source. `serverUrl: null`
 * means "this device's default server" (no override) — the always-present local
 * library.
 */
export interface Library {
  id: string;
  icon: string;
  name: string;
  serverUrl: string | null;
  /** Listed only because it is open. Nobody added it here, or another device removed it,
   *  so the account doesn't get it. */
  onlyHere?: true;
}

export interface LibraryContext {
  /** All configured libraries, in display order. */
  libraries: Library[];
  /** The library currently connected (matches the active server override). */
  library: Library;
  /** Switch to a library. Reloads the app if it points at a different server. */
  selectLibrary: (id: string) => void;
  /** Add a library and return it. */
  addLibrary: (input: {name: string; serverUrl: string | null; icon?: string}) => Library;
  /** Remove a library (the active one and the last one can't be removed). */
  removeLibrary: (id: string) => void;
  /** Edit a library's name/icon/url in place. */
  updateLibrary: (id: string, patch: Partial<Omit<Library, 'id'>>) => void;
  /** Replace the whole list (account sync adopting a synced list). Always keeps a
   *  local library + the active server present, and never switches servers. Returns
   *  the normalized list it stored (it may filter/prepend/synthesize entries), so the
   *  caller can record the exact result as a sync baseline (ER-9). */
  replaceLibraries: (list: Library[]) => Library[];
  /** Store this window's list, whose account becomes the one in use on this device. */
  storeLibraries?: () => Library[];
  /** Filled in by the account provider. Without one, the stored list is this window's. */
  keeper?: {current: ListKeeper | null};
}

/**
 * The stored list belongs to the account in use on this device, or to the device while
 * nobody is signed in. A window stores its list only while its own account is that one.
 * In any other window a change stays on that window's list and goes to that window's account.
 */
export interface ListKeeper {
  /** Whether the stored list is that of this window's account. */
  owns: () => boolean;
  /** A change made here while it isn't. */
  changed: (before: Library[], after: Library[]) => void;
}

// Persisted storage key for the library/server list.
export const LIBRARIES_KEY = 'openbook.libraries';
// Pre-rename storage key. Read once on init for a one-time migration into
// {@link LIBRARIES_KEY}, then removed. Used only by that migration.
export const LEGACY_LIBRARIES_KEY = 'openbook.workspaces';

const LOCAL_LIBRARY: Library = {
  id: 'local',
  icon: '🏡',
  name: 'My Library',
  serverUrl: null,
};

const sameTarget = (a: string | null, b: string | null): boolean => (a ?? null) === (b ?? null);

const makeId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `ws-${Math.random().toString(36).slice(2)}`;

/** A short, human label for a server URL (its host), falling back to the raw value. */
export const libraryHostLabel = (serverUrl: string | null): string => {
  if (!serverUrl) return 'This device';
  try {
    return new URL(serverUrl).host || serverUrl;
  } catch {
    return serverUrl;
  }
};

/** The list as it is stored now, or null when there is none that can be read. */
export const storedLibraries = (): Library[] | null => {
  try {
    const list = JSON.parse(localStorage.getItem(LIBRARIES_KEY) ?? 'null') as unknown;
    return Array.isArray(list) && list.length > 0 ? list.filter(isLibrary) : null;
  } catch {
    return null;
  }
};

/** `list` with the library that is open, so that the switcher always shows it. What is
 *  known about it is taken `from` an earlier list. */
const withOpen = (list: Library[], from: Library[]): Library[] => {
  const open = getServerUrlOverride();
  if (!open || list.some((l) => sameTarget(l.serverUrl, open))) return list;
  const known = from.find((l) => sameTarget(l.serverUrl, open));
  return [...list, {icon: known?.icon ?? '🌐', name: known?.name ?? libraryHostLabel(open), id: makeId(), serverUrl: open, onlyHere: true}];
};

const readLibraries = (): Library[] => {
  if (typeof localStorage === 'undefined') return [LOCAL_LIBRARY];
  let list: Library[] = [LOCAL_LIBRARY];
  try {
    let raw = localStorage.getItem(LIBRARIES_KEY);
    if (raw === null) {
      // One-time migration: the current key is absent, so adopt any list saved
      // under the pre-rename key, re-persist it under the new key, and drop the
      // old one so this runs exactly once. A present current key always wins —
      // the legacy key is ignored (no clobber).
      const legacy = localStorage.getItem(LEGACY_LIBRARIES_KEY);
      if (legacy !== null) {
        raw = legacy;
        localStorage.setItem(LIBRARIES_KEY, legacy);
        localStorage.removeItem(LEGACY_LIBRARIES_KEY);
      }
    }
    const parsed = raw ? (JSON.parse(raw) as Library[]) : null;
    if (Array.isArray(parsed) && parsed.length > 0) list = parsed;
  } catch {
    // Corrupt storage (incl. a malformed migrated value); fall back to the
    // default local library.
  }
  // Always keep a local library present so there's a way back to the default.
  if (!list.some((l) => l.serverUrl === null)) list = [LOCAL_LIBRARY, ...list];
  // Represent a connection made elsewhere as a library, so the switcher always
  // reflects the server we're actually talking to.
  return withOpen(list, []);
};

/** The addresses of the libraries that are stored on this device, and of the open one. */
export const storedAddresses = (): Array<string | null> => readLibraries().map((l) => l.serverUrl);

const writeLibraries = (list: Library[]): void => {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(LIBRARIES_KEY, JSON.stringify(list));
};

/** Library `id` was removed or has another address now: its old server may be forgotten. */
const forgetServerOf = (before: Library[], id: string, after: Library[]): void =>
  forgetServer(before.find((l) => l.id === id)?.serverUrl ?? null, after.map((l) => l.serverUrl));

const currentIdFor = (list: Library[]): string => {
  const override = getServerUrlOverride();
  return (list.find((l) => sameTarget(l.serverUrl, override)) ?? list[0]).id;
};

/** `null` (this device) or a well-formed http(s) URL — never a `javascript:`,
 *  `file:`, or otherwise unexpected scheme that a synced/poisoned blob could use
 *  to re-point the data client somewhere hostile when the library is selected. */
export const isSafeServerUrl = (u: unknown): boolean => {
  if (u === null) return true;
  if (typeof u !== 'string') return false;
  try {
    const {protocol} = new URL(u);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

/** A library entry is well-formed enough to trust from a synced blob — and its
 *  `serverUrl` is a safe scheme (the blob is untrusted input; see the account
 *  service README). */
const isLibrary = (l: unknown): l is Library =>
  !!l &&
  typeof l === 'object' &&
  typeof (l as Library).id === 'string' &&
  typeof (l as Library).name === 'string' &&
  isSafeServerUrl((l as Library).serverUrl);

export const LibraryContext = createContext<LibraryContext>({
  libraries: [LOCAL_LIBRARY],
  library: LOCAL_LIBRARY,
  selectLibrary: () => undefined,
  addLibrary: () => LOCAL_LIBRARY,
  removeLibrary: () => undefined,
  updateLibrary: () => undefined,
  replaceLibraries: () => [],
});

export const useLibrary = () => useContext(LibraryContext);

export const LibraryProvider: React.FC<PropsWithChildren<unknown>> = ({children}) => {
  // Start from the deterministic default so server and first client paint agree;
  // hydrate the real list (and which one is active) from storage after mount.
  const [libraries, setLibraries] = useState<Library[]>([LOCAL_LIBRARY]);
  const [currentId, setCurrentId] = useState<string>(LOCAL_LIBRARY.id);

  const listRef = useRef(libraries);
  const currentIdRef = useRef(currentId);
  currentIdRef.current = currentId;
  const keeper = useRef<ListKeeper | null>(null);
  const owns = (): boolean => keeper.current?.owns() ?? true;
  /** This window's list: the stored one, which other windows change too, if it is that. */
  const latest = useCallback((): Library[] => (owns() ? storedLibraries() : null) ?? listRef.current, []);
  const storeLibraries = useCallback((): Library[] => {
    writeLibraries(listRef.current);
    return listRef.current;
  }, []);
  const show = useCallback((list: Library[]): void => {
    listRef.current = list;
    if (owns()) writeLibraries(list);
    setLibraries(list);
  }, []);
  /** Makes a change and stores or notes it at once: opening another library right after it
   *  can end this provider. `gone` is the library that is removed by it, or gets another address. */
  const change = useCallback((edit: (list: Library[]) => Library[], gone?: string): void => {
    const before = latest();
    const edited = edit(before);
    // Its entry can be gone in another window. A new address alone doesn't open that one yet.
    const next = edited.some((l) => l.id === currentIdRef.current) ? edited : withOpen(edited, listRef.current);
    show(next);
    if (!owns()) keeper.current?.changed(before, next);
    if (gone !== undefined) forgetServerOf(before, gone, [...next, ...(storedLibraries() ?? [])]);
    setCurrentId((id) => (next.some((l) => l.id === id) ? id : currentIdFor(next)));
  }, [show, latest]);

  useEffect(() => {
    const list = readLibraries();
    setCurrentId(currentIdFor(list));
    show(list);
  }, [show]);

  // In the web app this provider stays while another library opens, also one that nobody
  // selected here: go along with it.
  const [opened, setOpened] = useState(0);
  useEffect(() => onServerOverrideChange(() => setOpened((count) => count + 1)), []);
  useEffect(() => {
    if (opened === 0) return;
    const isOpen = (l: Library) => sameTarget(l.serverUrl, getServerUrlOverride());
    const before = latest();
    const list = withOpen(before, listRef.current);
    if (list !== before || !listRef.current.some(isOpen)) show(list);
    setCurrentId((id) => (listRef.current.some((l) => l.id === id && isOpen(l)) ? id : currentIdFor(listRef.current)));
  }, [opened, latest, show]);

  const library = useMemo(
    () => libraries.find((l) => l.id === currentId) ?? libraries[0] ?? LOCAL_LIBRARY,
    [libraries, currentId],
  );

  const selectLibrary = useCallback(
    (id: string) => {
      const lib = libraries.find((l) => l.id === id);
      if (!lib) return;
      // Mark it active immediately. If the target server actually differs,
      // re-point the shared override too — its change fans out to the app shell
      // (onServerOverrideChange), which swaps the data client and remounts the
      // data subtree in place, so every provider re-initializes against the new
      // server WITHOUT a full-page reload (LIB / NAV-9).
      setCurrentId(id);
      if (!sameTarget(lib.serverUrl, getServerUrlOverride())) {
        setServerUrlOverride(lib.serverUrl);
      }
    },
    [libraries],
  );

  const addLibrary = useCallback(
    (input: {name: string; serverUrl: string | null; icon?: string}): Library => {
      const serverUrl = input.serverUrl?.trim() || null;
      const name = input.name.trim();
      const icon = input.icon?.trim();
      const id = makeId();
      let lib: Library = {id, icon: icon || '📓', name: name || libraryHostLabel(serverUrl), serverUrl};
      change((list) => {
        // An address is on the list once.
        const known = serverUrl === null ? undefined : list.find((l) => l.serverUrl === serverUrl);
        if (!known) return [...list, lib];
        lib = {id: known.id, icon: icon || known.icon, name: name || known.name, serverUrl};
        return list.map((l) => (l === known ? lib : l));
      });
      return lib;
    },
    [change],
  );

  const removeLibrary = useCallback(
    (id: string) => {
      if (id === currentId) return;
      change((list) => (list.length <= 1 ? list : list.filter((l) => l.id !== id)), id);
    },
    [change, currentId],
  );

  const updateLibrary = useCallback((id: string, patch: Partial<Omit<Library, 'id'>>) => {
    // Whoever edits one that is listed only because it is open wants to keep it.
    change((list) => list.map((l) => (l.id === id ? {...l, ...patch, onlyHere: undefined} : l)), id);
  }, [change]);

  const replaceLibraries = useCallback((incoming: Library[]): Library[] => {
    let list = (Array.isArray(incoming) ? incoming : []).filter(isLibrary);
    // Always keep a way back to the local server.
    if (!list.some((l) => l.serverUrl === null)) list = [LOCAL_LIBRARY, ...list];
    // Keep the server we're actually talking to represented (don't yank it away).
    list = withOpen(list, latest());
    show(list);
    // Re-resolve which one is active by server (ids may differ across devices).
    setCurrentId(currentIdFor(list));
    // Return the stored list so account sync can baseline against the exact shape
    // (incl. a synthesized override library's random id) the push will serialize.
    return list;
  }, [show, latest]);

  const value = useMemo<LibraryContext>(
    () => ({libraries, library, selectLibrary, addLibrary, removeLibrary, updateLibrary, replaceLibraries, storeLibraries, keeper}),
    [libraries, library, selectLibrary, addLibrary, removeLibrary, updateLibrary, replaceLibraries, storeLibraries],
  );

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
};
