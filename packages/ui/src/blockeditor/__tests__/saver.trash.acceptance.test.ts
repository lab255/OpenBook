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
