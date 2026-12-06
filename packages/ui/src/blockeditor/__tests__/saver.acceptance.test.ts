import {afterEach, beforeAll, expect, test, vi} from 'vitest';
import {connectPageSaver} from '../saver';
import {covers, harness, paritySeeds, randomSession, sameState, soloOutcome, retryDeadlineTranscript, deletionOutcome, type Violation} from './saver.acceptance.harness';
import golden from './fixtures/saver-main-transcripts.json';

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
const begin = () => { vi.useFakeTimers(); vi.setSystemTime(0); };

test('C5 acceptance X1/P2: deletion plus observed regression reaches non-saver backstop while connected', async () => {
  begin();
  const h = await harness(connectPageSaver, true);
  h.relay();
  h.peerCommit();
  h.delete();
  h.awareness.setLocalStateField('cursor', {anchor: 1});
  await h.tick(2000);
  h.overwrite();
  await h.tick(8000);
  expect.soft(h.puts.length, 'X1 must attempt within 8 s of stale observation').toBeGreaterThan(0);
  expect.soft(sameState(h.doc, h.durable), 'X1 reload after backstop').toBe(true);
  h.disconnect(); await h.tick(0); h.destroy();
});

test.each([
  {nonSaver: false, selfEcho: false}, {nonSaver: true, selfEcho: false},
  {nonSaver: false, selfEcho: true}, {nonSaver: true, selfEcho: true},
])('C5 acceptance X2: mid-flight relayed work stays ordinary ($nonSaver, echo=$selfEcho)', async ({nonSaver, selfEcho}) => {
  begin();
  const h = await harness(connectPageSaver, nonSaver, selfEcho);
  let release!: () => void;
  h.gate = new Promise<void>(resolve => { release = resolve; });
  h.edit();
  await h.tick(nonSaver ? 8000 : 600);
  h.relay();
  h.gate = undefined;
  release();
  await h.tick(0);
  h.rejectUntil = Date.now() + 45000;
  await h.tick(46000);
  if (nonSaver) {
    expect.soft(h.puts.map(put => put.at), 'D3 peer work retries on the ordinary backstop').toEqual([8000, 16000, 24000, 32000, 40000, 48000]);
    expect.soft(h.puts.every(put => !put.repair), 'X2 peer work remains ordinary').toBe(true);
    expect.soft(h.pending, 'X2 non-saver peer-only status').toBe(false);
  } else {
    expect.soft(h.puts.slice(1).every(put => !put.repair), 'X2 relayed edits are ordinary work').toBe(true);
    expect.soft(h.puts.some(put => put.accepted !== undefined && put.accepted >= h.rejectUntil && put.accepted <= h.rejectUntil + 600), 'X2 ordinary debounce retry after outage').toBe(true);
  }
  h.rejectUntil = 0;
  h.disconnect(); await h.tick(0); h.destroy();
});

test('C5 acceptance X3/P2: stale self-echo cannot postpone an already scheduled ordinary save', async () => {
  begin();
  const h = await harness(connectPageSaver);
  h.edit();
  await h.tick(600);
  const first = h.durable;
  await h.tick(300);
  h.edit(); // due at 1500
  await h.tick(500);
  h.observe(first); // delayed echo at 1400 must not move due to 2000
  await h.tick(100);
  expect.soft(h.puts.map(put => put.at)).toEqual([600, 1500]);
  h.disconnect(); await h.tick(0); h.destroy();
});

test.each([false, true])('C5 acceptance P4: covered snapshots are idle and bounded repair quiesces (non-saver=%s)', async nonSaver => {
  begin();
  const h = await harness(connectPageSaver, nonSaver, true);
  h.peerCommit();
  await h.tick(24000);
  expect.soft(h.puts).toHaveLength(0);
  h.edit();
  await h.tick(8000);
  h.overwrite();
  const before = h.puts.length;
  await h.tick(60000);
  expect.soft(covers(h.doc, h.durable)).toBe(true);
  expect.soft(h.puts.length - before).toBeLessThanOrEqual(2);
  const settled = h.puts.length;
  await h.tick(60000);
  expect.soft(h.puts).toHaveLength(settled);
  expect.soft(h.puts.filter(put => put.covered)).toEqual([]);
  h.disconnect(); await h.tick(0); h.destroy();
});

test('C5 acceptance P3: connected solo PUT times equal main; departure may add flushes', async () => {
  begin();
  for (const seed of paritySeeds) {
    const outcome = await soloOutcome(connectPageSaver, seed);
    const reference = golden.transcripts[String(seed) as keyof typeof golden.transcripts];
    expect(outcome.puts.filter(at => at < outcome.disconnectAt), `seed ${seed}: connected parity`)
      .toEqual(reference.filter(at => at < outcome.disconnectAt));
    expect(outcome.puts.filter(at => at >= outcome.disconnectAt), `seed ${seed}: retain main's departure PUTs`)
      .toEqual(expect.arrayContaining(reference.filter(at => at >= outcome.disconnectAt)));
  }
});

test('C5 acceptance P1: solo seed 9 must retain the edit main loses during departure', async () => {
  begin();
  expect(golden.outcomes['9'].durable).toBe(false);
  expect((await soloOutcome(connectPageSaver, 9)).durable).toBe(true);
});

test('C5 acceptance P2/P3: rejection restarts the ordinary debounce as on main', async () => {
  begin();
  expect(golden.retryDeadline).toEqual([600, 1700]);
  expect(await retryDeadlineTranscript(connectPageSaver)).toEqual([600, 1700]);
});

test.each([false, true])('C5 X4: deletion is durable by 8 s despite clock-only confirmation (later insert=%s)', async laterInsert => {
  begin();
  expect(await deletionOutcome(connectPageSaver, laterInsert)).toEqual({puts: [8000], beforeDeparture: true, afterDeparture: true});
});

test('C5 X4 mutation control: main leaves both deletion schedules non-durable', () => {
  const lost = {puts: [], beforeDeparture: false, afterDeparture: false};
  expect(golden.x4).toEqual({deletionOnly: lost, laterInsert: lost});
});

test('C5 P2: explicit stale observation repairs held peer work even without prior confirmation', async () => {
  begin();
  const h = await harness(connectPageSaver, true);
  h.relay();
  await h.tick(8000);
  expect(h.puts.map(put => put.at)).toEqual([8000]); // D3: stalled saver backstop
  h.overwrite();
  await h.tick(8000);
  expect(h.puts.map(put => put.at)).toEqual([8000, 16000]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); await h.tick(0); h.destroy();
});

test('C5 P2: cursor awareness cannot reuse an old saver confirmation after a stale overwrite', async () => {
  begin();
  const h = await harness(connectPageSaver, true);
  h.relay();
  h.peerCommit();
  h.overwrite();
  await h.tick(2000);
  h.awareness.setLocalStateField('cursor', {anchor: 0});
  await h.tick(6000);
  expect(h.puts.map(put => put.at)).toEqual([8000]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); await h.tick(0); h.destroy();
});

test.each([487, 754, 1496, 1533])('C5 P2 confirming non-saver regression seed %i', async seed => {
  begin();
  expect(await randomSession(connectPageSaver, seed, true, true)).toEqual([]);
});

const large = (globalThis as {process?: {env: Record<string, string | undefined>}}).process?.env.OPENBOOK_VERIFY_LARGE === '1';
const perRole = large ? 2000 : 32;
let results: Violation[];
const stats = {puts: 0, ambiguous: 0, hiddenPayload: 0, departureDuplicates: 0, unobserved: 0};
beforeAll(async () => {
  begin();
  results = [];
  for (const [nonSaver, confirming] of [[false, false], [true, false], [true, true]]) {
    for (let seed = 1; seed <= perRole; seed++) results.push(...await randomSession(connectPageSaver, seed, nonSaver, confirming, false, stats));
  }
  vi.clearAllTimers(); vi.useRealTimers();
}, large ? 120000 : 10000);

test.each(['P1', 'P2', 'P4'] as const)('C5 acceptance randomized %s', property => {
  const failures = results.filter(result => result.property === property);
  // Bound diagnostics while preserving the full count and deterministic seed replay.
  expect({count: failures.length, first: failures.slice(0, 5)}).toEqual({count: 0, first: []});
});

test('C5 P4 ambiguous-order repair budget', () => {
  console.info('C5 original acceptance', {sessions: perRole * 3, ...stats});
  // Observed 367/5 order repairs; 653/8 departure duplicates (large/default).
  expect(stats.ambiguous).toBeLessThanOrEqual(large ? 400 : 6);
  expect(stats.departureDuplicates).toBeLessThanOrEqual(large ? 751 : 10);
  expect(stats.hiddenPayload).toBeLessThanOrEqual(large ? 2 : 5);
});
