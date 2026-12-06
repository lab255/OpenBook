import {expect, test} from 'vitest';
import {accessModel, decide, golden, serializeGolden, vias} from '@book.dev/verify/access';
import {assertHolds, explore} from '@book.dev/verify';
import {authorize} from './authorize';

for (const via of vias) test(`A1–A5 production conformance: ${via}, 157248 states, zero transitions`, () => {
  const result = explore(accessModel(via, authorize));
  expect(result.complete).toBe(true);
  expect(result.states).toBe(157248);
  expect(result.transitions).toBe(0);
  assertHolds(result);
});

test('production authorization regenerates the complete independent decision golden', () => {
  const expected = serializeGolden(golden(decide));
  expect(serializeGolden(golden(authorize))).toBe(expected);
});
