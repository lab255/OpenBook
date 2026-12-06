import * as Y from 'yjs';
import {afterEach, beforeAll, expect, test, vi} from 'vitest';
import {connectPageSaver} from '../saver';
import {covers, harness, paritySeeds, randomSession, sameState, soloTranscript, soloOutcome, retryDeadlineTranscript, type Violation} from './saver.acceptance.harness';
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

test.each([false, true])('C5 acceptance X2: mid-flight relayed work stays ordinary (non-saver=%s)', async nonSaver => {
  begin();
  const h = await harness(connectPageSaver, nonSaver);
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
    expect.soft(h.puts.length, 'X2 a peer-only unsaved edit does not become our repair').toBe(1);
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

test('C5 acceptance P3: solo PUT times equal the committed main transcript', async () => {
  begin();
  const actual: Record<string, number[]> = {};
  for (const seed of paritySeeds) actual[seed] = await soloTranscript(connectPageSaver, seed);
  expect(actual).toEqual(golden.transcripts);
});

test('C5 acceptance P1: solo seed 9 must retain the edit main loses during departure', async () => {
  begin();
  expect(golden.outcomes['9'].durable).toBe(false);
  expect((await soloOutcome(connectPageSaver, 9)).durable).toBe(true);
});

test('C5 acceptance P2/P3: rejection cannot postpone an ordinary edit deadline', async () => {
  begin();
  expect(golden.retryDeadline).toEqual([600, 1700]);
  // Tightening this to satisfy P2 necessarily departs from the main transcript.
  expect(await retryDeadlineTranscript(connectPageSaver)).toEqual([600, 1500]);
});

test('KNOWN VIOLATION C5-X4: deletion-only non-saver has no connected backstop', async () => {
  begin();
  const h = await harness(connectPageSaver, true);
  h.peerCommit();
  h.delete();
  h.awareness.setLocalStateField('cursor', {anchor: 0});
  await h.tick(60000);
  expect(h.puts).toHaveLength(0);
  expect(sameState(h.doc, h.durable)).toBe(false);
  h.disconnect(); await h.tick(0);
  expect(sameState(h.doc, h.durable)).toBe(true); // the retained teardown repair
  h.destroy();
});

test('KNOWN VIOLATION C5-X4: vector confirms later insert despite dropped deletion', async () => {
  begin();
  const h = await harness(connectPageSaver, true);
  h.peerCommit();
  h.delete();
  let insertion!: Uint8Array;
  const capture = (update: Uint8Array) => { insertion = update; };
  h.doc.on('update', capture);
  h.edit();
  h.doc.off('update', capture);
  const peer = new Y.Doc();
  Y.applyUpdate(peer, h.initial);
  Y.applyUpdate(peer, insertion); // relay lost the preceding deletion
  h.peerSnapshot(Y.encodeStateAsUpdate(peer)); // vector only, no full snapshot event
  await h.tick(60000);
  h.disconnect(); await h.tick(0);
  expect(h.puts).toHaveLength(0);
  expect(sameState(h.doc, h.durable)).toBe(false);
  peer.destroy(); h.destroy();
});

const large = (globalThis as {process?: {env: Record<string, string | undefined>}}).process?.env.OPENBOOK_VERIFY_LARGE === '1';
const perRole = large ? 2000 : 32;
let results: Violation[];
beforeAll(async () => {
  begin();
  results = [];
  for (const [nonSaver, confirming] of [[false, false], [true, false], [true, true]]) {
    for (let seed = 1; seed <= perRole; seed++) results.push(...await randomSession(connectPageSaver, seed, nonSaver, confirming));
  }
  vi.clearAllTimers(); vi.useRealTimers();
}, large ? 120000 : 10000);

test.each(['P1', 'P2', 'P4'] as const)('C5 acceptance randomized %s', property => {
  const failures = results.filter(result => result.property === property);
  // Bound diagnostics while preserving the full count and deterministic seed replay.
  expect({count: failures.length, first: failures.slice(0, 5)}).toEqual({count: 0, first: []});
});
