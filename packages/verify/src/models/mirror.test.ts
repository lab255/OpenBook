import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore, type Model} from '../explore';
import {mirrorModel, referenceImportDecision} from './mirror';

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

test('M2 mutation: remove copy reuse, two deliveries', () => {
  const result = run(mirrorModel(referenceImportDecision, {mode: 'newer', duplicateCopies: true}), {states: 62, transitions: 78});
  assertViolates(result, 'M2');
});

test('M1/M2 strictly newer stamps; 1 writer/edit/flush, 2 imports', () => {
  assertHolds(run(mirrorModel(referenceImportDecision, {mode: 'newer'}), {states: 60, transitions: 78}));
});
