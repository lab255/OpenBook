import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {collabDeadlock} from './collab-deadlock';

test('KNOWN VIOLATION C6 outer transaction and checkpoint invert the fence/mutex order', () => {
  const started = performance.now();
  const r = explore(collabDeadlock()); // Bounds: one page, two tasks, one checkpoint.
  expect(r.complete).toBe(true);
  const v = assertViolates(r, 'deadlock');
  expect(v.trace.map(s => s.action)).toEqual([null, 'checkpoint.begin', 'outer.acquire', 'fence.freeze']);
  console.info('C6', {states: r.states, transitions: r.transitions, ms: performance.now() - started, trace: v.trace.map(s => s.action)});
});

test('C6 mutation control: drain before taking the transaction mutex', () => {
  const r = explore(collabDeadlock({fenceOutsideTransaction: true}));
  expect(r.complete).toBe(true);
  assertHolds(r);
  // Turning the ordering protection off is the mutation probe above.
  console.info('C6 control', {states: r.states, transitions: r.transitions});
});
