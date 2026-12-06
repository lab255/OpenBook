import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {collabElection} from './collab-election';

test.each([2, 3])('C5 live clients repair a later stale snapshot (%i clients)', clients => {
  const r = explore(collabElection({clients}));
  expect(r.complete).toBe(true);
  assertHolds(r);
  console.info('C5 fixed', {clients, states: r.states, transitions: r.transitions});
});

test.each([2, 3])('C5 unfixed saver mutation reproduces the seven-step witness (%i clients)', clients => {
  const start = performance.now();
  const r = explore(collabElection({clients, repairSnapshots: false}));
  expect(r.complete).toBe(true);
  const v = assertViolates(r, 'C5');
  expect(v.trace.map(s => s.action), 'Stale snapshot witness changed: review the C5 registry entry').toEqual([null, 'c0.join', 'c0.edit', 'c0.debounce.capture', 'REST.capture', 'c0.commit', 'c0.confirm', 'REST.commit.server-merge-no-dirty']);
  console.info(`C5 bounds: ${clients} clients / ${clients} ops / 1 REST write`, {states: r.states, transitions: r.transitions, ms: performance.now() - start, trace: v.trace.map(s => s.action)});
});

test('C5 mutation control: union at the durable boundary protects every operation', () => {
  const r = explore(collabElection({mergeWrites: true, repairSnapshots: false}));
  expect(r.complete).toBe(true);
  assertHolds(r);
  console.info('C5 union control', {states: r.states, transitions: r.transitions});
});
