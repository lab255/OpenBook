import {writeFileSync} from 'node:fs';
import {expect, test, vi} from 'vitest';
import {randomSession, soloOutcome, type Connector} from '../src/blockeditor/__tests__/saver.acceptance.harness';
import {connectPageSaver as current} from '../src/blockeditor/saver';

test('measure reference and current saver PUT counts with the same sessions', async () => {
  const modulePath = '../src/blockeditor/.saver-main.generated.ts';
  const {connectPageSaver: reference} = await import(modulePath) as {connectPageSaver: Connector};
  vi.useFakeTimers();
  const large = process.env.OPENBOOK_VERIFY_LARGE === '1';
  const results: Record<string, unknown> = {};
  const soloReference = new Map<number, Awaited<ReturnType<typeof soloOutcome>>>();
  try {
    for (const [name, connect] of [['reference', reference], ['current', current]] as const) {
      const suites: Record<string, unknown> = {};
      for (const transport of [false, true]) {
        const roles: Record<string, unknown> = {};
        for (const [role, nonSaver, confirming] of [['saver', false, false], ['stalled', true, false], ['confirming', true, true]] as const) {
          const stats = {puts: 0, ambiguous: 0, hiddenPayload: 0, departureDuplicates: 0, unobserved: 0};
          const count = transport ? large ? 1000 : 12 : large ? 2000 : 32;
          for (let seed = 1; seed <= count; seed++) await randomSession(connect, seed, nonSaver, confirming, transport, stats);
          roles[role] = {sessions: count, ...stats};
        }
        suites[transport ? 'transport' : 'original'] = roles;
      }
      let soloPuts = 0; let departurePuts = 0;
      for (let seed = 1; seed <= (large ? 3000 : 16); seed++) {
        const outcome = await soloOutcome(connect, seed);
        if (name === 'reference') soloReference.set(seed, outcome);
        else {
          const baseline = soloReference.get(seed)!;
          expect(outcome.puts.filter(at => at < outcome.disconnectAt), `solo seed ${seed}: connected parity`).toEqual(baseline.puts.filter(at => at < baseline.disconnectAt));
          expect(outcome.puts.filter(at => at >= outcome.disconnectAt), `solo seed ${seed}: main departure PUTs retained`).toEqual(expect.arrayContaining(baseline.puts.filter(at => at >= baseline.disconnectAt)));
        }
        soloPuts += outcome.puts.length;
        departurePuts += outcome.puts.filter(at => at >= outcome.disconnectAt).length;
      }
      results[name] = {...suites, soloPuts, departurePuts};
    }
    writeFileSync(process.env.OPENBOOK_COMPARISON_OUTPUT!, JSON.stringify(results, null, 2) + '\n');
  } finally { vi.clearAllTimers(); vi.useRealTimers(); }
}, 120000);
