import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {exploreSchedules, formatSchedule, type Pause} from '@book.dev/verify';
import type {PageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './dbCore';
import {PageStore} from './store';
import {ServerAuthoritativePersister, encodeServerBlockDoc} from './collabPersist';

const request = {actorScope: 'verify', key: 'c6', fingerprint: 'c6', method: 'PUT', normalizedTarget: '/pages/p'};
const abort = new Error('verification teardown cancels the outer transaction');
const bytes = (page: Awaited<ReturnType<PageStore['getPage']>>) => Buffer.from((page!.data.blockdoc as {update: string}).update, 'base64');
function doc() {
  const d = new Y.Doc();
  const b = new Y.Map<unknown>(); b.set('id', 'op'); b.set('type', 'paragraph');
  d.getArray('blocks').push([b]);
  return d;
}

// Real PGlite + PageStore + persister; pauses wrap the dependency boundary only.
// Cancel the outer transaction AFTER a deadlock has been recorded so teardown
// can release its mutex and close every database, without leaking stuck tasks.
test.each(['checkpoint', 'loadBase', 'ttl'] as const)('KNOWN VIOLATION C6 %s waits on the enclosing PGlite transaction', async (path) => {
  const start = performance.now();
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db); await store.migrate();
  let count = 0;
  const r = await exploreSchedules({
    async setup() {
      count++;
      const d = doc();
      const p = await store.upsertPage({name: `C6-${path}-${count}`, data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(new Y.Doc())} as unknown as PageSnapshot});
      let cancel!: () => void;
      const cancelled = new Promise<never>((_, reject) => { cancel = () => reject(abort); });
      // Attach a handler before teardown can cancel a scenario with no outer task.
      void cancelled.catch(() => {});
      const c = {id: p.id, d, cancel, cancelled, pause: (async () => {}) as Pause, cleaning: false, outer: Promise.resolve(), background: Promise.resolve(), persister: null! as ServerAuthoritativePersister};
      c.persister = new ServerAuthoritativePersister({
        debounceMs: 1_000_000, ttlMs: path === 'ttl' ? 1000 : 0,
        loadBase: async id => {
          if (path === 'loadBase' && id === c.id && !c.cleaning) await c.pause('loadBase before owning-store query');
          return bytes(await store.getPage(id));
        },
        saveDoc: async (id, snapshot, authors) => {
          if (path === 'checkpoint' && !c.cleaning) await c.pause('checkpoint before owning-store query');
          return store.saveServerDoc(id, snapshot, authors);
        },
      });
      if (path !== 'loadBase') await c.persister.ingest(c.id, Y.encodeStateAsUpdate(d), 'writer');
      if (path === 'ttl') {
        const other = await store.upsertPage({name: `other-${count}`, data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(new Y.Doc())} as unknown as PageSnapshot});
        await c.persister.ingest(other.id, Y.encodeStateAsUpdate(d), 'writer');
        // Deterministic timer boundary: expire only the OTHER dirty page.
        const internals = c.persister as unknown as {docs: Map<string, {touched: number}>};
        internals.docs.get(other.id)!.touched = 0;
      }
      return c;
    },
    tasks: [
      async (c, pause) => {
        c.pause = pause;
        if (path === 'checkpoint') c.background = c.persister.flushAll();
        else if (path === 'loadBase') c.background = c.persister.ingest(c.id, Y.encodeStateAsUpdate(c.d), 'writer');
        await c.background;
      },
      async (c, pause) => {
        c.outer = store.idempotentWrite({...request, key: `${path}-${count}`}, async tx => {
          const work = (async () => {
            await pause('outer holds mutex');
            await c.persister.withSnapshotWriteFence(c.id, () => tx.upsertPage({id: c.id, data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(c.d)} as unknown as PageSnapshot}), {intent: 'merge', snapshotUpdate: Y.encodeStateAsUpdate(c.d), subject: 'writer'});
            return {status: 200, body: null};
          })();
          return Promise.race([work, c.cancelled]);
        }).then(() => {}, e => { if (e !== abort) throw e; });
        await c.outer;
      },
    ],
    async teardown(c) {
      c.cleaning = true; c.cancel(); await c.outer; await c.background;
      await c.persister.close(); c.d.destroy();
    },
  }, {settleMs: 20, stopOnFailure: false, maxSchedules: 100});
  await store.close();
  expect(r.complete).toBe(true);
  expect(r.failures.every(f => f.kind === 'deadlock')).toBe(true);
  if (path !== 'ttl') expect(r.failures.length).toBeLessThan(r.schedules);
  expect(r.failures.length, 'C6 disappeared: remove registry entry and replace with a no-deadlock guard').toBeGreaterThan(0);
  console.info(`C6 ${path}`, {schedules: r.schedules, deadlocks: r.failures.length, ms: performance.now() - start, trace: formatSchedule(r.failures[0]!.schedule)});
}, 60_000);

test('KNOWN VIOLATION C3 restore fence drops pending operations even when the outer transaction rolls back', async () => {
  const store = new PageStore(await PgliteDb.create('memory://')); await store.migrate();
  const empty = new Y.Doc(); const changed = doc();
  const page = await store.upsertPage({name: 'rollback', data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(empty)} as unknown as PageSnapshot});
  const persister = new ServerAuthoritativePersister({
    debounceMs: 1_000_000, ttlMs: 0,
    loadBase: async id => bytes(await store.getPage(id)),
    saveDoc: (id, snapshot, authors) => store.saveServerDoc(id, snapshot, authors),
  });
  try {
    await persister.ingest(page.id, Y.encodeStateAsUpdate(changed), 'writer');
    await expect(store.idempotentWrite({...request, key: 'rollback'}, async tx => {
      await persister.withSnapshotWriteFence(page.id, () => tx.upsertPage({id: page.id, data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(empty)} as unknown as PageSnapshot}), {intent: 'overwrite'});
      throw abort;
    })).rejects.toBe(abort);
    expect(persister.size(), 'C3 rollback loss fixed: remove registry row and assert recovery').toBe(0);
    await persister.close();
    const fresh = new Y.Doc(); Y.applyUpdate(fresh, bytes(await store.getPage(page.id)));
    expect(fresh.getArray('blocks').length).toBe(0);
    expect(changed.getArray('blocks').length).toBe(1);
    fresh.destroy();
  } finally { await persister.close(); await store.close(); empty.destroy(); changed.destroy(); }
});
