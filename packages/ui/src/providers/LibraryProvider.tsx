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
import {getServerToken, getServerUrlOverride, onServerOverrideChange, setServerToken, setServerUrlOverride} from '@book.dev/sdk';
import {forgetServer} from '@/lib/forgetServer';
import {isSameLibrary, withHttps} from '@/lib/ownSite';
import {answerAbout} from '@/lib/signInServers';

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
  /** Listed only because it is open: nobody added it, so it isn't stored. */
  onlyOpen?: true;
  /** From an earlier version, and not known to the account. It gets it once somebody edits it. */
  onlyHere?: true;
  /** What the library calls itself. It shows until somebody gives the entry another name. */
  ownName?: string;
  /** Noted in the entry without an address: the person's own web addresses that came on the
   *  list by themselves. One that isn't there any more was removed. */
  ownAddresses?: string[];
}

/** A library that was taken off the list, with all that is needed to put it back. It is only
 *  ever kept in memory, as it has the access key. */
export interface RemovedLibrary {
  library: Library;
  /** The ids of the list it was on, in their order. */
  order: string[];
  person: string | null;
  token: string | null;
  sayAgain: () => void;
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
  /** Remove a library (the active one and the last one can't be removed). Returns what
   *  {@link restoreLibrary} needs, if it was removed. */
  removeLibrary: (id: string) => RemovedLibrary | undefined;
  /** Puts it back as it was, for the person who removed it. */
  restoreLibrary: (removed: RemovedLibrary) => void;
  /** Notes what a library at this address calls itself, or that it has no name. */
  noteOwnName: (serverUrl: string, name: string | null) => void;
  /** Edit a library's name/icon/url in place. */
  updateLibrary: (id: string, patch: Partial<Omit<Library, 'id'>>) => void;
  /** Show another list (another account's, or the one its server has now). Always keeps a
   *  local library + the active server present, and never switches servers. Returns
   *  the list it shows. Where accounts keep the lists, storing it is their part. */
  replaceLibraries: (list: Library[]) => Library[];
  /** Filled in by the account provider: where the list of this window is stored. */
  keeper?: {current: ListKeeper | null};
}

/** The stored list of this window's account, or the device's own while nobody is signed in. */
export interface ListKeeper {
  /** Null while there is none yet. */
  read: () => Library[] | null;
  /** Throws if the list can't be kept. Then nothing has changed. */
  write: (list: Library[]) => void;
  /** The addresses on all lists that are stored on this device. */
  addresses: () => Array<string | null>;
  /** Whose list it is. Null while nobody is signed in. */
  person: () => string | null;
  /** The same person, as `issuer#subject`, by which their answers about servers are kept. */
  answersAs: () => string | null;
}

// Persisted storage key for the library/server list. With accounts, each has a list of its
// own (see accountLibraries.ts), and this is a copy of the one in use, for earlier versions.
export const LIBRARIES_KEY = 'openbook.libraries';
// Pre-rename storage key. Read once on init for a one-time migration into
// {@link LIBRARIES_KEY}, then removed. Used only by that migration.
export const LEGACY_LIBRARIES_KEY = 'openbook.workspaces';

export const LOCAL_LIBRARY: Library = {
  id: 'local',
  icon: '🏡',
  name: 'My Library',
  serverUrl: null,
};

/** The list before several were removed in a row: each of them goes back to its place in that. */
let orderBefore: string[] = [];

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

/** `list` with the library that is open, so that the switcher always shows it. What is
 *  known about it is taken `from` an earlier list. */
const withOpen = (list: Library[], from: Library[]): Library[] => {
  const open = getServerUrlOverride();
  if (!open || list.some((l) => sameTarget(l.serverUrl, open))) return list;
  const known = from.find((l) => sameTarget(l.serverUrl, open));
  return [...list, {icon: known?.icon ?? '🌐', name: known?.name ?? libraryHostLabel(open), id: known?.onlyOpen ? known.id : makeId(), serverUrl: open, onlyOpen: true}];
};

/** The stored list, with this device's library and the open one. */
const readLibraries = (): Library[] => withOpen(readList(), []);

/** The stored list. An earlier version may have kept it under another key. */
export const readList = (): Library[] => {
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
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    const libraries = Array.isArray(parsed) ? parsed.filter(isLibrary) : [];
    if (libraries.length > 0) list = libraries;
  } catch {
    // Corrupt storage (incl. a malformed migrated value); fall back to the
    // default local library.
  }
  // Always keep a local library present so there's a way back to the default.
  return list.some((l) => l.serverUrl === null) ? list : [LOCAL_LIBRARY, ...list];
};

/** The addresses of the libraries that are stored on this device, and of the open one. */
export const storedAddresses = (): Array<string | null> => readLibraries().map((l) => l.serverUrl);

export const writeLibraries = (list: Library[]): void => {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(LIBRARIES_KEY, JSON.stringify(list));
};

/** Library `id` was removed or has another address now: its old server may be forgotten,
 *  unless it is one of those that are `left`. */
const forgetServerOf = (before: Library[], id: string, left: Array<string | null>): void =>
  forgetServer(before.find((l) => l.id === id)?.serverUrl ?? null, left);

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
export const isLibrary = (l: unknown): l is Library =>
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
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as Pick<LibraryContext, 'restoreLibrary' | 'noteOwnName'> : {restoreLibrary: () => undefined, noteOwnName: () => undefined}),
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
  /** The list as it is stored now, as another window may have changed it, with the open library. */
  const latest = useCallback((): Library[] => {
    if (!keeper.current) return withOpen(readList(), listRef.current);
    const list = keeper.current.read() ?? [];
    return withOpen(list.some((l) => l.serverUrl === null) ? list : [LOCAL_LIBRARY, ...list], listRef.current);
  }, []);
  /** The same list again is no change: whoever sends changes would take it for one. */
  const show = useCallback((list: Library[]): void => {
    if (JSON.stringify(list) === JSON.stringify(listRef.current)) return;
    listRef.current = list;
    setLibraries(list);
  }, []);
  /** Makes a change and stores it at once: opening another library right after it can end
   *  this provider. `gone` is the library that is removed by it, or gets another address. */
  const change = useCallback((edit: (list: Library[]) => Library[], gone?: string): void => {
    const before = latest();
    const edited = edit(before);
    // Its entry can be gone in another window. A new address alone doesn't open that one yet.
    const next = edited.some((l) => l.id === currentIdRef.current) ? edited : withOpen(edited, listRef.current);
    const store = keeper.current?.write ?? writeLibraries;
    store(next.filter((l) => !l.onlyOpen));
    show(next);
    if (gone !== undefined) forgetServerOf(before, gone, [...next.map((l) => l.serverUrl), ...(keeper.current?.addresses() ?? [])]);
    setCurrentId((id) => (next.some((l) => l.id === id) ? id : currentIdFor(next)));
  }, [show, latest]);

  useEffect(() => {
    const list = latest();
    setCurrentId(currentIdFor(list));
    show(list);
    if (!keeper.current) writeLibraries(list.filter((l) => !l.onlyOpen));
  }, [show, latest]);

  // In the web app this provider stays while another library opens, also one that nobody
  // selected here: go along with it.
  const [opened, setOpened] = useState(0);
  useEffect(() => onServerOverrideChange(() => setOpened((count) => count + 1)), []);
  useEffect(() => {
    if (opened === 0) return;
    const list = latest();
    show(list);
    const isOpen = (l: Library) => sameTarget(l.serverUrl, getServerUrlOverride());
    setCurrentId((id) => (list.some((l) => l.id === id && isOpen(l)) ? id : currentIdFor(list)));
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
      const typed = withHttps(input.serverUrl?.trim() ?? '') || null;
      const name = input.name.trim();
      const icon = input.icon?.trim();
      const id = makeId();
      let lib: Library = {id, icon: icon || '📓', name: name || libraryHostLabel(typed), serverUrl: typed};
      // A library is on the list once, also under another name of its web address.
      const find = (list: Library[]) => (typed === null ? undefined : list.find((l) => l.serverUrl === typed) ?? list.find((l) => isSameLibrary(l, lib)));
      const old = find(latest());
      // The open one stays at its address, and what is stored for that stays in use.
      const serverUrl = old && old.serverUrl === getServerUrlOverride() ? old.serverUrl : typed;
      change((list) => {
        const known = find(list);
        if (!known) return [...list, lib];
        lib = {...known, onlyOpen: undefined, onlyHere: undefined, icon: icon || known.icon, name: name || known.name, serverUrl};
        return list.map((l) => (l === known ? lib : l));
      }, old && old.serverUrl !== serverUrl ? old.id : undefined);
      return lib;
    },
    [change, latest],
  );

  const removeLibrary = useCallback(
    (id: string): RemovedLibrary | undefined => {
      if (id === currentId) return undefined;
      let removed: RemovedLibrary | undefined;
      change((list) => {
        const index = list.findIndex((l) => l.id === id);
        if (index < 0 || list.length <= 1) return list;
        const {serverUrl} = list[index];
        const ids = list.map((l) => l.id);
        if (JSON.stringify(orderBefore.filter((one) => ids.includes(one))) !== JSON.stringify(ids)) orderBefore = ids;
        removed = {library: list[index], order: orderBefore, person: keeper.current?.person() ?? null, token: getServerToken(serverUrl), sayAgain: answerAbout(keeper.current?.answersAs() ?? null, serverUrl)};
        return list.filter((l) => l.id !== id);
      }, id);
      return removed;
    },
    [change, currentId],
  );

  const restoreLibrary = useCallback(({library: entry, order, person, token, sayAgain}: RemovedLibrary): void => {
    if (person !== (keeper.current?.person() ?? null)) return;
    change((list) => {
      const kept = list.filter((l) => !l.onlyOpen || l.serverUrl !== entry.serverUrl);
      if (kept.some((l) => l.id === entry.id || isSameLibrary(l, entry))) return list;
      const ahead = order.slice(0, order.indexOf(entry.id));
      const at = kept.reduce((after, l, i) => (ahead.includes(l.id) ? i + 1 : after), 0);
      return [...kept.slice(0, at), entry, ...kept.slice(at)];
    });
    // The rest belongs to exactly this address. A key that was typed since is newer.
    if (!latest().some((l) => l.serverUrl === entry.serverUrl && !l.onlyOpen)) return;
    if (token && !getServerToken(entry.serverUrl)) setServerToken(entry.serverUrl, token);
    sayAgain();
  }, [change, latest]);

  const noteOwnName = useCallback((serverUrl: string, name: string | null): void => {
    const ownName = name ?? undefined;
    if (!latest().some((l) => l.serverUrl === serverUrl && l.ownName !== ownName)) return;
    change((list) => list.map((l) => (l.serverUrl === serverUrl ? {...l, ownName} : l)));
  }, [change, latest]);

  const updateLibrary = useCallback((id: string, patch: Partial<Omit<Library, 'id'>>) => {
    // Whoever edits one that is listed only because it is open wants to keep it.
    change((list) => list.map((l) => (l.id === id ? {...l, ...patch, onlyOpen: undefined, onlyHere: undefined} : l)), id);
  }, [change]);

  const replaceLibraries = useCallback((incoming: Library[]): Library[] => {
    let list = (Array.isArray(incoming) ? incoming : []).filter(isLibrary);
    // Always keep a way back to the local server.
    if (!list.some((l) => l.serverUrl === null)) list = [LOCAL_LIBRARY, ...list];
    if (!keeper.current) writeLibraries(list);
    // Keep the server we're actually talking to represented (don't yank it away).
    list = withOpen(list, listRef.current);
    show(list);
    // Re-resolve which one is active by server (ids may differ across devices).
    setCurrentId(currentIdFor(list));
    return list;
  }, [show]);

  const value = useMemo<LibraryContext>(
    () => ({libraries, library, selectLibrary, addLibrary, removeLibrary, restoreLibrary, noteOwnName, updateLibrary, replaceLibraries, keeper}),
    [libraries, library, selectLibrary, addLibrary, removeLibrary, restoreLibrary, noteOwnName, updateLibrary, replaceLibraries],
  );

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
};
