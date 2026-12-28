import {IdbFs, PGlite, type PGliteOptions} from '@electric-sql/pglite';

/**
 * How the in-browser database uses IndexedDB, beyond what PGlite 0.4 does itself:
 * keeping releases without the library lock out, saving every commit before it is
 * acknowledged, and closing the connection when asked to.
 */

// This guard relies on how PGlite works inside: its database name and version, and
// when it mounts and saves its files. That is why package.json pins one exact
// version. When upgrading it, rerun sharedLibrary.test.ts and the tab tests in
// packages/web/e2e/local-pglite.spec.ts.

/** Far above any version PGlite uses. No database ever gets it: see below. */
const NEVER_REACHED = 1_000_000;

/**
 * Queue for a version upgrade and refuse it when it comes. IndexedDB handles the
 * open requests of one database strictly in order, and an upgrade waits until no
 * connection is left. So this request waits out every open connection, and all
 * later requests wait behind it.
 *
 * The version must never really change, because PGlite could not open the
 * database again. Only a finished upgrade changes it. This one is aborted in the
 * event that starts it, and if the tab dies first the browser drops the request
 * or rolls the upgrade back.
 */
function waitForUpgradeAndRefuse(name: string): void {
  const request = indexedDB.open(name, NEVER_REACHED);
  request.onupgradeneeded = () => request.transaction!.abort();
  request.onerror = (event) => event.preventDefault();
  request.onsuccess = () => request.result.close();
}

/** The parts of Emscripten's IDBFS used here. */
interface Idbfs {
  getDB(name: string, callback: (error: unknown) => void): void;
  quit(): void;
}

class OwnedIdbFs extends IdbFs {
  private connected!: Promise<void>;
  private idbfs: Idbfs | null = null;
  private released = false;

  constructor(private readonly database: string, private readonly onWaiting: (waiting: boolean) => void) {
    super(database);
  }

  override init(pg: PGlite, options: Parameters<IdbFs['init']>[1]): ReturnType<IdbFs['init']> {
    const claim = (module: unknown): void => {
      this.idbfs = (module as {FS: {filesystems: {IDBFS: Idbfs}}}).FS.filesystems.IDBFS;
      this.connected = this.claim(this.idbfs, `/pglite/${this.database}`);
      this.connected.catch(() => undefined); // initialSyncFs reports it
    };
    return super.init(pg, {...options, preRun: [...((options.preRun ?? []) as []), claim]});
  }

  /**
   * Releases before the library lock open the database without asking anybody.
   * Queue three requests at once: wait until no such tab has it open, connect, and
   * keep later ones waiting while connected. The browser takes the three in order,
   * but a request from another tab can still land between them. That window is tiny
   * and can't be closed from here.
   */
  private async claim(idbfs: Idbfs, name: string): Promise<void> {
    // A page being reloaded can hold its connection for a moment longer.
    const notice = setTimeout(() => this.onWaiting(true), 1_000);
    try {
      waitForUpgradeAndRefuse(name);
      const connected = new Promise<void>((resolve, reject) => {
        idbfs.getDB(name, (error) => (error ? reject(error) : resolve()));
      });
      waitForUpgradeAndRefuse(name);
      await connected;
      if (this.released) idbfs.quit(); // released while still waiting
    } finally {
      clearTimeout(notice);
      this.onWaiting(false);
    }
  }

  override async initialSyncFs(): Promise<void> {
    await this.connected;
    return super.initialSyncFs();
  }

  /** Close the connection at once: nothing can be written after this. */
  release(): void {
    this.released = true;
    if (!this.idbfs) return;
    this.idbfs.quit();
    // The next save would connect again, by now perhaps next to another tab.
    this.idbfs.getDB = (_name, callback) => callback(new Error('This tab has closed the library'));
  }

  override async closeFs(): Promise<void> {
    await super.closeFs();
    this.release(); // PGlite looks its connection up under another name and leaves it open
  }
}

export interface OwnedPglite {
  pg: PGlite;
  release(): void;
}

/** Open the PGlite database kept in IndexedDB under `idb://<name>`. */
export async function openOwnedPglite(
  dataDir: string,
  onWaiting: (waiting: boolean) => void,
  options: PGliteOptions = {},
): Promise<OwnedPglite> {
  const fs = new OwnedIdbFs(dataDir.replace('idb://', ''), onWaiting);
  try {
    // To set up a new library, PGlite makes a temporary database with a copy of
    // these options. That one belongs in memory, so `fs` must not be copied.
    const pg = await PGlite.create(Object.defineProperty({...options}, 'fs', {value: fs, enumerable: false}));
    // PGlite saves after every statement except the COMMIT that ends
    // `transaction()`, whose changes would stay in memory until the next query.
    const transaction = pg.transaction.bind(pg);
    pg.transaction = async (run) => {
      const result = await transaction(run);
      await pg.syncToFs();
      return result;
    };
    return {pg, release: () => fs.release()};
  } catch (error) {
    fs.release();
    throw error;
  }
}

/**
 * A lock for browsers without Web Locks, which includes every plain http address.
 * It is a tiny database of its own: whoever upgrades it holds the lock for as long
 * as the connection stays open, because the next upgrade has to wait for that.
 * The browser closes the connection when the tab goes away.
 */
export async function holdWithoutWebLocks(name: string, onWaiting: (waiting: boolean) => void): Promise<IDBDatabase> {
  const open = (version?: number): Promise<{connection: IDBDatabase; upgraded: boolean}> =>
    new Promise((resolve, reject) => {
      const request = indexedDB.open(name, version);
      let upgraded = false;
      request.onupgradeneeded = () => { upgraded = true; };
      request.onsuccess = () => resolve({connection: request.result, upgraded});
      request.onerror = (event) => { event.preventDefault(); reject(request.error); };
    });
  const notice = setTimeout(() => onWaiting(true), 1_000);
  try {
    let version = 1;
    for (;;) {
      try {
        const {connection, upgraded} = await open(version);
        if (upgraded) return connection;
        connection.close(); // somebody else made this version
        version++;
      } catch (error) {
        if ((error as DOMException | null)?.name !== 'VersionError') throw error;
        const {connection} = await open();
        version = connection.version + 1;
        connection.close();
      }
    }
  } finally {
    clearTimeout(notice);
    onWaiting(false);
  }
}
