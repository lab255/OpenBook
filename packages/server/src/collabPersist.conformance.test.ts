import {expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {exploreSchedules, type Pause} from '@book.dev/verify';
import type {StoredPage} from '@book.dev/sdk';
import {ServerAuthoritativePersister, encodeServerBlockDoc, type ServerBlockDoc} from './collabPersist';

const DEBOUNCE_MS = 1_000_000;
const PRODUCTION_CAPACITY = 256;
const PRODUCTION_TTL_MS = 5 * 60_000;
const INITIAL_TIME = 10_000;
const noPause: Pause = async () => {};

function operation(id: string) {
  const doc = new Y.Doc();
  const block = new Y.Map<unknown>();
  block.set('id', id);
  block.set('type', 'paragraph');
  doc.getArray('blocks').push([block]);
  return doc;
}

function reload(snapshot: ServerBlockDoc): string[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(snapshot.update, 'base64'));
  const ids = doc.getArray<Y.Map<unknown>>('blocks').toArray().map(block => block.get('id') as string).sort();
  doc.destroy();
  return ids;
}

function harness({maxPages = PRODUCTION_CAPACITY, ttlMs = 0} = {}) {
  const blank = new Y.Doc();
  const empty = encodeServerBlockDoc(blank);
  blank.destroy();
  const durable = new Map<string, ServerBlockDoc>([['p', empty], ['q', empty]]);
  const hooks = {fail: false, pause: noPause};
  const persister = new ServerAuthoritativePersister({
    maxPages,
    ttlMs,
    debounceMs: DEBOUNCE_MS,
    loadBase: async id => Buffer.from(durable.get(id)!.update, 'base64'),
    saveDoc: async (id, snapshot) => {
      await hooks.pause('checkpoint store commit');
      if (hooks.fail) throw new Error('injected durable write failure');
      if (!durable.has(id)) return null;
      durable.set(id, snapshot);
      return {id} as StoredPage;
    },
  });
  return {durable, empty, hooks, persister};
}

async function ingest(persister: ServerAuthoritativePersister, page: string, op: string) {
  const doc = operation(op);
  try {
    await persister.ingest(page, Y.encodeStateAsUpdate(doc), 'writer');
  } finally {
    doc.destroy();
  }
}

function captureDebounce() {
  let fire: () => void = () => { throw new Error('debounce not armed'); };
  let armed = 0;
  const native = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms?: number, ...args: unknown[]) => {
    if (ms === DEBOUNCE_MS) {
      fire = callback;
      armed++;
      return native(() => {}, 0);
    }
    return native(callback, ms, ...args);
  }) as typeof setTimeout);
  return {fire: () => fire(), armed: () => armed, restore: () => spy.mockRestore()};
}

async function cleanup(context: ReturnType<typeof harness>) {
  context.hooks.pause = noPause;
  // Test resource cleanup only. Production shutdown calls flushAll(), not close().
  await context.persister.close();
}

test('C3/C4 two ingests and a stale fenced PUT converge after quiescence and reload', async () => {
  const result = await exploreSchedules({
    setup: () => ({...harness(), timer: captureDebounce()}),
    tasks: [
      async (context, pause) => {
        context.hooks.pause = pause;
        await ingest(context.persister, 'p', 'a');
        await pause('debounce fire');
        context.timer.fire();
        await context.persister.flushAll();
      },
      async (context, pause) => {
        await ingest(context.persister, 'p', 'b');
        await pause('snapshot fence');
        await context.persister.withSnapshotWriteFence('p', async () => {
          context.durable.set('p', context.empty);
        }, {intent: 'merge', snapshotUpdate: Buffer.from(context.empty.update, 'base64'), subject: 'b'});
      },
    ],
    async check(context) {
      context.hooks.pause = noPause;
      await context.persister.flushAll();
      expect(reload(context.durable.get('p')!)).toEqual(['a', 'b']);
    },
    async teardown(context) {
      await cleanup(context);
      context.timer.restore();
    },
  }, {stopOnFailure: false});
  expect(result.complete).toBe(true);
  expect(result.failures).toEqual([]);
  console.info('C3/C4 merge', {schedules: result.schedules});
});

test('C3 policy characterisation: failed flushAll followed by shutdown loses ingested edits', async () => {
  const context = harness();
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await ingest(context.persister, 'p', 'ingested');
    context.hooks.fail = true;
    // server.ts explicitly permits shutdown to proceed after a logged failure.
    await expect(context.persister.flushAll()).resolves.toBeUndefined();
    expect(context.persister.size()).toBe(1); // Still retained until process exit.
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('still has un-checkpointed edits'));
    // Simulated process exit/restart: reload ONLY durable state, with no live cache.
    expect(reload(context.durable.get('p')!)).toEqual([]);
  } finally {
    context.persister.forget('p'); // Dispose test cache after observing shutdown loss.
    await cleanup(context);
    errors.mockRestore();
  }
});

test.each(['lru', 'ttl'] as const)('KNOWN VIOLATION C3 frozen-entry %s maintenance drops the retained union', async kind => {
  let lost = 0;
  let retained = 0;
  const result = await exploreSchedules({
    async setup() {
      const clock = {now: INITIAL_TIME};
      const clockSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
      // Production capacity is 256. Capacity 1 is a deliberate bounded LRU probe.
      const context = harness({maxPages: kind === 'lru' ? 1 : PRODUCTION_CAPACITY, ttlMs: kind === 'ttl' ? PRODUCTION_TTL_MS : 0});
      await ingest(context.persister, 'p', 'ingested');
      await context.persister.flushAll();
      return {...context, clock, clockSpy, insideFence: false};
    },
    tasks: [
      async (context, pause) => context.persister.withSnapshotWriteFence('p', async () => {
        context.insideFence = true;
        context.durable.set('p', context.empty);
        // Target becomes idle past TTL while its snapshot writer is paused.
        context.clock.now += PRODUCTION_TTL_MS + 1;
        await pause('stale write before merge');
        context.insideFence = false;
      }, {intent: 'merge', snapshotUpdate: null, subject: 'writer'}),
      async (context, pause) => {
        await pause('maintenance during fence');
        // Cold-page stale PUT is intentionally excluded; separately characterised below.
        if (context.insideFence) await ingest(context.persister, 'q', 'other');
      },
    ],
    async check(context) {
      await context.persister.flushAll();
      if (reload(context.durable.get('p')!).includes('ingested')) retained++;
      else lost++;
    },
    async teardown(context) {
      await cleanup(context);
      context.clockSpy.mockRestore();
    },
  }, {stopOnFailure: false});
  expect(result.complete).toBe(true);
  expect(result.failures).toEqual([]);
  expect(lost, 'Frozen-entry gap gone: update C3 registry and enforce retention').toBeGreaterThan(0);
  expect(retained).toBeGreaterThan(0);
  console.info(`C3 frozen ${kind}`, {schedules: result.schedules, lost, retained});
});

test('W6 cold-page stale PUT retains checkpointed state in the revisioned store', async () => {
  const {PgliteDb} = await import('./db');
  const {PageStore} = await import('./store');
  const {emptyPageSnapshot} = await import('@book.dev/sdk');
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db); await store.migrate();
  const blank = new Y.Doc(), empty = encodeServerBlockDoc(blank); blank.destroy();
  const p = await store.upsertPage({name: 'p', data: {...emptyPageSnapshot(), blockdoc: empty}});
  const q = await store.upsertPage({name: 'q', data: {...emptyPageSnapshot(), blockdoc: empty}});
  const persister = new ServerAuthoritativePersister({
    maxPages: 1, ttlMs: 0, debounceMs: DEBOUNCE_MS,
    loadBase: async id => Buffer.from(((await store.getPage(id))!.data.blockdoc as ServerBlockDoc).update, 'base64'),
    saveDoc: (id, snapshot, authors) => store.saveServerDoc(id, snapshot, authors),
  });
  try {
    await ingest(persister, p.id, 'ingested');
    await persister.flushAll();
    await ingest(persister, q.id, 'other'); // Evict the checkpointed page, same capacity and scenario.
    await expect(persister.withSnapshotWriteFence(p.id, async () => { await store.upsertPage({...p, expectedRev:p.rev}); },
      {intent: 'merge', snapshotUpdate: null, subject: 'writer'})).rejects.toMatchObject({reason: 'foreign-history'}); // empty capture has no shared history
    await persister.flushAll();
    expect(reload((await new PageStore(db).getPage(p.id))!.data.blockdoc as ServerBlockDoc)).toEqual(['ingested']);
  } finally { await persister.close(); await db.close(); }
});

test('KNOWN VIOLATION W6-COLD-LEGACY revision-less foreign empty capture replaces an evicted checkpoint, with recoverable history', async () => {
  const {PgliteDb} = await import('./db');
  const {PageStore} = await import('./store');
  const {emptyPageSnapshot} = await import('@book.dev/sdk');
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db); await store.migrate();
  const blank = new Y.Doc(), empty = encodeServerBlockDoc(blank); blank.destroy();
  const p = await store.upsertPage({name: 'p', data: {...emptyPageSnapshot(), blockdoc: empty}});
  const q = await store.upsertPage({name: 'q', data: {...emptyPageSnapshot(), blockdoc: empty}});
  const persister = new ServerAuthoritativePersister({
    maxPages: 1, ttlMs: 0, debounceMs: DEBOUNCE_MS,
    loadBase: async id => Buffer.from(((await store.getPage(id))!.data.blockdoc as ServerBlockDoc).update, 'base64'),
    saveDoc: (id, snapshot, authors) => store.saveServerDoc(id, snapshot, authors),
  });
  try {
    await ingest(persister, p.id, 'ingested');
    await persister.flushAll();
    await ingest(persister, q.id, 'other'); // Evict the checkpointed page, same capacity and scenario.
    await persister.withSnapshotWriteFence(p.id, async () => { await store.upsertPage({...p}); },
      {intent: 'merge', snapshotUpdate: null, subject: 'writer'});
    await persister.flushAll();
    expect(reload((await new PageStore(db).getPage(p.id))!.data.blockdoc as ServerBlockDoc)).toEqual([]);
    const versions=await store.listPageVersions(p.id);
    const retained=await Promise.all(versions.map(v=>store.getPageVersion(p.id,v.id)));
    const checkpoint=retained.find(v=>v && reload(v.data.blockdoc as ServerBlockDoc).includes('ingested'));
    expect(checkpoint).toBeDefined();
    await store.upsertPage({...p,data:checkpoint!.data},undefined,{captureMode:'force'});
    expect(reload((await new PageStore(db).getPage(p.id))!.data.blockdoc as ServerBlockDoc)).toEqual(['ingested']);
  } finally { await persister.close(); await db.close(); }
});

test('R6 main parity W6-COLD-LEGACY has no recoverable checkpoint preimage', async () => {
  const {PgliteDb} = await import('./db');
  const {PageStore} = await import('virtual:revision-main-store');
  const {ServerAuthoritativePersister}=await import('virtual:revision-main-collabPersist');
  const {emptyPageSnapshot} = await import('@book.dev/sdk');
  const db = await PgliteDb.create('memory://');
  const store = new PageStore(db); await store.migrate();
  const blank = new Y.Doc(), empty = encodeServerBlockDoc(blank); blank.destroy();
  const p = await store.upsertPage({name: 'p', data: {...emptyPageSnapshot(), blockdoc: empty}});
  const q = await store.upsertPage({name: 'q', data: {...emptyPageSnapshot(), blockdoc: empty}});
  const persister = new ServerAuthoritativePersister({
    maxPages: 1, ttlMs: 0, debounceMs: DEBOUNCE_MS,
    loadBase: async id => Buffer.from(((await store.getPage(id))!.data.blockdoc as ServerBlockDoc).update, 'base64'),
    saveDoc: (id, snapshot, authors) => store.saveServerDoc(id, snapshot, authors),
  });
  try {
    await ingest(persister, p.id, 'ingested');
    await persister.flushAll();
    await ingest(persister, q.id, 'other'); // Evict the checkpointed page, same capacity and scenario.
    await persister.withSnapshotWriteFence(p.id, async () => { await store.upsertPage({...p}); },
      {intent: 'merge', snapshotUpdate: null, subject: 'writer'});
    await persister.flushAll();
    expect(reload((await new PageStore(db).getPage(p.id))!.data.blockdoc as ServerBlockDoc)).toEqual([]);
    const versions=await store.listPageVersions(p.id);
    const retained=await Promise.all(versions.map(v=>store.getPageVersion(p.id,v.id)));
    const checkpoint=retained.find(v=>v && reload(v.data.blockdoc as ServerBlockDoc).includes('ingested'));
    expect(checkpoint).toBeUndefined();
    expect(versions).toHaveLength(1);
    console.log(JSON.stringify({probe:'R6 W6-COLD-LEGACY preimage',variant:'main',recoverable:!!checkpoint,versions:versions.length}));
  } finally { await persister.close(); await db.close(); }
});

test('W6 mutation probe: the old cold-page replacement loses the checkpoint', async () => {
  const context = harness({maxPages: 1});
  try {
    await ingest(context.persister, 'p', 'ingested');
    await context.persister.flushAll();
    await ingest(context.persister, 'q', 'other'); // Evict already checkpointed p.
    await context.persister.withSnapshotWriteFence('p', async () => {
      context.durable.set('p', context.empty);
    }, {intent: 'merge', snapshotUpdate: null, subject: 'writer'});
    await context.persister.flushAll();
    expect(reload(context.durable.get('p')!)).toEqual([]);
    expect(() => expect(reload(context.durable.get('p')!)).toEqual(['ingested'])).toThrow();
  } finally {
    await cleanup(context);
  }
});

test('C4 a delete racing a checkpoint never recreates a page', async () => {
  const result = await exploreSchedules({
    async setup() {
      const context = harness();
      await ingest(context.persister, 'p', 'ingested');
      return context;
    },
    tasks: [
      async (context, pause) => {
        context.hooks.pause = pause;
        await context.persister.flushAll();
      },
      async context => {
        context.durable.delete('p');
        context.persister.forget('p');
      },
    ],
    check: context => expect(context.durable.has('p')).toBe(false),
    teardown: cleanup,
  }, {stopOnFailure: false});
  expect(result.complete).toBe(true);
  expect(result.failures).toEqual([]);
  console.info('C4 delete', {schedules: result.schedules});
});

test('C4 two snapshot writers serialize and forget cannot permit a new debounce', async () => {
  const result = await exploreSchedules({
    setup: () => ({...harness(), active: 0, timer: captureDebounce()}),
    tasks: [0, 1].map(() => async (context: ReturnType<typeof harness> & {active: number; timer: ReturnType<typeof captureDebounce>}, pause: Pause) => {
      await context.persister.withSnapshotWriteFence('p', async () => {
        context.active++;
        expect(context.active).toBe(1);
        const armedBefore = context.timer.armed();
        context.persister.forget('p');
        await ingest(context.persister, 'p', 'during-fence');
        expect(context.timer.armed()).toBe(armedBefore);
        await pause('inside snapshot');
        expect(context.active).toBe(1);
        expect(context.timer.armed()).toBe(armedBefore);
        context.durable.set('p', context.empty);
        context.active--;
      }, {intent: 'merge', snapshotUpdate: null, subject: 'writer'});
    }),
    check: context => expect(context.active).toBe(0),
    async teardown(context) {
      await cleanup(context);
      context.timer.restore();
    },
  }, {stopOnFailure: false});
  expect(result.complete).toBe(true);
  expect(result.failures).toEqual([]);
  console.info('C4 freeze ownership', {schedules: result.schedules});
});

test('C4 overwrite waits for the pending checkpoint, then reload adopts the restore', async () => {
  const result = await exploreSchedules({
    async setup() {
      const context = harness();
      await ingest(context.persister, 'p', 'pre-restore');
      return context;
    },
    tasks: [
      async (context, pause) => {
        context.hooks.pause = pause;
        await context.persister.flushAll();
      },
      async context => context.persister.withSnapshotWriteFence('p', async () => {
        context.durable.set('p', context.empty);
      }, {intent: 'overwrite'}),
    ],
    async check(context) {
      context.hooks.pause = noPause;
      await context.persister.flushAll();
      expect(reload(context.durable.get('p')!)).toEqual([]);
    },
    teardown: cleanup,
  }, {stopOnFailure: false});
  expect(result.complete).toBe(true);
  expect(result.failures).toEqual([]);
  console.info('C4 restore', {schedules: result.schedules});
});
