import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore, type Model} from '../explore';
import {mirrorModel, recoveryModel} from './mirror';

function run<S>(model: Model<S>) {
  const start = performance.now();
  const result = explore(model);
  expect(result.complete).toBe(true);
  expect([result.states, result.transitions]).toEqual(model.name.startsWith('recovery/') ? [21, 20] : model.name.endsWith('/true') ? [62, 78] : [60, 78]);
  console.log(`${model.name}: ${result.states} states, ${result.transitions} transitions, ${(performance.now() - start).toFixed(1)}ms`);
  return result;
}
for (const mode of ['same', 'older'] as const) test(`KNOWN VIOLATION M1 ${mode} stamp; 1 writer/edit/flush, 2 imports`, () => {
  const result = run(mirrorModel(mode));
  console.log(assertViolates(result, 'M1').trace.map(s => s.action));
  expect(result.violations.map(v => v.property)).not.toContain('M2');
});
test('M1/M2 atomic monotonic guard; 1 writer/edit/flush, 2 imports', () => assertHolds(run(mirrorModel('version'))));
test('M1 mutation: replace version with equal timestamp', () => assertViolates(run(mirrorModel('same')), 'M1'));
test('M2 mutation: remove copy reuse, two deliveries', () => assertViolates(run(mirrorModel('newer', true)), 'M2'));
test('M3/M4 one crash at seven boundaries, strictly newer stamp', () => assertHolds(run(recoveryModel())));
test('KNOWN VIOLATION M3 equal stamp before enqueue survives boot stale', () => {
  console.log(assertViolates(run(recoveryModel(true)), 'M3').trace.map(s => s.action));
});
test('M3 mutation: remove reconcile', () => assertViolates(run(recoveryModel(false, true)), 'M3'));
test('M4 mutation: disable own-write filtering', () => assertViolates(run(recoveryModel(false, false, true)), 'M4'));
test('M4 mutation: write in converged state', () => assertViolates(run(recoveryModel(false, false, false, true)), 'M4'));
