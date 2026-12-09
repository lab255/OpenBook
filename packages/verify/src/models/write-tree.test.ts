import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {treeModel, type TreeOptions} from './write-tree';

function run(options: TreeOptions) {
  const start = performance.now();
  const result = explore(treeModel(options));
  expect(result.complete).toBe(true);
  console.info(result.model, {states: result.states, transitions: result.transitions, ms: performance.now() - start});
  return result;
}
test('W1-W4,W7 three-page forest, all operations, depth three, distinct trash timestamps', () => {
  const result = run({pageCount: 3, maxDepth: 3});
  expect([result.states, result.transitions]).toEqual([424, 1489]);
  assertHolds(result);
});
test('W4-COLLISION UUID batches isolate two nested trashes sharing a timestamp', () => {
  const result = run({pageCount: 2, maxDepth: 3, collideTrashTimestamps: true});
  expect([result.states, result.transitions]).toEqual([125, 376]);
  assertHolds(result);
});
test('W4-COLLISION mutation: timestamp membership restores the independent child', () => {
  const result = run({pageCount: 2, maxDepth: 3, collideTrashTimestamps: true, fault: 'restore-stamp'});
  expect([result.states, result.transitions]).toEqual([125, 376]);
  expect(assertViolates(result, 'W4').trace.map(s => s.action)).toEqual([null, 'trash:1', 'trash:0', 'restore:0']);
  assertViolates(result, 'W4identity');
});
for (const [fault, property] of [
  ['save-parent', 'W1'],
  ['save-position', 'W1'],
  ['noop', 'W2'],
  ['cycle', 'W3'],
  ['restore-all', 'W4'],
  ['version', 'W7'],
  ['trashed-write', 'A11'],
  ['trash-parent', 'A11parent'],
  ['trash-ancestor', 'A11ancestor'],
  ['live-purge', 'A11purge'],
] as const) {
  test(`${property} mutation ${fault}, two pages/depth three`, () => {
    const result = run({pageCount: 2, maxDepth: 3, fault});
    assertViolates(result, property);
    if (fault === 'restore-all') assertViolates(result, 'W4identity');
  });
}
test('W4-GAP dependent restore refusal preserves every trash batch', () => {
  const result = run({pageCount: 3, maxDepth: 4});
  expect([result.states, result.transitions]).toEqual([1993, 7876]);
  assertHolds(result);
});
test('W4-GAP mutation retains the original independently restored descendant trace', () => {
  const result = run({pageCount: 3, maxDepth: 4, fault: 'restore-dependent'});
  const violation = assertViolates(result, 'W4');
  expect(violation.trace.map(s => s.action)).toEqual([null, 'trash:1', 'restore:2', 'trash:0', 'restore:0']);
});
