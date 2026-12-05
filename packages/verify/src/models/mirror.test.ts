import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore, type Model} from '../explore';
import {mirrorModel, recoveryModel, referenceImportDecision} from './mirror';

function run<S>(model: Model<S>, expected: {states: number; transitions: number}) {
  const start = performance.now();
  const result = explore(model);
  expect(result.complete).toBe(true);
  expect(result.states).toBe(expected.states);
  expect(result.transitions).toBe(expected.transitions);
  console.log(`${model.name}: ${result.states} states, ${result.transitions} transitions, ${(performance.now() - start).toFixed(1)}ms`);
  return result;
}

for (const mode of ['same', 'older'] as const) {
  test(`KNOWN VIOLATION M1 ${mode} stamp; 1 writer/edit/flush, 2 imports`, () => {
    const result = run(mirrorModel(referenceImportDecision, {mode}), {states: 60, transitions: 78});
    console.log(assertViolates(result, 'M1').trace.map(s => s.action));
    expect(result.violations.map(v => v.property)).not.toContain('M2');
  });
}

test('M1/M2 atomic monotonic guard; 1 writer/edit/flush, 2 imports', () => {
  assertHolds(run(mirrorModel(referenceImportDecision, {mode: 'version'}), {states: 60, transitions: 78}));
});

test('M1 mutation: replace version with equal timestamp', () => {
  assertViolates(run(mirrorModel(referenceImportDecision, {mode: 'same'}), {states: 60, transitions: 78}), 'M1');
});

test('M2 mutation: remove copy reuse, two deliveries', () => {
  const result = run(mirrorModel(referenceImportDecision, {mode: 'newer', duplicateCopies: true}), {states: 62, transitions: 78});
  assertViolates(result, 'M2');
});

test('M3/M4 one crash at seven boundaries, strictly newer stamp', () => {
  assertHolds(run(recoveryModel(), {states: 21, transitions: 20}));
});

test('KNOWN VIOLATION M3 equal stamp before enqueue survives boot stale', () => {
  const result = run(recoveryModel({equalStamp: true}), {states: 21, transitions: 20});
  console.log(assertViolates(result, 'M3').trace.map(s => s.action));
});

test('M3 mutation: remove reconcile', () => {
  assertViolates(run(recoveryModel({omitReconcile: true}), {states: 21, transitions: 20}), 'M3');
});

test('M4 mutation: disable own-write filtering', () => {
  assertViolates(run(recoveryModel({echoOwnWrite: true}), {states: 21, transitions: 20}), 'M4');
});

test('M4 mutation: write in converged state', () => {
  assertViolates(run(recoveryModel({churnWhenConverged: true}), {states: 21, transitions: 20}), 'M4');
});
