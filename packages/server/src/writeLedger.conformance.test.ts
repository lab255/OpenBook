import {afterAll, beforeAll, expect, test} from 'vitest';
import {exploreSchedules, type Pause} from '@book.dev/verify';
import {atMostOnce, ledgerApiModel, type LedgerApiState} from '@book.dev/verify/models/write-ledger';
import {PgliteDb, type Db} from './db';
import {
  IdempotencyKeyReuseError,
  PageStore,
  type IdempotencyRequest,
  type IdempotencyOutcome,
} from './store';

let db: PgliteDb;
let store: PageStore;
const request = (fingerprint: number): IdempotencyRequest => ({
  actorScope: 'verify',
  key: '018f90d8-4b62-7c31-9a2f-62c4d5ea3f17',
  fingerprint: String(fingerprint),
  method: 'DELETE',
  normalizedTarget: '/api/databases/gone',
});
const response = (fingerprint: number) => ({
  status: 201,
  body: {fingerprint},
  headers: {contentType: 'application/json', location: '/created'},
});
beforeAll(async () => {
  db = await PgliteDb.create('memory://');
  store = new PageStore(db);
  await store.migrate();
});
afterAll(async () => { await db.close(); });
async function reset(): Promise<void> {
  await db.query('DELETE FROM idempotency_responses');
  await db.query('DELETE FROM settings WHERE key = \'verify-effects\'');
}
async function effect(active: PageStore): Promise<void> {
  const count = Number(await active.getSetting('verify-effects') ?? 0);
  await active.setSetting('verify-effects', count + 1);
}

async function replay(actions: string[]): Promise<void> {
  await reset();
  const model = ledgerApiModel({maxDepth: actions.length});
  let state: LedgerApiState = model.init()[0]!;
  for (const action of actions) {
    const before = state;
    state = model.next(state).find(edge => edge.action === action)!.state;
    const fingerprint = Number(action.slice(-1));
    if (action === 'gc') {
      await db.query('UPDATE idempotency_responses SET completed_at = now() - interval \'8 days\'');
      await store.purgeOldIdempotencyKeys(7 * 86400_000);
    } else if (action.startsWith('probe')) {
      const probe = store.probeIdempotentWrite(request(fingerprint));
      if (before.fingerprint !== null && before.fingerprint !== fingerprint) {
        await expect(probe).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
      } else if (before.fingerprint === null) {
        expect(await probe).toBeNull();
      } else {
        expect(await probe).toMatchObject({
          ...response(fingerprint),
          serializedBody: JSON.stringify(response(fingerprint).body),
          replayed: true,
        });
      }
    } else {
      // A retained claim rejects fail/crash's separate fingerprint before entry.
      // Without a row, callback mutations must roll back on failure.
      const fp = action.startsWith('write') ? fingerprint : 2;
      const run = store.idempotentWrite(request(fp), async active => {
        await effect(active);
        if (action === 'crash') throw new Error('injected crash');
        return action === 'fail' ? {status: 409, body: {fingerprint: fp}} : response(fp);
      });
      if (before.fingerprint !== null && before.fingerprint !== fp) {
        await expect(run).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
      } else if (action === 'crash') {
        await expect(run).rejects.toThrow('injected crash');
      } else {
        const expected = action === 'fail'
          ? {status: 409}
          : {...response(fp), replayed: before.fingerprint !== null};
        expect(await run).toMatchObject(expected);
      }
    }
    const fresh = new PageStore(db);
    expect(Number(await fresh.getSetting('verify-effects') ?? 0)).toBe(state.effects);
    const rows = await db.query<{fingerprint: string}>('SELECT fingerprint FROM idempotency_responses');
    expect(rows).toEqual(state.fingerprint === null ? [] : [{fingerprint: String(state.fingerprint)}]);
  }
}

test('W5 real-store evidence: all 343 generated depth-three traces, with fresh-store reads after each edge', async () => {
  const model = ledgerApiModel();
  let traces = 0;
  const walk = async (state: LedgerApiState, actions: string[]): Promise<void> => {
    const edges = model.next(state);
    if (!edges.length) {
      await replay(actions);
      traces++;
    }
    for (const edge of edges) await walk(edge.state, [...actions, edge.action]);
  };
  await walk(model.init()[0]!, []);
  expect(traces).toBe(343);
}, 30_000);

/** Real PGlite's transaction mutex means these schedules reduce to serial
 * transaction orders. This is NOT exploration of Postgres MVCC interleavings. */
function scheduledDb(inner: Db, pause: Pause): Db {
  return {
    query: (sql, params) => inner.query(sql, params),
    begin: (fn, options) => inner.begin(async tx => {
      const wrapped: Db = {
        async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
          const rows = await tx.query<T>(sql, params);
          if (sql.includes('INSERT INTO idempotency_responses')) await pause('claim');
          if (sql.includes('UPDATE idempotency_responses')) await pause('capture');
          return rows;
        },
        begin: (nested, opts) => tx.begin(nested, opts),
        close: () => tx.close(),
      };
      return fn(wrapped);
    }, options),
    close: () => inner.close(),
  };
}
interface ScheduledContext {
  outcomes: IdempotencyOutcome[];
}
test('W5 two same-key PGlite requests: all schedules reduce to mutex-serialized transaction orders', async () => {
  const result = await exploreSchedules<ScheduledContext>({
    setup: async () => {
      await reset();
      return {outcomes: []};
    },
    tasks: [0, 1].map(() => async (context, pause) => {
      const active = new PageStore(scheduledDb(db, pause));
      const outcome = await active.idempotentWrite(request(0), async tx => {
        await effect(tx);
        return response(0);
      });
      context.outcomes.push(outcome);
    }),
    check: async context => {
      expect(context.outcomes).toHaveLength(2);
      for (const outcome of context.outcomes) expect(outcome).toMatchObject(response(0));
      expect(context.outcomes.filter(outcome => outcome.replayed)).toHaveLength(1);
      const effects = Number(await new PageStore(db).getSetting('verify-effects'));
      expect(atMostOnce([effects])).toBe(true);
      expect(effects).toBe(1);
    },
  }, {maxSchedules: 100, settleMs: 10});
  expect(result.failures).toEqual([]);
  expect(result.complete).toBe(true);
  process.stdout.write(`W5 PGlite schedules: ${result.schedules}\n`);
}, 30_000);

test('W5 GC retains a pending claim; probe cannot mistake it for a captured response', async () => {
  await reset();
  await db.query(`INSERT INTO idempotency_responses
    (actor_scope,idempotency_key,fingerprint,method,normalized_target)
    VALUES ($1,$2,$3,$4,$5)`, Object.values(request(0)));
  expect(await store.purgeOldIdempotencyKeys(1)).toBe(0);
  expect(await store.probeIdempotentWrite(request(0))).toBeNull();
});

test('W5 crash after capture but before commit rolls back both response and effect', async () => {
  await reset();
  const crash = async (label: string): Promise<void> => {
    if (label === 'capture') throw new Error('crash after capture');
  };
  const active = new PageStore(scheduledDb(db, crash));
  const write = active.idempotentWrite(request(0), async tx => {
    await effect(tx);
    return response(0);
  });
  await expect(write).rejects.toThrow('crash after capture');
  const fresh = new PageStore(db);
  expect(await fresh.getSetting('verify-effects')).toBeNull();
  expect(await fresh.probeIdempotentWrite(request(0))).toBeNull();
  const retry = await fresh.idempotentWrite(request(1), async tx => {
    await effect(tx);
    return response(1);
  });
  expect(retry.replayed).toBe(false);
});
