import {PGlite} from '@electric-sql/pglite';
import {PgliteDb} from './dbCore';
import {PageStore} from './store';
import {LocalDataClient} from './localClient';
import {openSharedLibrary, type OpenLibrary, type SharedLibrary, type SharedLibraryOptions} from './sharedLibrary';

/**
 * `@book.dev/server/browser` — the embedded data layer that runs *inside* the
 * app/web webview. It carries no Node imports (no `node:fs`, no `postgres`), so
 * a browser bundler can ship it: an embedded PGlite store + an in-process
 * {@link LocalDataClient} speaking the same {@link DataClient} contract the
 * HTTP client does. The desktop runs this by default (no local port); the web
 * app runs it at `app.book.pub`. A real local port is opened only when a desktop
 * user chooses to publish/forward their instance.
 */

export interface BrowserStoreOptions {
  /**
   * PGlite `dataDir`. Defaults to `idb://openbook` — durable IndexedDB storage
   * that survives reloads and relaunches. Pass `memory://` for an ephemeral
   * store (tests, throwaway sessions).
   */
  dataDir?: string;
}

const DEFAULT_DATA_DIR = 'idb://openbook';

/**
 * Open the embedded browser store and run migrations. Resolves a ready
 * {@link PageStore} backed by PGlite-on-IndexedDB (or whatever `dataDir` names).
 */
export async function createBrowserStore(opts: BrowserStoreOptions = {}): Promise<PageStore> {
  const db = await PgliteDb.create(opts.dataDir ?? DEFAULT_DATA_DIR);
  const store = new PageStore(db);
  await store.migrate();
  return store;
}

/**
 * One-call factory for the in-webview data client: open the embedded store,
 * migrate it, and wrap it in a {@link LocalDataClient}. This is the desktop/web
 * default — no server, no port.
 */
export async function createLocalDataClient(opts: BrowserStoreOptions = {}): Promise<LocalDataClient> {
  const store = await createBrowserStore(opts);
  return new LocalDataClient(store);
}

async function openIndexedDbLibrary(dataDir: string): Promise<OpenLibrary> {
  const pg = await PGlite.create({dataDir});
  const store = new PageStore(PgliteDb.fromInstance(pg));
  await store.migrate();
  return {
    client: new LocalDataClient(store),
    async close() {
      await store.close();
      // PGlite 0.4 looks its IndexedDB connection up under the wrong key and
      // leaves it open, which would look like an old tab to the next owner.
      (pg.Module.FS as unknown as {filesystems: {IDBFS: {quit(): void}}}).filesystems.IDBFS.quit();
    },
  };
}

/**
 * Releases before the shared library open the database without taking a lock, so
 * a tab left open across that update would still overwrite this one's work. Its
 * IndexedDB connection gives it away: asking for a newer version is blocked while
 * any connection is open. The upgrade itself is always aborted, so the database
 * keeps its version and its data.
 */
function waitForOldTabs(dataDir: string, onBlocked: () => void): Promise<void> {
  return new Promise((resolve) => {
    let notice: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => { clearTimeout(notice); resolve(); };
    const probe = indexedDB.open(`/pglite/${dataDir.replace('idb://', '')}`, 1_000_000);
    // A page being reloaded can hold its connection for a moment longer.
    probe.onblocked = () => { notice = setTimeout(onBlocked, 1_000); };
    probe.onupgradeneeded = () => probe.transaction!.abort();
    probe.onerror = (event) => { event.preventDefault(); done(); };
    probe.onsuccess = () => { probe.result.close(); done(); };
  });
}

/**
 * Open this browser's library for one tab. Only one tab at a time has the
 * database open; the rest work through it (see `./sharedLibrary`).
 */
export function openBrowserLibrary(
  onProblem: SharedLibraryOptions['onProblem'],
  dataDir = DEFAULT_DATA_DIR,
): SharedLibrary {
  const library = openSharedLibrary({
    name: `openbook:${dataDir}`,
    open: () => openIndexedDbLibrary(dataDir),
    waitForOldTabs: (onBlocked) => waitForOldTabs(dataDir, onBlocked),
    onProblem,
  });
  // A page kept for the Back button is frozen with whatever it holds. Let go of
  // the library on the way out, and start afresh when the page returns.
  addEventListener('pagehide', (event) => { if (event.persisted) void library.close(); });
  addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
  return library;
}

export type {LibraryProblem, SharedLibrary} from './sharedLibrary';
export {LocalDataClient} from './localClient';
export {PageStore} from './store';
export {PageHub} from './hub';
export {PgliteDb, PgliteQueryableDb, Mutex, type Db, type TransactionOptions} from './dbCore';
