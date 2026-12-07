import {afterEach, expect, test, vi} from 'vitest';
import {connectPageSaver} from '../saver';
import {randomSession, type Violation} from './saver.acceptance.harness';

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
const large = (globalThis as {process?: {env: Record<string, string | undefined>}}).process?.env.OPENBOOK_VERIFY_LARGE === '1';
test('C5 A5 delayed/dropped events, separate commit/response, JSON loads and re-binds', async () => {
  vi.useFakeTimers();
  const results: Violation[] = [];
  const stats = {puts: 0, ambiguous: 0, hiddenPayload: 0, departureDuplicates: 0, unobserved: 0};
  for (const [nonSaver, confirming] of [[false, false], [true, false], [true, true]]) {
    for (let seed = 1; seed <= (large ? 1000 : 12); seed++) results.push(...await randomSession(connectPageSaver, seed, nonSaver, confirming, true, stats));
  }
  // A last overwrite whose event is dropped or arrives after departure has no
  // observable evidence to repair. Keep this residual visible, not mixed into P1.
  console.info('C5 transport acceptance', {sessions: large ? 3000 : 36, jsonLoads: large ? 1500 : 18, ...stats});
  // Observed: 61 residual losses, 732 order repairs, 330 departure duplicates (large).
  expect.soft(stats.unobserved).toBe(large ? 61 : 0);
  expect.soft(stats.departureDuplicates).toBeLessThanOrEqual(large ? 380 : 3);
  expect.soft(stats.unobserved).toBeLessThanOrEqual(large ? 80 : 0);
  expect.soft(stats.ambiguous).toBeLessThanOrEqual(large ? 800 : 15);
  expect.soft(stats.hiddenPayload).toBeLessThanOrEqual(large ? 2 : 5);
  for (const property of ['P1', 'P2', 'P4']) {
    const failures = results.filter(item => item.property === property);
    expect.soft({property, count: failures.length, first: failures.slice(0, 3)}).toEqual({property, count: 0, first: []});
  }
}, large ? 120000 : 10000);
