import {expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {exploreSchedules, formatSchedule, type Pause} from '@book.dev/verify';
import type {PageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './dbCore';
import {PageStore} from './store';
import {ServerAuthoritativePersister, encodeServerBlockDoc} from './collabPersist';

const SETTLE_MS = 100;
const DEBOUNCE_MS = 1_000_000;
const TTL_MS = 1000;
const OUTER_LOCK = 'outer holds mutex';
const CHECKPOINT_QUERY = 'checkpoint before owning-store query';
const LOAD_QUERY = 'loadBase before owning-store query';
const noPause: Pause = async () => {};

const request = {actorScope: 'verify', key: 'c6', fingerprint: 'c6', method: 'PUT', normalizedTarget: '/pages/p'};
const abort = new Error('verification teardown cancels the outer transaction');
const bytes = (page: Awaited<ReturnType<PageStore['getPage']>>) => Buffer.from((page!.data.blockdoc as {update: string}).update, 'base64');
function doc() {
  const d = new Y.Doc();
  const b = new Y.Map<unknown>();
  b.set('id', 'op');
  b.set('type', 'paragraph');
  d.getArray('blocks').push([b]);
  return d;
}

// Real PGlite + PageStore + persister; pauses wrap the dependency boundary only.
// Cancel the outer transaction AFTER a deadlock has been recorded so teardown
// can release its mutex and close every database, without leaking stuck tasks.
type Context = {
  id: string;
  d: Y.Doc;
  cancel: () => void;
  cancelled: Promise<never>;
  hooks: {pause: Pause; cleaning: boolean};
  outer: Promise<void>;
  background: Promise<void>;
  persister: ServerAuthoritativePersister;
};

test.each(['checkpoint', 'loadBase', 'ttl'] as const)('KNOWN VIOLATION C6 %s waits on the enclosing PGlite transaction', async (path) => {
  const start = performance.now();
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db);
  await store.migrate();
  let count = 0;
  const r = await exploreSchedules({
    async setup() {
      count++;
      const d = doc();
      const empty = new Y.Doc();
      const emptySnapshot = encodeServerBlockDoc(empty);
      empty.destroy();
      const p = await store.upsertPage({name: `C6-${path}-${count}`, data: {editor: 'blocks', blockdoc: emptySnapshot} as unknown as PageSnapshot});
      let cancel!: () => void;
      const cancelled = new Promise<never>((_, reject) => { cancel = () => reject(abort); });
      // Attach a handler before teardown can cancel a scenario with no outer task.
      void cancelled.catch(() => {});
      const hooks = {pause: noPause, cleaning: false};
      const persister = new ServerAuthoritativePersister({
        debounceMs: DEBOUNCE_MS,
        ttlMs: path === 'ttl' ? TTL_MS : 0,
        loadBase: async id => {
          if (path === 'loadBase' && id === p.id && !hooks.cleaning) await hooks.pause(LOAD_QUERY);
          return bytes(await store.getPage(id));
        },
        saveDoc: async (id, snapshot, authors) => {
          if (path === 'checkpoint' && !hooks.cleaning) await hooks.pause(CHECKPOINT_QUERY);
          return store.saveServerDoc(id, snapshot, authors);
        },
      });
      const c = {id: p.id, d, cancel, cancelled, hooks, persister, outer: Promise.resolve(), background: Promise.resolve()};
      if (path !== 'loadBase') await c.persister.ingest(c.id, Y.encodeStateAsUpdate(d), 'writer');
      if (path === 'ttl') {
        const other = await store.upsertPage({name: `other-${count}`, data: {editor: 'blocks', blockdoc: emptySnapshot} as unknown as PageSnapshot});
        // Explicit forced precondition: seed the other page at time zero so
        // its real touched timestamp is 0, without accessing private fields.
        const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
        try {
          await c.persister.ingest(other.id, Y.encodeStateAsUpdate(d), 'writer');
        } finally {
          clock.mockRestore();
        }
      }
      return c;
    },
    tasks: [
      ...(path === 'ttl' ? [] : [async (c: Context, pause: Pause) => {
        c.hooks.pause = pause;
        if (path === 'checkpoint') c.background = c.persister.flushAll();
        else if (path === 'loadBase') c.background = c.persister.ingest(c.id, Y.encodeStateAsUpdate(c.d), 'writer');
        await c.background;
      }]),
      async (c, pause) => {
        c.outer = store.idempotentWrite({...request, key: `${path}-${count}`}, async tx => {
          const work = (async () => {
            await pause(OUTER_LOCK);
            await c.persister.withSnapshotWriteFence(c.id, () => tx.upsertPage({id: c.id, data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(c.d)} as unknown as PageSnapshot}), {intent: 'merge', snapshotUpdate: Y.encodeStateAsUpdate(c.d), subject: 'writer'});
            return {status: 200, body: null};
          })();
          return Promise.race([work, c.cancelled]);
        }).then(() => {}, error => {
          if (error !== abort) throw error;
        });
        await c.outer;
      },
    ],
    async teardown(c) {
      c.hooks.cleaning = true;
      c.cancel();
      await c.outer;
      await c.background;
      await c.persister.close();
      c.d.destroy();
    },
  }, {settleMs: SETTLE_MS, stopOnFailure: false, maxSchedules: 100});
  await store.close();
  expect(r.complete).toBe(true);
  for (const failure of r.failures) {
    expect(failure.kind).toBe('deadlock');
    const expectedBlocked = path === 'ttl'
      ? [{task: 0, after: OUTER_LOCK}]
      : [{task: 0, after: path === 'checkpoint' ? CHECKPOINT_QUERY : LOAD_QUERY}, {task: 1, after: OUTER_LOCK}];
    expect(failure.blocked, 'Only the intended lock cycle may count as the known violation').toEqual(expectedBlocked);
  }
  if (path === 'ttl') expect(r.schedules).toBe(1);
  if (path !== 'ttl') expect(r.failures.length).toBeLessThan(r.schedules);
  expect(r.failures.length, 'C6 disappeared: remove registry entry and replace with a no-deadlock guard').toBeGreaterThan(0);
  console.info(`C6 ${path}`, {schedules: r.schedules, deadlocks: r.failures.length, ms: performance.now() - start, trace: formatSchedule(r.failures[0]!.schedule)});
}, 60_000);

test('KNOWN VIOLATION C3 latent rollback after restore discards ingested operations (injected callback failure)', async () => {
  const store = new PageStore(await PgliteDb.create('memory://'));
  await store.migrate();
  const empty = new Y.Doc();
  const changed = doc();
  const page = await store.upsertPage({name: 'rollback', data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(empty)} as unknown as PageSnapshot});
  const persister = new ServerAuthoritativePersister({
    debounceMs: DEBOUNCE_MS,
    ttlMs: 0,
    loadBase: async id => bytes(await store.getPage(id)),
    saveDoc: (id, snapshot, authors) => store.saveServerDoc(id, snapshot, authors),
  });
  try {
    await persister.ingest(page.id, Y.encodeStateAsUpdate(changed), 'writer');
    await expect(store.idempotentWrite({...request, key: 'rollback'}, async tx => {
      await persister.withSnapshotWriteFence(page.id, () => tx.upsertPage({id: page.id, data: {editor: 'blocks', blockdoc: encodeServerBlockDoc(empty)} as unknown as PageSnapshot}), {intent: 'overwrite'});
      // Injection, not a route callback branch: production returns a value
      // here. Its latent counterparts are response-capture SQL or outer COMMIT failure.
      throw abort;
    })).rejects.toBe(abort);
    expect(persister.size(), 'C3 rollback loss fixed: remove registry row and assert recovery').toBe(0);
    await persister.close();
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, bytes(await store.getPage(page.id)));
    expect(fresh.getArray('blocks').length).toBe(0);
    expect(changed.getArray('blocks').length).toBe(1);
    fresh.destroy();
  } finally {
    await persister.close();
    await store.close();
    empty.destroy();
    changed.destroy();
  }
});
