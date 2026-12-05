import {expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {exploreSchedules, type Pause} from '@book.dev/verify';
import type {StoredPage} from '@book.dev/sdk';
import {ServerAuthoritativePersister, encodeServerBlockDoc, type ServerBlockDoc} from './collabPersist';

function operation(id: string) {
  const d = new Y.Doc(); const b = new Y.Map<unknown>(); b.set('id', id); b.set('type', 'paragraph');
  d.getArray('blocks').push([b]); return d;
}
function reload(snapshot: ServerBlockDoc): string[] {
  const d = new Y.Doc(); Y.applyUpdate(d, Buffer.from(snapshot.update, 'base64'));
  const ids = d.getArray<Y.Map<unknown>>('blocks').toArray().map(b => b.get('id') as string).sort();
  d.destroy(); return ids;
}
function harness(maxPages = 256) {
  const blank = new Y.Doc(); const empty = encodeServerBlockDoc(blank); blank.destroy();
  const durable = new Map<string, ServerBlockDoc>([['p', empty], ['q', empty]]);
  const c = {durable, empty, fail: false, pause: (async () => {}) as Pause, persister: null! as ServerAuthoritativePersister};
  c.persister = new ServerAuthoritativePersister({
    maxPages, ttlMs: 0, debounceMs: 1_000_000,
    loadBase: async id => Buffer.from(durable.get(id)!.update, 'base64'),
    saveDoc: async (id, snapshot) => {
      await c.pause('checkpoint store commit');
      if (c.fail) throw new Error('injected durable write failure');
      if (!durable.has(id)) return null;
      durable.set(id, snapshot); return {id} as StoredPage;
    },
  });
  return c;
}

test('C3/C4 two ingests and a stale fenced PUT converge after quiescence and reload', async () => {
  const start = performance.now();
  const r = await exploreSchedules({
    setup() {
      const c = harness();
      let fire: (() => void) | undefined;
      const native = globalThis.setTimeout;
      const timerSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
        if (ms === 1_000_000) { fire = fn; return native(() => {}, 1); }
        return native(fn, ms, ...args);
      }) as typeof setTimeout);
      return Object.assign(c, {timerSpy, fire: () => fire!()});
    },
    tasks: [
      async (c, pause) => {
        c.pause = pause;
        const a = operation('a'); await c.persister.ingest('p', Y.encodeStateAsUpdate(a), 'a'); a.destroy();
        await pause('debounce fire');
        c.fire();
        const entries = (c.persister as unknown as {docs: Map<string, {persistChain: Promise<void>}>}).docs;
        await entries.get('p')!.persistChain;
      },
      async (c, pause) => {
        const b = operation('b'); await c.persister.ingest('p', Y.encodeStateAsUpdate(b), 'b'); b.destroy();
        await pause('snapshot fence');
        await c.persister.withSnapshotWriteFence('p', async () => { c.durable.set('p', c.empty); }, {intent: 'merge', snapshotUpdate: Buffer.from(c.empty.update, 'base64'), subject: 'b'});
      },
    ],
    async check(c) {
      c.pause = async () => {};
      await c.persister.close();
      expect(reload(c.durable.get('p')!)).toEqual(['a', 'b']);
    },
    async teardown(c) { c.pause = async () => {}; await c.persister.close(); c.timerSpy.mockRestore(); },
  }, {stopOnFailure: false});
  expect(r.complete).toBe(true); expect(r.failures).toEqual([]);
  console.info('C3/C4 real 2 writers + merge', {schedules: r.schedules, ms: performance.now() - start});
});

test('KNOWN VIOLATION C3 close drops dirty acknowledged operations when checkpoint fails', async () => {
  const c = harness(); const d = operation('ack');
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await c.persister.ingest('p', Y.encodeStateAsUpdate(d), 'writer'); c.fail = true;
    await c.persister.close();
    expect(c.persister.size(), 'C3 fixed: remove registry row and assert retained/recovered edits').toBe(0);
    expect(reload(c.durable.get('p')!)).toEqual([]);
    expect(errors).toHaveBeenCalled();
  } finally { errors.mockRestore(); d.destroy(); }
});

test('KNOWN VIOLATION C3 eviction inside a clean frozen page loses the retained union', async () => {
  let lost = 0; let safe = 0; let lostInsideFence = 0; let lostAfterEviction = 0;
  const r = await exploreSchedules({
    async setup() {
      const c = Object.assign(harness(1), {insideFence: false, evictionInsideFence: false}); const d = operation('ack');
      await c.persister.ingest('p', Y.encodeStateAsUpdate(d), 'writer'); d.destroy();
      await c.persister.flushAll(); return c;
    },
    tasks: [
      async (c, pause) => c.persister.withSnapshotWriteFence('p', async () => {
        c.insideFence = true; c.durable.set('p', c.empty); await pause('stale write before merge'); c.insideFence = false;
      }, {intent: 'merge', snapshotUpdate: Buffer.from(c.empty.update, 'base64'), subject: 'writer'}),
      async c => { c.evictionInsideFence = c.insideFence; const d = operation('other'); await c.persister.ingest('q', Y.encodeStateAsUpdate(d), 'writer'); d.destroy(); },
    ],
    async check(c) {
      await c.persister.close();
      if (reload(c.durable.get('p')!).includes('ack')) safe++; else {
        lost++;
        if (c.evictionInsideFence) lostInsideFence++; else lostAfterEviction++;
      }
    },
    async teardown(c) { await c.persister.close(); },
  }, {stopOnFailure: false});
  expect(r.complete).toBe(true); expect(r.failures).toEqual([]);
  expect(lost, 'C3 eviction counterexample gone: update registry and enforce durability').toBeGreaterThan(0);
  expect(lostInsideFence, 'Frozen-entry eviction fixed: update C3-evict registry separately from cold PUT').toBeGreaterThan(0);
  expect(lostAfterEviction, 'Cold stale PUT fixed: update C3-evict registry separately from frozen eviction').toBeGreaterThan(0);
  expect(safe).toBeGreaterThan(0);
  console.info('C3 eviction + stale fence', {schedules: r.schedules, lost, safe, lostInsideFence, lostAfterEviction});
});

test('C4 a delete racing a checkpoint never recreates a page', async () => {
  const r = await exploreSchedules({
    async setup() {
      const c = harness(); const d = operation('ack');
      await c.persister.ingest('p', Y.encodeStateAsUpdate(d), 'writer'); d.destroy(); return c;
    },
    tasks: [
      async (c, pause) => { c.pause = pause; await c.persister.flushAll(); },
      async c => { c.durable.delete('p'); c.persister.forget('p'); },
    ],
    check: c => expect(c.durable.has('p')).toBe(false),
    async teardown(c) { c.pause = async () => {}; await c.persister.close(); },
  }, {stopOnFailure: false});
  expect(r.complete).toBe(true); expect(r.failures).toEqual([]);
  console.info('C4 delete', {schedules: r.schedules});
});

test('C4 two snapshot writers serialize and forget cannot release their freeze', async () => {
  const r = await exploreSchedules({
    setup: () => ({...harness(), active: 0}),
    tasks: [0, 1].map(() => async (c: ReturnType<typeof harness> & {active: number}, pause: Pause) => {
      await c.persister.withSnapshotWriteFence('p', async () => {
        c.active++; expect(c.active).toBe(1);
        const freezes = (c.persister as unknown as {frozen: Map<string, number>}).frozen;
        expect(freezes.get('p')).toBe(1);
        c.persister.forget('p'); expect(freezes.get('p')).toBe(1);
        await pause('inside snapshot');
        expect(c.active).toBe(1); expect(freezes.get('p')).toBe(1);
        c.durable.set('p', c.empty); c.active--;
      }, {intent: 'merge', snapshotUpdate: null, subject: 'writer'});
    }),
    async check(c) { expect(c.active).toBe(0); expect(reload(c.durable.get('p')!)).toEqual([]); },
    async teardown(c) { await c.persister.close(); },
  }, {stopOnFailure: false});
  expect(r.complete).toBe(true); expect(r.failures).toEqual([]);
  console.info('C4 freeze ownership', {schedules: r.schedules});
});

test('C4 overwrite waits for the pending checkpoint, then reload adopts the restore', async () => {
  const r = await exploreSchedules({
    async setup() {
      const c = harness(); const d = operation('pre-restore');
      await c.persister.ingest('p', Y.encodeStateAsUpdate(d), 'writer'); d.destroy(); return c;
    },
    tasks: [
      async (c, pause) => { c.pause = pause; await c.persister.flushAll(); },
      async c => c.persister.withSnapshotWriteFence('p', async () => { c.durable.set('p', c.empty); }, {intent: 'overwrite'}),
    ],
    async check(c) {
      c.pause = async () => {}; await c.persister.close();
      expect(reload(c.durable.get('p')!)).toEqual([]);
    },
    async teardown(c) { c.pause = async () => {}; await c.persister.close(); },
  }, {stopOnFailure: false});
  expect(r.complete).toBe(true); expect(r.failures).toEqual([]);
  console.info('C4 restore', {schedules: r.schedules});
});
