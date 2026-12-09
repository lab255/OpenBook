import {expect} from 'vitest';
import {emptyPageSnapshot, type Principal} from '@book.dev/sdk';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {createBarrier, withQueryBarrier} from './concurrency';
import {persistedForest, reviewedMoveDb} from './moveCycle';
const token: Principal = {kind: 'user', name: 'owner', subject: 'https://verify.example#owner', issuer: 'https://verify.example', verifiedVia: 'pat'};
const release = (barrier: ReturnType<typeof createBarrier>) => {while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();};
async function until(check: () => Promise<boolean>, label: string) {
  const end = Date.now() + 10000;
  while (!await check()) {if (Date.now() > end) throw new Error(label); await new Promise(r => setTimeout(r, 10));}
}
export async function moveRing(db: Db, peers: Db[], count: number, reverse: boolean,
  mode: 'human' | 'tokens-early' | 'tokens-late', reviewed = false): Promise<boolean> {
  const store = new PageStore(db); await store.updateInstanceConfig({agentEdits: 'direct'});
  const ids: string[] = [];
  for (let i = 0; i < count; i++) ids.push((await store.upsertPage({data: emptyPageSnapshot()})).id);
  if (reverse) ids.reverse();
  // Keep the staged D→E bridge human in the five-actor case: a token's
  // sorted outer E/D locks can reorder that bridge before the intended barrier.
  // Both mixed patterns still include token participants in the contested ring.
  const isToken = (i: number) => i !== 4 && !(count === 5 && i === 3) && (mode === 'tokens-early' ? i % 2 === 0 : mode === 'tokens-late' && i % 2 === 1);
  const raw = peers.map(inner => reviewed ? reviewedMoveDb(inner) : inner);
  const pids = await Promise.all(peers.map(async inner => (await inner.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid));
  // All actors overlap. In the five-actor schedule, D→E commits after the
  // first pair but while B→C and E→A are still in flight with stale chains.
  const early = createBarrier(3), middle = createBarrier(2), late = createBarrier(3), faults: unknown[] = [];
  const pending: Array<Promise<number>> = [], attempts = Array<number>(count).fill(0);
  const lateActors = [1, count === 5 ? 4 : 3];
  const group = (i: number) => i === 0 || i === 2 ? 'early' : count === 5 && i === 3 ? 'middle' : 'late';
  const checked = new Set<number>();
  let lateOpen = false;
  const start = (i: number) => {
    let held = false;
    const counted: Db = {query: raw[i].query.bind(raw[i]), close: raw[i].close.bind(raw[i]),
      begin: (fn, options) => {attempts[i]++; return raw[i].begin(fn, options);}};
    const inner = withQueryBarrier(counted, {barrier: group(i) === 'early' ? early : group(i) === 'middle' ? middle : late, harnessFaults: faults,
      rendezvous: 'after-query', rendezvousTimeoutMs: 15000,
      matches: sql => {
        if (!sql.includes('SELECT id FROM subtree WHERE id = $2')) return false;
        checked.add(i);
        if (held || (group(i) === 'late' && lateOpen)) return false;
        held = true; return true;
      },
    });
    const call = new PageStore(inner).movePage(ids[i], ids[(i + 1) % count], [], isToken(i) ? token : undefined)
      .then(page => page ? 200 : 409, error => {if (error.status === 409) return 409; throw error;});
    pending.push(call); return call;
  };
  try {
    const a = start(0), c = start(2);
    await until(async () => early.arrived === 2, 'A and C locked before either commits');
    start(1); const d = start(3); if (count === 5) start(4);
    for (const [waiter, holder] of (count === 5 ? [[1, 2], [3, 2], [4, 0]] : [[1, 2], [3, 0]])) {
      await until(async () => {
        const blockers = (await db.query<{blockers: number[]}>('SELECT pg_blocking_pids($1) AS blockers', [pids[waiter]]))[0].blockers;
        // Human waiters execute the exact stale-CTE schedule. Token waiters
        // may first wait at their stronger outer edit-set lock.
        return isToken(waiter) ? blockers.some(pid => pid === pids[0] || pid === pids[2]) : blockers.includes(pids[holder]);
      }, 'late move must block behind a first-wave holder');
    }
    await early.arriveAndWait();
    await Promise.all([a, c]);
    if (count === 5) {
      await until(async () => middle.arrived === 1, 'D→E reaches its decision while the other late actors are in flight');
      await middle.arriveAndWait(); await d;
    }
    if (reviewed) {
      await until(async () => late.arrived === 2, 'both stale-chain cycle decisions passed before either late write');
    } else {
      await until(async () => late.arrived >= 1, 'one stabilized late cycle decision');
      expect(late.arrived).toBe(1);
      const winner = checked.has(lateActors[0]) ? lateActors[0] : lateActors[1], waiter = lateActors.find(i => i !== winner)!;
      await until(async () => (await db.query<{blockers: number[]}>('SELECT pg_blocking_pids($1) AS blockers', [pids[waiter]]))[0].blockers.includes(pids[winner]), 'the other late move must wait for the stabilized chain');
    }
    lateOpen = true; release(late);
  } finally {
    lateOpen = true; release(early); release(middle); release(late);
    await Promise.allSettled(pending);
  }
  const outcomes = await Promise.all(pending);
  expect(faults).toEqual([]);
  expect(attempts.every((n, i) => n >= 1 && n <= (isToken(i) ? 8 : 3))).toBe(true);
  if (reviewed) expect(outcomes).toEqual(Array(count).fill(200));
  else expect(outcomes).toContain(409);
  const forest = await persistedForest(db);
  expect(forest).toBe(!reviewed);
  console.info('F1 RING', JSON.stringify({count, reverse, mode, principals: ids.map((_, i) => isToken(i) ? 'token' : 'human'), reviewed, forest, attempts, outcomes}));
  return forest;
}
