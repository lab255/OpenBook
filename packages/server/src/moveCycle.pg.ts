import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {emptyPageSnapshot, type Principal} from '@book.dev/sdk';
import type {Db} from './dbCore';
import {PageStore} from './store';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {createBarrier, withQueryBarrier} from './testUtils/concurrency';
import {assertMainMoveBaseline, mainMoveDb, mainMoveInTurnsDb, persistedForest, moveLockCost, purgedMoveDestination, waitsForTurn, withoutTurns} from './testUtils/moveCycle';
const url = externalPgUrl();
const token: Principal = {kind: 'user', name: 'owner', subject: 'https://verify.example#owner', issuer: 'https://verify.example', verifiedVia: 'pat'};
async function until(check: () => Promise<boolean>, label: string) {
  const end = Date.now() + 10000;
  while (!await check()) {if (Date.now() > end) throw new Error(`Timeout: ${label}`); await new Promise(r => setTimeout(r, 10));}
}
test('W3 main baseline is the pinned main move method', assertMainMoveBaseline);
test('W3 PostgreSQL required in CI', () => {if (process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1') expect(url).not.toBeNull();});
describe.skipIf(!url)('W3 committed move cycles', () => {
  let f: ProvisionedPostgresDb;
  beforeEach(async () => {f = await provisionPostgres(url!, 'ob_cwd11_');});
  afterEach(async () => {await f?.destroy();});
  for (const baseline of [true, false]) test(`KNOWN VIOLATION W3-PURGED-PARENT human move under purged parent raises 23503, main=${baseline}`, () => purgedMoveDestination(f.db, baseline));
  for (const saveFirst of [false, true]) test(`F3 descendant save versus move, saveFirst=${saveFirst}`, async () => {
    const {descendantSaveRace} = await import('./testUtils/moveDescendantSave');
    await descendantSaveRace(f.db, await f.participants(2), saveFirst);
  });
  test('F3 1000-descendant move progress under continuous descendant saves', async () => {
    const {moveUnderDescendantLoad} = await import('./testUtils/moveDescendantSave');
    await moveUnderDescendantLoad(f.db, await f.participants(5));
  });
  test('move lock cost and unchanged ordinary-save SQL against main', () => moveLockCost(f.db, 'Postgres'));
  for (const baseline of [true, false]) test(`${baseline ? 'main' : 'head'} move decision versus ordinary save of moved page`, async () => {
    const setup = new PageStore(f.db);
    const page = await setup.upsertPage({data: emptyPageSnapshot()}), parent = await setup.upsertPage({data: emptyPageSnapshot()});
    const [moving, saving] = await f.participants(2);
    const movePid = (await moving.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid;
    const savePid = (await saving.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid;
    const barrier = createBarrier(2), faults: unknown[] = [];
    let paused = false, saved = false;
    const mover = new PageStore(withQueryBarrier(baseline ? mainMoveDb(moving) : moving, {
      barrier, harnessFaults: faults, rendezvous: 'after-query', rendezvousTimeoutMs: 15000,
      matches: sql => {if (paused || !sql.includes('SELECT id FROM subtree WHERE id = $2')) return false; paused = true; return true;},
    }));
    const move = mover.movePage(page.id, parent.id, []);
    let save: ReturnType<PageStore['upsertPage']> | undefined;
    try {
      await until(async () => barrier.arrived === 1, 'move cycle decision held');
      save = new PageStore(saving).upsertPage({id: page.id, name: 'saved-during-move', data: emptyPageSnapshot()}).then(page => {saved = true; return page;});
      if (baseline) await until(async () => saved, 'main save can commit before the move UPDATE');
      else {
        await until(async () => (await f.db.query<{blockers: number[]}>('SELECT pg_blocking_pids($1) AS blockers', [savePid]))[0].blockers.includes(movePid), 'new move decision excludes a same-page save');
        expect(saved).toBe(false);
      }
    } finally {
      while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();
      await Promise.allSettled([move, ...(save ? [save] : [])]);
    }
    await move; await save;
    expect(faults).toEqual([]);
    expect((await new PageStore(f.db).getPage(page.id))?.name).toBe('saved-during-move');
  });
  // Baseline runs first in this suite. The SQL mutation is verified against the
  // entire pinned main method, not inferred from a simulated tree.
  // Two things keep moves from making a ring: they take turns, and each locks the pages that
  // it decides from. Each is tested without the other, and both together.
  const variants = {'main baseline': mainMoveDb, fixed: (db: Db) => db, 'fixed, locks on pages alone': withoutTurns, 'fixed, turns alone': mainMoveInTurnsDb};
  for (const variant of Object.keys(variants) as Array<keyof typeof variants>) for (const principal of ['human', 'token'] as const)
    for (const shape of ['plain', 'rows', 'host-through-row'] as const) for (const count of [2, 3]) for (const reverse of [false, true]) {
      test(`${variant} ${principal} ${shape} ${count} opposite moves reverse=${reverse}`, async () => {
        const setup = new PageStore(f.db); await setup.updateInstanceConfig({agentEdits: 'direct'});
        const sources: string[] = [], targets: string[] = [];
        for (let i = 0; i < count; i++) {
          const host = await setup.upsertPage({data: emptyPageSnapshot()});
          const row = shape === 'plain' ? host : await setup.createRow((await setup.createDatabase({pageId: host.id})).id);
          sources.push(shape === 'rows' ? row.id : host.id); targets.push(row.id);
        }
        const dbs = await f.participants(count);
        const pids = await Promise.all(dbs.map(async db => (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid));
        const order = Array.from({length: count}, (_, i) => i); if (reverse) order.reverse();
        const wrong = variant === 'main baseline' && principal === 'human';
        const turns = variant === 'fixed' || variant === 'fixed, turns alone';
        const barrier = createBarrier(wrong ? count + 1 : 2), faults: unknown[] = [], attempts = Array(count).fill(0);
        const completed = Array(count).fill(false);
        const calls: Array<Promise<number> | undefined> = Array(count);
        const run = (i: number) => {
          const raw = variants[variant](dbs[i]);
          const counted: Db = {query: raw.query.bind(raw), close: raw.close.bind(raw), begin: (fn, options) => {attempts[i]++; return raw.begin(fn, options);}};
          let paused = false;
          const db = withQueryBarrier(counted, {barrier, harnessFaults: faults, rendezvous: 'after-query', rendezvousTimeoutMs: 15000,
            matches: sql => {if (paused || (!wrong && i !== order[0]) || !sql.includes('SELECT id FROM subtree WHERE id = $2')) return false; paused = true; return true;},
          });
          return new PageStore(db).movePage(sources[i], targets[(i + 1) % count], [], principal === 'token' ? token : undefined)
            .then(page => page ? 200 : 409, error => {if (error.status === 409) return 409; throw error;})
            .finally(() => {completed[i] = true;});
        };
        try {
          calls[order[0]] = run(order[0]);
          await until(async () => barrier.arrived === 1, 'first cycle check');
          for (const i of order.slice(1)) calls[i] = run(i);
          if (wrong) {
            await until(async () => barrier.arrived === count, 'all main cycle checks before any update');
            for (const pid of pids) expect((await f.db.query<{n: number}>('SELECT cardinality(pg_blocking_pids($1)) AS n', [pid]))[0].n).toBe(0);
          } else {
            for (const i of order.slice(1)) {
              await until(async () => completed[i] || (await f.db.query<{n: number}>('SELECT cardinality(pg_blocking_pids($1)) AS n', [pids[i]]))[0].n > 0, 'competing move blocks');
              expect(completed[i]).toBe(false);
              if (turns) await until(() => waitsForTurn(f.db, pids[i]), 'competing move waits for its turn');
              else expect(await waitsForTurn(f.db, pids[i])).toBe(false);
            }
          }
        } finally {
          while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();
          await Promise.allSettled(calls.filter((p): p is Promise<number> => p !== undefined));
        }
        const results = await Promise.all(calls as Promise<number>[]);
        expect(faults).toEqual([]);
        expect(attempts.every(n => n >= 1 && n <= (principal === 'token' ? 8 : 3))).toBe(true);
        expect(await persistedForest(f.db)).toBe(!wrong);
        if (wrong) expect(results).toEqual(Array(count).fill(200)); else expect(results).toContain(409);
      });
    }
});

// Same first-wave commits and blocked ancestry statements as the red CI head.
// The fixed implementation must prevent the second pair of decisions from
// passing together; the reviewed source adapter retains that counterexample.
// Moves take turns now, so this schedule only exists without that lock. How they
// run with it is tested as well.
describe.skipIf(!url)('F1 stale ancestry rings', () => {
  const observed = new Map<string, boolean>();
  let f: ProvisionedPostgresDb;
  beforeEach(async () => {f = await provisionPostgres(url!, 'ob_cwd11_');});
  afterEach(async () => {await f?.destroy();});
  for (const count of [4, 5]) for (const reverse of [false, true]) {
    test(`F1 reviewed mutation retains ${count}-move ring, reverse=${reverse}`, async () => {
      const {moveRing} = await import('./testUtils/moveRing');
      await moveRing(f.db, await f.participants(count), count, reverse, 'human', true);
    });
    for (const mode of ['human', 'tokens-early', 'tokens-late'] as const) for (const turns of [false, true]) test(`F1 fixed ${count}-move ring, ${mode}, reverse=${reverse}, turns=${turns}`, async () => {
      const {moveRing, moveRingInTurns} = await import('./testUtils/moveRing');
      const forest = await (turns ? moveRingInTurns : moveRing)(f.db, await f.participants(count), count, reverse, mode);
      if (mode === 'human' && !reverse) observed.set(`${count} ${turns}`, forest);
    });
  }
  // Converted from the scoped expected failures on the reproduction-only head.
  for (const count of [4, 5]) test(`F1 desired forest invariant for forced ${count}-move ring`, () => {
    for (const turns of [false, true]) expect(observed.get(`${count} ${turns}`)).toBe(true);
  });
});
