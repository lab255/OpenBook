import {afterEach, expect, test, vi} from 'vitest';
import {connectPageSaver} from '../saver';
import {harness, sameState} from './saver.acceptance.harness';
afterEach(() => {vi.clearAllTimers(); vi.useRealTimers();});
const begin = () => {vi.useFakeTimers(); vi.setSystemTime(0);};
for (const scenario of ['in flight', 'repair pending', 'repair backoff', 'held peer'] as const) {
  test(`trash acceptance: ${scenario}, restore saves every held edit`, async () => {
    begin(); const h = await harness(connectPageSaver, scenario === 'held peer');
    try {
      if (scenario === 'held peer') {h.relay(); h.trashed = true; await h.tick(8000);}
      else if (scenario === 'in flight') {
        h.latency = 1000; h.edit('before'); await h.tick(600); h.trashed = true; h.edit('during'); await h.tick(1000); h.latency = 0;
      } else {
        h.edit('durable'); await h.tick(600); h.overwrite();
        if (scenario === 'repair backoff') {h.rejectNext = true; await h.tick(600);}
        h.trashed = true; await h.tick(scenario === 'repair backoff' ? 1200 : 600);
      }
      const refusedAt = Date.now(), count = h.puts.length;
      expect(h.puts[h.puts.length - 1]?.rejected).toBe(refusedAt);
      await h.tick(30000);
      expect(h.puts).toHaveLength(count); // No ordinary/repair/seed retry cadence.
      h.edit('suspended');
      for (let i = 0; i < 10; i++) h.connection.resume?.();
      await h.tick(29999); expect(h.puts).toHaveLength(count);
      h.trashed = false; await h.tick(1);
      expect(h.puts).toHaveLength(count + 1);
      expect(sameState(h.doc, h.durable)).toBe(true);
      expect(h.pending).toBe(false);
      h.disconnect(); const departedAt = Date.now(); await h.tick(120000);
      expect(h.puts.every(put => put.at <= departedAt)).toBe(true);
    } finally {h.disconnect(); h.destroy();}
  });
}
test('suspended departure starts exactly one final attempt now, never after its response', async () => {
  begin(); const h = await harness(connectPageSaver);
  try {
    h.trashed = true; h.edit('retained'); await h.tick(600);
    h.edit('departing'); const count = h.puts.length;
    h.trashed = false; h.latency = 5000;
    h.disconnect(); const at = Date.now(); await h.tick(0);
    expect(h.puts).toHaveLength(count + 1);
    expect(h.puts[h.puts.length - 1]?.at).toBe(at);
    await h.tick(120000);
    expect(h.puts).toHaveLength(count + 1);
    expect(sameState(h.doc, h.durable)).toBe(true);
  } finally {h.disconnect(); h.destroy();}
});

test('successful same-epoch teardown clears suspension across an effect rebind', async () => {
  begin(); const h = await harness(connectPageSaver);
  try {
    h.trashed = true; h.edit('before'); await h.tick(600);
    h.trashed = false; h.rebind(); await h.tick(0);
    const count = h.puts.length;
    h.edit('after rebind'); await h.tick(600);
    expect(h.puts).toHaveLength(count + 1);
    expect(sameState(h.doc, h.durable)).toBe(true);
  } finally {h.disconnect(); h.destroy();}
});

test('suspended dirty saver probes every minute without edits or restore events, then stops when clean', async () => {
  begin(); const h = await harness(connectPageSaver);
  try {
    h.trashed = true; h.edit('unsaved'); await h.tick(600);
    const first = h.puts.length;
    for (let minute = 1; minute <= 3; minute++) {
      await h.tick(59999); expect(h.puts).toHaveLength(first + minute - 1);
      await h.tick(1); expect(h.puts).toHaveLength(first + minute);
    }
    h.trashed = false; await h.tick(60000);
    expect(sameState(h.doc, h.durable)).toBe(true);
    const clean = h.puts.length;
    await h.tick(600000); expect(h.puts).toHaveLength(clean);
  } finally {h.disconnect(); h.destroy();}
});

test('suspended rebind arms one probe and departure cancels the recurring probe', async () => {
  begin(); const h = await harness(connectPageSaver);
  try {
    h.trashed = true; h.edit('unsaved'); await h.tick(600);
    h.rebind(); await h.tick(0); // Refused departing attempt; new binding must own the timer.
    const count = h.puts.length;
    await h.tick(60000); expect(h.puts).toHaveLength(count + 1);
    h.disconnect(); await h.tick(0);
    const departed = h.puts.length;
    expect(departed).toBe(count + 2); // exactly one immediate teardown attempt
    await h.tick(600000); expect(h.puts).toHaveLength(departed);
  } finally {h.disconnect(); h.destroy();}
});

for (const repair of [false, true]) test(`a restored page's failed probe resumes ordinary retries, repair=${repair}`, async () => {
  begin();
  let status = 'saved';
  const h = await harness((doc, awareness, options) => connectPageSaver(doc, awareness, {...options,
    onPending() {status = 'saving'; options.onPending?.();},
    onPersisted() {status = 'saved'; options.onPersisted?.();},
    onTrashed() {status = 'trashed'; options.onTrashed?.();},
  }));
  try {
    if (repair) {h.edit('durable'); await h.tick(600); h.overwrite();}
    else h.edit('unsaved');
    h.trashed = true; await h.tick(600);
    expect(status).toBe('trashed');
    const count = h.puts.length;
    h.trashed = false; h.rejectNext = true;
    await h.tick(60000);
    expect(h.puts).toHaveLength(count + 1);
    expect(h.puts[h.puts.length - 1]?.rejected).toBe(Date.now());
    expect(status).toBe('saving'); // Connectivity failure cannot assert trash state.
    const retryMs = repair ? 1200 : 600; // Main's unchanged retry/backoff policy.
    await h.tick(retryMs - 1); expect(h.puts).toHaveLength(count + 1);
    await h.tick(1); expect(h.puts).toHaveLength(count + 2);
    expect(sameState(h.doc, h.durable)).toBe(true);
    expect(status).toBe('saved');
    await h.tick(120000); expect(h.puts).toHaveLength(count + 2);
  } finally {h.disconnect(); h.destroy();}
});
