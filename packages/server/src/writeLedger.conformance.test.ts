import {afterAll, beforeAll, expect, test} from 'vitest';
import {exploreSchedules, type Pause} from '@book.dev/verify';
import {atMostOnce, ledgerApiModel, type LedgerApiState} from '@book.dev/verify/models/write-ledger';
import {PgliteDb, type Db} from './db';
import {IdempotencyKeyReuseError, PageStore, type IdempotencyRequest} from './store';

let db: PgliteDb;
let store: PageStore;
const request = (fingerprint: number): IdempotencyRequest => ({actorScope: 'verify', key: '018f90d8-4b62-7c31-9a2f-62c4d5ea3f17', fingerprint: String(fingerprint), method: 'DELETE', normalizedTarget: '/api/databases/gone'});
const response = (fingerprint: number) => ({status: 201, body: {fingerprint}, headers: {contentType: 'application/json', location: '/created'}});
beforeAll(async () => {db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate();});
afterAll(async () => {await db.close();});
const reset = async (): Promise<void> => {await db.query('DELETE FROM idempotency_responses'); await db.query('DELETE FROM settings WHERE key = \'verify-effects\'');};
const effect = async (active: PageStore): Promise<void> => {await active.setSetting('verify-effects', Number(await active.getSetting('verify-effects') ?? 0) + 1);};

async function replay(actions: string[]): Promise<void> {
  await reset();
  const model = ledgerApiModel({maxDepth: actions.length});
  let state: LedgerApiState = model.init()[0]!;
  for (const action of actions) {
    const before = state;
    state = model.next(state).find(e => e.action === action)!.state;
    const fingerprint = Number(action.slice(-1));
    if (action === 'gc') {
      await db.query('UPDATE idempotency_responses SET completed_at = now() - interval \'8 days\'');
      await store.purgeOldIdempotencyKeys(7 * 86400_000);
    } else if (action.startsWith('probe')) {
      const probe = store.probeIdempotentWrite(request(fingerprint));
      if (before.fingerprint !== null && before.fingerprint !== fingerprint) await expect(probe).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
      else if (before.fingerprint === null) expect(await probe).toBeNull();
      else expect(await probe).toMatchObject({...response(fingerprint), serializedBody: JSON.stringify(response(fingerprint).body), replayed: true});
    } else {
      // Fail/crash use a separate fingerprint, so a retained claim rejects before
      // callback entry. With no row, the callback's persisted mutation rolls back.
      const fp = action.startsWith('write') ? fingerprint : 2;
      const run = store.idempotentWrite(request(fp), async active => {
        await effect(active);
        if (action === 'crash') throw new Error('injected crash');
        return action === 'fail' ? {status: 409, body: {fingerprint: fp}} : response(fp);
      });
      if (before.fingerprint !== null && before.fingerprint !== fp) await expect(run).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
      else if (action === 'crash') await expect(run).rejects.toThrow('injected crash');
      else expect(await run).toMatchObject(action === 'fail' ? {status: 409} : {...response(fp), replayed: before.fingerprint !== null});
    }
    const fresh = new PageStore(db); // reload from committed DB, no shared store state
    expect(Number(await fresh.getSetting('verify-effects') ?? 0)).toBe(state.effects);
    const rows = await db.query<{fingerprint: string}>('SELECT fingerprint FROM idempotency_responses');
    expect(rows).toEqual(state.fingerprint === null ? [] : [{fingerprint: String(state.fingerprint)}]);
  }
}

test('W5 every API-model trace at depth three (343 leaves), with persisted-state reload after every edge', async () => {
  const model = ledgerApiModel();
  let traces = 0;
  const walk = async (s: LedgerApiState, actions: string[]): Promise<void> => {
    const edges = model.next(s);
    if (!edges.length) {await replay(actions); traces++;}
    for (const edge of edges) await walk(edge.state, [...actions, edge.action]);
  };
  await walk(model.init()[0]!, []);
  expect(traces).toBe(343);
}, 30_000);

/** Pause only at SQL transaction boundaries owned by this actor; nested
 * savepoints keep their real implementation. The PGlite mutex remains real. */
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
        begin: (nested, opts) => tx.begin(nested, opts), close: () => tx.close(),
      };
      return fn(wrapped);
    }, options),
    close: () => inner.close(),
  };
}

test('W5 all schedules of two same-key requests over wrapped PGlite Db', async () => {
  const result = await exploreSchedules({
    setup: async () => {await reset(); return {outcomes: [] as unknown[]};},
    tasks: [0, 1].map(() => async (c: {outcomes: unknown[]}, pause: Pause) => {
      const active = new PageStore(scheduledDb(db, pause));
      c.outcomes.push(await active.idempotentWrite(request(0), async tx => {await effect(tx); return response(0);}));
    }),
    check: async c => {
      expect(c.outcomes).toHaveLength(2);
      for (const outcome of c.outcomes) expect(outcome).toMatchObject(response(0));
      expect(c.outcomes.filter(o => (o as {replayed: boolean}).replayed)).toHaveLength(1);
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
  await db.query(`INSERT INTO idempotency_responses (actor_scope,idempotency_key,fingerprint,method,normalized_target)
    VALUES ($1,$2,$3,$4,$5)`, Object.values(request(0)));
  expect(await store.purgeOldIdempotencyKeys(1)).toBe(0);
  expect(await store.probeIdempotentWrite(request(0))).toBeNull();
});

test('W5 crash after capture but before commit rolls back both response and effect', async () => {
  await reset();
  const crash = async (label: string): Promise<void> => {if (label === 'capture') throw new Error('crash after capture');};
  const active = new PageStore(scheduledDb(db, crash));
  await expect(active.idempotentWrite(request(0), async tx => {await effect(tx); return response(0);})).rejects.toThrow('crash after capture');
  const fresh = new PageStore(db);
  expect(await fresh.getSetting('verify-effects')).toBeNull();
  expect(await fresh.probeIdempotentWrite(request(0))).toBeNull();
  expect((await fresh.idempotentWrite(request(1), async tx => {await effect(tx); return response(1);})).replayed).toBe(false);
});
