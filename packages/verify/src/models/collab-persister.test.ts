import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {collabPersister, type PersistFault} from './collab-persister';

test('C3 policy characterisation: best-effort shutdown can lose ingested operations', () => {
  const start = performance.now();
  const r = explore(collabPersister());
  expect(r.complete).toBe(true);
  const v = assertViolates(r, 'C3ingested');
  expect(v.trace.map(s => s.action), 'Shutdown witness changed: review the C3 registry entry').toEqual([null, 'ingest.0', 'shutdown.flush', 'checkpoint.begin', 'checkpoint.fail', 'shutdown.exit']);
  expect(r.violations.filter(v => v.property !== 'C3ingested')).toEqual([]);
  console.info('C3/C4 bounds: 2 ops / 2 fences / 1 delete / 1 maintenance / 1 shutdown', {states: r.states, transitions: r.transitions, ms: performance.now() - start, trace: v.trace.map(s => s.action)});
});

test('C3 control retains dirty state after failed shutdown', () => {
  const model = collabPersister({fault: 'blockShutdownOnFailure'});
  // Isolate the shutdown hypothesis: eviction and stale snapshot writes have
  // independent counterexamples and are not repaired by this mutation.
  const r = explore({...model, next: s => model.next(s).filter(t => !t.action.startsWith('writer.') && t.action !== 'evict.or.ttl')});
  expect(r.complete).toBe(true);
  assertHolds(r);
  console.info('C3 control', {states: r.states, transitions: r.transitions});
});

test.each<[PersistFault, string]>([['bypassFence', 'C4lastWrite'], ['forgetUnfreezes', 'C4freeze'], ['resurrect', 'C4delete']])('mutation %s makes %s fail', (fault, property) => {
  const r = explore(collabPersister({fault}));
  expect(r.complete).toBe(true);
  assertViolates(r, property);
  console.info(fault, {states: r.states, transitions: r.transitions});
});


test('C3 dirty-drop mutation fails a passing reduced baseline', () => {
  // Bounds: two ingests, checkpoints/retries, delete, one maintenance action;
  // exclude snapshot writers and shutdown policy from BOTH variants.
  const reduced = (fault: PersistFault) => {
    const model = collabPersister({fault});
    return {...model, next: (state: Parameters<typeof model.next>[0]) => model.next(state)
      .filter(step => !step.action.startsWith('writer.') && !step.action.startsWith('shutdown.'))};
  };
  const baseline = explore(reduced('none'));
  const mutated = explore(reduced('dropDirty'));
  expect(baseline.complete).toBe(true);
  expect(mutated.complete).toBe(true);
  assertHolds(baseline);
  const witness = assertViolates(mutated, 'C3ingested');
  expect(witness.trace.map(step => step.action)).toEqual([null, 'ingest.0', 'evict.or.ttl']);
  console.info('C3 reduced baseline/mutation', {
    baseline: {states: baseline.states, transitions: baseline.transitions},
    mutated: {states: mutated.states, transitions: mutated.transitions},
  });
});


test('revisioned snapshot/checkpoint union holds; replacement mutation loses durable state', () => {
  const fixed = explore(collabPersister());
  const old = explore(collabPersister({fault: 'lastWriterWins'}));
  expect(fixed.complete).toBe(true); expect(old.complete).toBe(true);
  expect([fixed.states, fixed.transitions]).toEqual([3203, 6690]);
  expect(fixed.violations.filter(v => v.property === 'Rmerge' || v.property === 'Rmonotonic')).toEqual([]);
  assertViolates(old, 'Rmerge');
  console.info('revision model', {states: fixed.states, transitions: fixed.transitions, mutationStates: old.states});
});
