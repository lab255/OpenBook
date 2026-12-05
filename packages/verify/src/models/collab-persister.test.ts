import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {collabPersister, type PersistFault} from './collab-persister';

test('KNOWN VIOLATION C3 failed shutdown checkpoint drops the acknowledged union', () => {
  const start = performance.now();
  const r = explore(collabPersister());
  expect(r.complete).toBe(true);
  const v = assertViolates(r, 'C3');
  expect(v.trace.map(s => s.action), 'Shutdown witness changed: review the C3 registry entry').toEqual([null, 'ingest.0', 'close.begin', 'checkpoint.begin', 'checkpoint.fail', 'close.drop']);
  expect(r.violations.filter(v => v.property !== 'C3')).toEqual([]);
  console.info('C3/C4 bounds: 2 ops / 2 fences / 1 delete / 1 maintenance / 1 close', {states: r.states, transitions: r.transitions, ms: performance.now() - start, trace: v.trace.map(s => s.action)});
});

test('C3 control retains dirty state after failed close', () => {
  const model = collabPersister({fault: 'retainOnClose'});
  // Isolate the shutdown hypothesis: eviction and stale snapshot writes have
  // independent counterexamples and are not repaired by this mutation.
  const r = explore({...model, next: s => model.next(s).filter(t => !t.action.startsWith('writer.') && t.action !== 'evict.or.ttl')});
  expect(r.complete).toBe(true);
  assertHolds(r);
  console.info('C3 control', {states: r.states, transitions: r.transitions});
});

test.each<[PersistFault, string]>([['dropDirty', 'C3'], ['bypassFence', 'C4lastWrite'], ['forgetUnfreezes', 'C4freeze'], ['resurrect', 'C4delete']])('mutation %s makes %s fail', (fault, property) => {
  const r = explore(collabPersister({fault}));
  expect(r.complete).toBe(true);
  assertViolates(r, property);
  console.info(fault, {states: r.states, transitions: r.transitions});
});
