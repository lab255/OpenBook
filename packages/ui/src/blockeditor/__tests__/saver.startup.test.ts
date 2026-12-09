import {stdout} from 'node:process';
import {afterEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {connectPageSaver} from '../saver';

const kinds = ['binary', 'legacy', 'json'] as const;
type Kind = typeof kinds[number];
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
function loaded(kind: Kind) {
  const seed = new Y.Doc(); seed.clientID = 1; seed.getText('t').insert(0, 'base');
  const bytes = Y.encodeStateAsUpdate(seed); seed.destroy();
  const doc = new Y.Doc(); Y.applyUpdate(doc, bytes);
  return {doc, initialSnapshot: kind === 'binary' ? bytes : kind === 'json' ? null : undefined, loadedSnapshot: Y.snapshot(doc)};
}
function bind(base: ReturnType<typeof loaded>) {
  const puts: Array<{at: number; text: string}> = [];
  let status = 'saved';
  const options = {...base, canWrite: true,
    save() { puts.push({at: Date.now(), text: base.doc.getText('t').toString()}); },
    onPending() { status = 'saving'; }, onPersisted() { status = 'saved'; },
  };
  const conn = connectPageSaver(base.doc, null, options);
  return {conn, puts, status: () => status};
}

test.each(kinds)('C5-STARTUP %s edit before first binding is saved without another action', async kind => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  const base = loaded(kind);
  base.doc.getText('t').insert(4, ' typed'); // Before the saver can subscribe.
  const h = bind(base);
  try {
    if(kind==='legacy')expect(h.status()).toBe('saving');
    await vi.advanceTimersByTimeAsync(600);
    expect(h.puts).toEqual([{at: 600, text: 'base typed'}]);
    expect(h.status()).toBe('saved');
  } finally { h.conn.disconnect(); base.doc.destroy(); }
});

test.each(kinds)('C5-STARTUP %s seed-only binding keeps zero connected PUTs', async kind => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  const base = loaded(kind), h = bind(base);
  try { await vi.advanceTimersByTimeAsync(16_000); expect(h.puts).toEqual([]); }
  finally { h.conn.disconnect(); base.doc.destroy(); }
});

test.each(kinds)('C5-STARTUP recovery probe: %s', async kind => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  for (const recovery of ['next-key', 'unmount', 'pagehide'] as const) {
    const base = loaded(kind); base.doc.getText('t').insert(4, ' typed'); const h = bind(base);
    try {
      await vi.advanceTimersByTimeAsync(16_000);
      const before = {puts: [...h.puts], status: h.status()};
      if (recovery === 'next-key') base.doc.getText('t').insert(10, '!');
      if (recovery === 'unmount') h.conn.disconnect();
      if (recovery === 'pagehide') window.dispatchEvent(new Event('pagehide'));
      await vi.advanceTimersByTimeAsync(1000);
      stdout.write('STARTUP_RECOVERY '+JSON.stringify({kind, recovery, before, after: {puts: h.puts, status: h.status()}})+'\n');
      if (recovery === 'next-key') expect(h.puts[h.puts.length-1]?.text).toBe('base typed!');
    } finally { h.conn.disconnect(); base.doc.destroy(); }
  }
});


test('C5-STARTUP legacy unmount before debounce flushes pre-bind typing', async () => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  const base=loaded('legacy');base.doc.getText('t').insert(4,' typed');const h=bind(base);
  try {
    expect(h.status()).toBe('saving');expect(h.puts).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);h.conn.disconnect();await vi.advanceTimersByTimeAsync(0);
    expect(h.puts).toEqual([{at:100,text:'base typed'}]);
  } finally { h.conn.disconnect();base.doc.destroy(); }
});
