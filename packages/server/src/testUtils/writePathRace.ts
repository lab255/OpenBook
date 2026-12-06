import type {Db} from '../db';

/** Test-only coordination. Locking-read fixes cancel pauses BEFORE acquiring
 * locks, so they run normally and reach the known-violation assertion instead
 * of deadlocking behind a stale-read rendezvous. Every wait is bounded. */
export class WritePathRace {
  private readonly signals = new Map<string, {promise: Promise<void>; release: () => void}>();
  private cancelled = false;
  readonly matched = new Set<string>();
  readonly lockingReads: string[] = [];

  constructor(private readonly faults: unknown[], private readonly timeoutMs = 2_000) {}

  private signal(name: string) {
    let signal = this.signals.get(name);
    if (!signal) {
      let release!: () => void;
      const promise = new Promise<void>(resolve => { release = resolve; });
      signal = {promise, release};
      this.signals.set(name, signal);
    }
    return signal;
  }

  release(name: string): void {
    this.signal(name).release();
  }

  cancelPauses(): void {
    this.cancelled = true;
    for (const signal of this.signals.values()) signal.release();
  }

  async wait(name: string): Promise<void> {
    if (this.cancelled) return;
    let timer!: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const fault = new Error(`write-path rendezvous '${name}' timed out after ${this.timeoutMs}ms`);
        this.faults.push(fault);
        reject(fault);
        this.cancelPauses();
      }, this.timeoutMs);
    });
    try {
      await Promise.race([this.signal(name).promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async meet(actor: string, peer: string): Promise<void> {
    this.release(actor);
    await this.wait(peer);
  }

  wrap(db: Db, options: {
    actor: string;
    matches: RegExp;
    phase?: 'before' | 'after';
    pause: () => Promise<void>;
  }): Db {
    const decorate = (inner: Db): Db => ({
      query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> => {
        const normalized = sql.replace(/\s+/g, ' ').trim();
        // KEY SHARE only pins a destination against trash/purge; it does not
        // serialize ordinary non-key updates, so keep those race schedules.
        if (/\bFOR (?:(?:NO KEY )?UPDATE|SHARE)\b/i.test(normalized)) {
          this.lockingReads.push(normalized);
          this.cancelPauses();
        }
        const selected = options.matches.test(normalized) && !this.matched.has(options.actor);
        if (selected) this.matched.add(options.actor);
        if (selected && options.phase === 'before' && !this.cancelled) await options.pause();
        const rows = await inner.query<T>(sql, params);
        if (selected && options.phase !== 'before' && !this.cancelled) await options.pause();
        return rows;
      },
      begin: (fn, opts) => inner.begin(tx => fn(decorate(tx)), opts),
      close: () => inner.close(),
    });
    return decorate(db);
  }
}

/** Seed the obvious production repair without editing production code. Put this
 * outside WritePathRace.wrap so the coordinator sees the amended locking SQL. */
export function withLockingReadMutation(db: Db, matches: RegExp): Db {
  return {
    query: (sql, params) => db.query(matches.test(sql) ? `${sql} FOR UPDATE` : sql, params),
    begin: (fn, options) => db.begin(tx => fn(withLockingReadMutation(tx, matches)), options),
    close: () => db.close(),
  };
}
