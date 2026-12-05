import {expect, test} from 'vitest';
import {assertHolds, assertViolates, explore} from '../explore';
import {rmwModel, type RmwKind} from './write-rmw';

for (const kind of ['stamp', 'checkpoint', 'coalesce'] as RmwKind[]) {
  test(`KNOWN VIOLATION W8-${kind.toUpperCase()} two writers, one page, READ COMMITTED`, () => {
    const start = performance.now();
    const result = explore(rmwModel({kind}));
    expect(result.complete).toBe(true);
    const violation = assertViolates(result, 'W8');
    expect(violation.trace).toHaveLength(5);
    console.info(kind, {
      states: result.states,
      transitions: result.transitions,
      ms: performance.now() - start,
      trace: violation.trace.map(s => s.action),
    });
  });
  test(`W8-${kind} mutation probe: serialize read through write`, () => {
    const result = explore(rmwModel({kind, locked: true}));
    expect(result.complete).toBe(true);
    console.info(kind, 'locked', {states: result.states, transitions: result.transitions});
    assertHolds(result);
  });
}
test('W8 restore guard: two writers, two trash generations, UPDATE chooses the current batch', () => {
  const result = explore(rmwModel({kind: 'restore'}));
  expect(result.complete).toBe(true);
  console.info(result.model, {states: result.states, transitions: result.transitions});
  assertHolds(result);
});
test('W8 restore mutation: selecting descendants by the stale guard timestamp fails', () => {
  const result = explore(rmwModel({kind: 'restore', staleRestore: true}));
  expect(result.complete).toBe(true);
  console.info(result.model, {states: result.states, transitions: result.transitions});
  assertViolates(result, 'W8');
});
