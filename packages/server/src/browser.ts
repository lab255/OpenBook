import {PgliteDb} from './dbCore';
import {PageStore} from './store';
import {LocalDataClient} from './localClient';
import {holdWithoutWebLocks, openOwnedPglite} from './browserStorage';
import {canShareLibrary, openSharedLibrary, type LibraryProblem, type OpenLibrary, type SharedLibrary, type SharedLibraryOptions} from './sharedLibrary';

/**
 * `@book.dev/server/browser` — the embedded data layer that runs *inside* the
 * app/web webview. It carries no Node imports (no `node:fs`, no `postgres`), so
 * a browser bundler can ship it: an embedded PGlite store + an in-process
 * {@link LocalDataClient} speaking the same {@link DataClient} contract the
 * HTTP client does. The desktop runs this by default (no local port); the web
 * app runs it at `app.book.pub`. A real local port is opened only when a desktop
 * user chooses to publish/forward their instance.
 */

export interface StoreOptions {
  /**
   * PGlite `dataDir`: `memory://`, or a path under Node. A browser's own library
   * (`idb://…`) goes through {@link openBrowserLibrary}, which keeps other tabs out.
   */
  dataDir: string;
}

const DEFAULT_DATA_DIR = 'idb://openbook';

/** Open an embedded store and run migrations. Used by tests and throwaway sessions. */
export async function createBrowserStore({dataDir}: StoreOptions): Promise<PageStore> {
  const db = await PgliteDb.create(dataDir);
  const store = new PageStore(db);
  await store.migrate();
  return store;
}

/** {@link createBrowserStore}, wrapped in a {@link LocalDataClient}. */
export async function createLocalDataClient(opts: StoreOptions): Promise<LocalDataClient> {
  return new LocalDataClient(await createBrowserStore(opts));
}

/** Open and migrate the browser's library. The caller makes sure it is alone. */
async function openLibrary(dataDir: string, onProblem: (problem: LibraryProblem | null) => void): Promise<OpenLibrary> {
  const {pg, release} = await openOwnedPglite(dataDir, (waiting) => onProblem(waiting ? 'old-tab' : null));
  try {
    const store = new PageStore(PgliteDb.fromInstance(pg));
    await store.migrate();
    // Every answered change is saved, so there is nothing to shut down first.
    // Closing at once matters in a page that is about to be frozen.
    return {client: new LocalDataClient(store), close: async () => release()};
  } catch (error) {
    release(); // or the next tab would wait for this one to close
    throw error;
  }
}

/** Without Web Locks tabs can't share: one opens the library, the others wait. */
function openLibraryAlone(dataDir: string, onProblem: (problem: LibraryProblem | null) => void): SharedLibrary {
  let lock: IDBDatabase | null = null;
  let library: OpenLibrary | null = null;
  const open = async (): Promise<OpenLibrary> => {
    try {
      lock = await holdWithoutWebLocks(`openbook-lock:${dataDir}`, (waiting) => onProblem(waiting ? 'open-elsewhere' : null));
      return library = await openLibrary(dataDir, onProblem);
    } catch (error) {
      lock?.close();
      onProblem('failed');
      throw error;
    }
  };
  return {
    client: open().then(({client}) => client),
    async close() {
      await library?.close();
      lock?.close();
    },
  };
}

/** Browsers hide `randomUUID` on plain http, like Web Locks, and saving needs it. */
function randomUUIDFromBytes(): ReturnType<Crypto['randomUUID']> {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Open this browser's library for one tab. Only one tab at a time has the
 * database open; the rest work through it (see `./sharedLibrary`).
 */
export function openBrowserLibrary(
  {onProblem = () => {}, messages}: Pick<SharedLibraryOptions, 'onProblem' | 'messages'>,
  dataDir = DEFAULT_DATA_DIR,
): SharedLibrary {
  if (typeof crypto.randomUUID !== 'function') crypto.randomUUID = randomUUIDFromBytes;
  const library = canShareLibrary()
    ? openSharedLibrary({name: `openbook:${dataDir}`, open: (report) => openLibrary(dataDir, report), onProblem, messages})
    : openLibraryAlone(dataDir, onProblem);
  // A page kept for the Back button is frozen with whatever it holds. Let go of
  // the library on the way out, and start afresh when the page returns.
  addEventListener('pagehide', (event) => { if (event.persisted) void library.close(); });
  addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
  return library;
}

export type {LibraryMessages, LibraryProblem, SharedLibrary} from './sharedLibrary';
export {LocalDataClient} from './localClient';
export {PageStore} from './store';
export {PageHub} from './hub';
export {PgliteDb, PgliteQueryableDb, Mutex, type Db, type TransactionOptions} from './dbCore';
