import {expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {exploreSchedules} from '@book.dev/verify';
import {connectPageSaver} from '../saver';

// Only saver debounce timers are virtual: the schedule explorer needs real timers
// to distinguish blocked tasks. Capture the callbacks instead of faking the clock.
test('KNOWN VIOLATION C5 concurrent stale PUT survives confirmation and disconnect (reload)', async () => {
  const start = performance.now();
  let lost = 0;
  let safe = 0;
  let witness: string[] | undefined;
  const r = await exploreSchedules({
    setup() {
      const docs = [new Y.Doc(), new Y.Doc()];
      const awareness = docs.map(d => new Awareness(d));
      const timers: Array<() => void> = [];
      const native = globalThis.setTimeout;
      const timerSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
        if (ms === 123456) { timers.push(fn); return native(() => {}, 1); }
        return native(fn, ms, ...args);
      }) as typeof setTimeout);
      const c = {events: [] as string[], docs, awareness, timers, timerSpy, durable: Y.encodeStateAsUpdate(docs[0]), saves: 0, connections: [] as ReturnType<typeof connectPageSaver>[]};
      // Disagreeing awareness views: both clients see only themselves in separate awareness maps. Client 1 represents an overlapping stale REST
      // writer; no relay delivery is assumed during this bounded network partition.
      c.connections = docs.map((doc, i) => connectPageSaver(doc, awareness[i], {canWrite: true, debounceMs: 123456, save: () => {
        c.durable = Y.encodeStateAsUpdate(doc); c.saves++; c.events.push('save');
      }}));
      return c;
    },
    tasks: [
      async (c, pause) => {
        c.docs[0].transact(() => c.docs[0].getMap('ops').set('ack', true), 'local');
        await pause('debounce');
        c.timers.shift()!();
        // Let the real save/confirmation/finally chain settle before yielding.
        for (let i = 0; i < 12; i++) await Promise.resolve();
        await pause('confirmed');
      },
      async (c, pause) => {
        const stale = Y.encodeStateAsUpdate(c.docs[1]); c.events.push('REST capture');
        await pause('stale PUT commit');
        c.durable = stale; c.events.push('REST commit');
        for (const doc of c.docs) Y.applyUpdate(doc, stale, 'server');
      },
    ],
    async check(c) {
      c.connections.forEach(s => s.disconnect());
      for (let i = 0; i < 12; i++) await Promise.resolve();
      const reload = new Y.Doc();
      Y.applyUpdate(reload, c.durable);
      expect(c.docs[0].getMap('ops').has('ack')).toBe(true);
      expect(c.saves).toBe(1); // No final save repairs the stale PUT.
      if (reload.getMap('ops').has('ack')) safe++; else { lost++; witness ??= c.events; }
      reload.destroy();
    },
    teardown(c) { c.connections.forEach(s => s.disconnect()); c.awareness.forEach(a => a.destroy()); c.docs.forEach(d => d.destroy()); c.timerSpy.mockRestore(); },
  }, {stopOnFailure: false});
  expect(r.complete).toBe(true);
  expect(r.failures).toEqual([]);
  expect(lost, 'C5 disappeared: remove registry row and turn this into a durability guard').toBeGreaterThan(0);
  expect(safe).toBeGreaterThan(0); // Ordering mutation: stale PUT before save is safe.
  // Schedule counts and both outcomes make the explored boundary explicit.

  console.info('C5 real saver', {schedules: r.schedules, lost, safe, ms: performance.now() - start, witness});
});
