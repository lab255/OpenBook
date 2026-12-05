import { expect, test } from 'vitest';
import { assertHolds, assertViolates, explore } from '../explore';
import { formGuards, formModel } from './form-access';
test('A13 L1 truth table: ten boolean guards, 1024 states, zero transitions', () => {
  const result = explore(formModel());
  expect(result.complete).toBe(true);
  expect(result.states).toBe(1024);
  expect(result.transitions).toBe(0);
  assertHolds(result);
});
for (const [i, guard] of formGuards.entries()) {
  test(`A13 mutation: omit ${guard}`, () => {
    const result = explore(formModel({ omitGuard: i }));
    expect(result.complete).toBe(true);
    expect(result.states).toBe(1024);
    expect(result.transitions).toBe(0);
    assertViolates(result, 'A13');
  });
}
