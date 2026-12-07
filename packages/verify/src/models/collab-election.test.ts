import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {collabElection, collabRepair, coversLiveHolders, type RepairState} from './collab-election';

// Reverse reachability over the entire graph, counting actual commits. No new
// edits or departures are allowed in healing paths; live holders cannot vanish
// to make the target vacuously true. This is existential bounded recovery, not
// universal fairness or a guarantee under permanently failing storage.
function recoveryGraph(clients: number, recheckCompletion: boolean) {
  const model = collabRepair({clients, recheckCompletion});
  const states: RepairState[] = [];
  const incoming: {from: number; cost: number}[][] = [];
  const ids = new Map<string, number>();
  const index = (state: RepairState): number => {
    const key = model.key!(state);
    const found = ids.get(key);
    if (found !== undefined) return found;
    const id = states.length;
    ids.set(key, id);
    states.push(state);
    incoming.push([]);
    return id;
  };
  const result = explore({...model, next(state) {
    const from = index(state);
    const transitions = model.next(state);
    for (const step of transitions) {
      const to = index(step.state);
      if (!step.action.endsWith('.edit') && !step.action.endsWith('.leave'))
        incoming[to]!.push({from, cost: step.action.includes('.commit.') ? 1 : 0});
    }
    return transitions;
  }});
  const distance = states.map(state => coversLiveHolders(state) ? 0 : Infinity);
  let layer = distance.flatMap((d, id) => d === 0 ? [id] : []);
  while (layer.length) {
    const next: number[] = [];
    for (let i = 0; i < layer.length; i++) {
      const to = layer[i]!;
      for (const edge of incoming[to]!) {
        const d = distance[to]! + edge.cost;
        if (d >= distance[edge.from]!) continue;
        distance[edge.from] = d;
        (edge.cost === 0 ? layer : next).push(edge.from);
      }
    }
    layer = next;
  }
  return {result, unreachable: distance.filter(d => !Number.isFinite(d)).length,
    maxSaves: Math.max(...distance.filter(Number.isFinite))};
}

test.each([2, 3])('C5 live clients recover without edits within a bounded number of saves (%i clients)', clients => {
  const {result, unreachable, maxSaves} = recoveryGraph(clients, true);
  expect(result.complete).toBe(true);
  assertHolds(result);
  expect(unreachable).toBe(0);
  expect(maxSaves).toBeLessThanOrEqual(clients + 1);
  console.info('C5 async fixed and recovery', {clients, states: result.states, transitions: result.transitions, maxSaves, unreachable});
}, 30_000);

test.each([2, 3])('C5 unfixed saver mutation reproduces the seven-step witness (%i clients)', clients => {
  const start = performance.now();
  const r = explore(collabElection({clients}));
  expect(r.complete).toBe(true);
  const v = assertViolates(r, 'C5');
  expect(v.trace.map(s => s.action), 'Stale snapshot witness changed: review the C5 registry entry').toEqual([null, 'c0.join', 'c0.edit', 'c0.debounce.capture', 'REST.capture', 'c0.commit', 'c0.confirm', 'REST.commit.server-merge-no-dirty']);
  console.info(`C5 bounds: ${clients} clients / ${clients} ops / 1 REST write`, {states: r.states, transitions: r.transitions, ms: performance.now() - start, trace: v.trace.map(s => s.action)});
});

test('C5 mutation control: union at the durable boundary protects every operation', () => {
  const r = explore(collabElection({mergeWrites: true}));
  expect(r.complete).toBe(true);
  assertHolds(r);
  console.info('C5 union control', {states: r.states, transitions: r.transitions});
});


test('C5 R1 completion mutation has states with no edit-free recovery path', () => {
  const {result, unreachable} = recoveryGraph(2, false);
  expect(result.complete).toBe(true);
  assertViolates(result, 'C5quiescent');
  expect(unreachable).toBeGreaterThan(0);
  console.info('C5 R1 mutant', {states: result.states, transitions: result.transitions, unreachable});
}, 30_000);

test.each([false, true])('C5 R1 exact repair/late-edit/disconnect trace (completion recheck=%s)', recheckCompletion => {
  const model = collabRepair({recheckCompletion});
  let state = model.init()[0]!;
  for (const action of [
    'c0.capture', 'c1.capture', 'c0.commit.dropEcho', 'c1.commit.dropEcho', 'c0.confirm', 'c1.confirm',
    'c0.capture', 'c1.capture', 'c1.commit.dropEcho', 'c1.confirm', 'c1.edit', 'c1.leave',
    'c1.commit.dropEcho', 'c1.confirm', 'c0.commit.dropEcho', 'c0.confirm',
  ]) {
    const next = model.next(state).find(step => step.action === action);
    expect(next, action).toBeDefined();
    state = next!.state;
  }
  expect(coversLiveHolders(state)).toBe(false);
  expect(state.clients[0]!.dirty).toBe(recheckCompletion);
  expect(model.invariants!.C5quiescent!(state)).toBe(recheckCompletion);
});
