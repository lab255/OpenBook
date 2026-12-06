import {afterEach, expect, test, vi} from 'vitest';
import {connectPageSaver} from '../saver';
import {randomSession, type Violation} from './saver.acceptance.harness';

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
const large = (globalThis as {process?: {env: Record<string, string | undefined>}}).process?.env.OPENBOOK_VERIFY_LARGE === '1';
test('C5 A5 delayed/dropped events, separate commit/response, JSON loads and re-binds', async () => {
  vi.useFakeTimers();
  const results: Violation[] = [];
  for (const [nonSaver, confirming] of [[false, false], [true, false], [true, true]]) {
    for (let seed = 1; seed <= (large ? 1000 : 12); seed++) results.push(...await randomSession(connectPageSaver, seed, nonSaver, confirming, true));
  }
  // A last overwrite whose event is dropped or arrives after departure has no
  // observable evidence to repair. Keep this residual visible, not mixed into P1.
  expect(results.filter(item => item.property === 'unobserved')).toHaveLength(large ? 40 : 2);
  for (const property of ['P1', 'P2', 'P4']) {
    const failures = results.filter(item => item.property === property);
    expect.soft({property, count: failures.length, first: failures.slice(0, 3)}).toEqual({property, count: 0, first: []});
  }
}, large ? 120000 : 10000);
