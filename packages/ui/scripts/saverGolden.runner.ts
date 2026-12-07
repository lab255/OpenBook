import {writeFileSync} from 'node:fs';
import {expect, test, vi} from 'vitest';
import {paritySeeds, soloOutcome, retryDeadlineTranscript, deletionOutcome, jsonOpenCases, jsonOpenOutcome, loadCases, loadOutcome, rebindOutcome, type Connector} from '../src/blockeditor/__tests__/saver.acceptance.harness';

test('generate main saver transcripts from the temporary git source', async () => {
  const reference = process.env.OPENBOOK_SAVER_REFERENCE;
  expect(reference, 'run through scripts/generateSaverGolden.mjs').toBeTruthy();
  // A variable import avoids resolving the transient source in ordinary builds.
  const modulePath = '../src/blockeditor/.saver-main.generated.ts';
  const {connectPageSaver} = await import(modulePath) as {connectPageSaver: Connector};
  vi.useFakeTimers();
  try {
    const transcripts: Record<string, number[]> = {};
    const outcomes: Record<string, {disconnectAt: number; durable: boolean}> = {};
    for (const seed of paritySeeds) {
      const {puts, ...outcome} = await soloOutcome(connectPageSaver, seed);
      transcripts[seed] = puts;
      outcomes[seed] = outcome;
    }
    const jsonOpens = [];
    for (const scenario of jsonOpenCases) jsonOpens.push({scenario, ...await jsonOpenOutcome(connectPageSaver, scenario)});
    const loadPaths = [];
    for (const scenario of loadCases) loadPaths.push({scenario, puts: await loadOutcome(connectPageSaver, scenario)});
    const rebind = {early: await rebindOutcome(connectPageSaver, 'early'), binary: await rebindOutcome(connectPageSaver, 'binary'), debounce: await rebindOutcome(connectPageSaver, 'debounce'), reject: await rebindOutcome(connectPageSaver, 'reject'), overlap: await rebindOutcome(connectPageSaver, 'overlap')};
    const x4 = {deletionOnly: await deletionOutcome(connectPageSaver, false), laterInsert: await deletionOutcome(connectPageSaver, true)};
    const retryDeadline = await retryDeadlineTranscript(connectPageSaver);
    writeFileSync('src/blockeditor/__tests__/fixtures/saver-main-transcripts.json', JSON.stringify({reference, seeds: paritySeeds, transcripts, outcomes, retryDeadline, x4, jsonOpens, loadPaths, rebind}, null, 2) + '\n');
  } finally { vi.clearAllTimers(); vi.useRealTimers(); }
});
