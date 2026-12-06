import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {exploreSchedules, type Pause} from '@book.dev/verify';
import {connectPageSaver} from '../saver';

// schedule() reads Date.now twice. Wall-clock drift could turn the intercepted
// 123456 ms delay into 123455 ms, accidentally arming a two-minute real timer.
// This schedule harness tests ordering, not elapsed time; freeze only its clock
// and retain explicit event-loop-turn barriers for timer/promise ordering.
beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(0); });
afterEach(() => { vi.restoreAllMocks(); });
const DEBOUNCE_MS = 123_456;
const noPause: Pause = async () => {};
const nextEventLoopTurn = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function completion() {
  let finish = () => {};
  const promise = new Promise<void>(resolve => { finish = resolve; });
  return {promise, finish};
}

function partitionedClients(count = 2) {
  const docs = Array.from({length: count}, () => new Y.Doc());
  const awareness = docs.map(doc => new Awareness(doc));
  const clients = docs.map((doc, id) => ({
    doc,
    id,
    pause: noPause,
    armed: false,
    written: false,
    confirmed: completion(),
    fire: (): void => { throw new Error('debounce not armed'); },
  }));
  const nativeTimeout = globalThis.setTimeout;
  const timerSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms?: number, ...args: unknown[]) => {
    const client = clients.find(candidate => ms === DEBOUNCE_MS + candidate.id);
    if (client && !client.armed) {
      client.armed = true;
      client.fire = callback;
      return nativeTimeout(() => {}, 0);
    }
    return nativeTimeout(callback, client ? 0 : ms, ...args);
  }) as typeof setTimeout);
  const store = {snapshot: Y.encodeStateAsUpdate(docs[0]), saves: 0};
  const connections = clients.map(client => connectPageSaver(client.doc, awareness[client.id], {
    canWrite: true,
    debounceMs: DEBOUNCE_MS + client.id,
    onPersisted: client.confirmed.finish,
    async save() {
      const snapshot = Y.encodeStateAsUpdate(client.doc);
      if (!client.written) {
        client.written = true;
        await client.pause('snapshot captured; commit PUT');
      }
      store.snapshot = snapshot;
      store.saves++;
      // Whole-page notifications arrive, but partitioned relay/awareness does
      // not. Every full snapshot is checked even when its merge emits no update.
      docs.forEach((doc, id) => {
        if (id === client.id) return; // HTTP response may suppress the writer's SSE echo
        Y.applyUpdate(doc, snapshot, 'server');
        connections[id].observeServerSnapshot(snapshot);
      });
    },
  }));
  return {clients, docs, awareness, connections, store, timerSpy};
}

// Partitioned awareness/relay: each real saver sees only its own writer. This
// checks repair after W6 last-writer-wins PUT, not election agreement.
test.each([2])('C5 %i savers repair a later stale whole-snapshot overwrite (W6, reload)', async count => {
  const started = performance.now();
  let lost = 0;
  let retained = 0;
  let maxSaves = 0;
  const result = await exploreSchedules({
    setup: () => partitionedClients(count),
    tasks: Array.from({length: count}, (_, id) => id).map(id => async (context: ReturnType<typeof partitionedClients>, pause: Pause) => {
      const client = context.clients[id];
      client.pause = pause;
      client.doc.transact(() => client.doc.getMap('ops').set(`edit-${id}`, true), 'local');
      await pause('debounce');
      client.fire();
      await client.confirmed.promise;
    }),
    async check(context) {
      await nextEventLoopTurn();
      const saves = context.store.saves;
      maxSaves = Math.max(maxSaves, saves);
      await nextEventLoopTurn();
      expect(context.store.saves).toBe(saves);
      expect(saves).toBeLessThanOrEqual(2 * count);
      context.connections.forEach(connection => connection.disconnect());
      await nextEventLoopTurn();
      expect(context.store.saves).toBe(saves);
      for (const client of context.clients) {
        expect(client.doc.getMap('ops').has(`edit-${client.id}`)).toBe(true);
      }
      const reloaded = new Y.Doc();
      Y.applyUpdate(reloaded, context.store.snapshot);
      if (reloaded.getMap('ops').size === count) retained++;
      else lost++;
      reloaded.destroy();
    },
    teardown(context) {
      context.connections.forEach(connection => connection.disconnect());
      context.awareness.forEach(awareness => awareness.destroy());
      context.docs.forEach(doc => doc.destroy());
      context.timerSpy.mockRestore();
    },
  }, {stopOnFailure: false});
  expect(result.complete).toBe(true);
  expect(result.schedules).toBe(20);
  expect(result.failures).toEqual([]);
  expect(lost, 'Every final durable snapshot must retain both edits').toBe(0);
  expect(retained).toBeGreaterThan(0);
  console.info('C5 partitioned writers', {schedules: result.schedules, lost, retained, maxSaves, ms: performance.now() - started});
}, 30_000);

// All three capture concurrently before any commit. Exercise all six commit orders;
// repair writes run through the real debounce and must settle without user edits.
test.each([[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]])(
  'C5 three concurrent savers quiesce after commit order %j/%j/%j', async (...order) => {
    const context = partitionedClients(3);
    const gates = context.clients.map(() => completion());
    const captures = context.clients.map(() => completion());
    try {
      context.clients.forEach((client, id) => {
        client.pause = async () => {
          captures[id].finish();
          await gates[id].promise;
        };
        client.doc.getMap('ops').set(`edit-${id}`, true);
        client.fire();
      });
      await Promise.all(captures.map(capture => capture.promise));
      for (const id of order) {
        gates[id].finish();
        await nextEventLoopTurn();
      }
      await Promise.all(context.clients.map(client => client.confirmed.promise));
      // Let all repair debounce callbacks and promises settle, then prove quiescence.
      await nextEventLoopTurn();
      await nextEventLoopTurn();
      const saves = context.store.saves;
      expect(saves).toBeLessThanOrEqual(6);
      await nextEventLoopTurn();
      context.connections.forEach(connection => connection.disconnect());
      await nextEventLoopTurn();
      expect(context.store.saves).toBe(saves);
      const reload = new Y.Doc();
      Y.applyUpdate(reload, context.store.snapshot);
      expect(reload.getMap('ops').size).toBe(3);
      reload.destroy();
      console.info('C5 three-client PUT bound', {order, saves});
    } finally {
      gates.forEach(gate => gate.finish());
      context.connections.forEach(connection => connection.disconnect());
      context.awareness.forEach(awareness => awareness.destroy());
      context.docs.forEach(doc => doc.destroy());
      context.timerSpy.mockRestore();
    }
  },
);

// A bounded second slice starts after the two initial stale captures have both
// committed. EVERY PUT (repair and teardown included) has a capture/commit gate.
// Keeping this prefix fixed lets us exhaust repair interleavings without replacing
// or truncating the original 20 initial-write schedules above.
async function gatedRepairs() {
  const docs = [new Y.Doc(), new Y.Doc()];
  const live = [true, true];
  const captures = docs.map(() => Array.from({length: 4}, completion));
  const puts: {commit: () => void; done: Promise<void>}[][] = [[], []];
  const trace: string[] = [];
  let durable = Y.encodeStateAsUpdate(docs[0]);
  let disposed = false;
  const connections = docs.map((doc, id) => connectPageSaver(doc, null, {
    canWrite: true, debounceMs: 1,
    async save() {
      const index = puts[id].length;
      if (index >= 4) throw new Error('bounded repair harness exceeded four captures per client');
      const snapshot = Y.encodeStateAsUpdate(doc);
      const gate = completion();
      const done = completion();
      puts[id].push({commit: gate.finish, done: done.promise});
      captures[id][index].finish();
      if (!disposed) await gate.promise;
      durable = snapshot;
      trace.push(`${id}.${index}`);
      docs.forEach((peer, other) => {
        if (other === id || !live[other]) return;
        Y.applyUpdate(peer, snapshot, 'server');
        connections[other].observeServerSnapshot(snapshot);
      });
      done.finish();
    },
  }));
  docs[0].getMap('ops').set('a', true);
  docs[1].getMap('ops').set('b', true);
  await Promise.all(captures.map(client => client[0].promise));
  puts[0][0].commit();
  puts[1][0].commit();
  await Promise.all(captures.map(client => client[1].promise));
  const peerFinished = completion();
  return {docs, live, captures, puts, trace, connections, peerFinished,
    snapshot: () => durable,
    async cleanup() {
      disposed = true;
      live.fill(false);
      connections.forEach(connection => connection.disconnect());
      puts.flat().forEach(put => put.commit());
      await nextEventLoopTurn();
      docs.forEach(doc => doc.destroy());
    },
  };
}

test('C5 explores repair PUTs interleaved with the R1 late edit and teardown', async () => {
  let r1Orders = 0;
  let maxPuts = 0;
  const result = await exploreSchedules({
    setup: gatedRepairs,
    tasks: [
      async (context: Awaited<ReturnType<typeof gatedRepairs>>, pause: Pause) => {
        await pause('c0 repair captured; commit PUT');
        context.puts[0][1].commit();
        await context.puts[0][1].done;
        await pause('c0 repair response');
        await context.peerFinished.promise;
        // Only one further union repair is necessary after the last peer write.
        await nextEventLoopTurn();
        const reload = new Y.Doc();
        Y.applyUpdate(reload, context.snapshot());
        const missing = reload.getMap('ops').size !== 3;
        reload.destroy();
        if (missing || context.puts[0].length > 2) {
          await context.captures[0][2].promise;
          await pause('c0 final repair captured; commit PUT');
          context.puts[0][2].commit();
          await context.puts[0][2].done;
        }
      },
      async (context: Awaited<ReturnType<typeof gatedRepairs>>, pause: Pause) => {
        await pause('c1 repair captured; commit PUT');
        context.puts[1][1].commit();
        await context.puts[1][1].done;
        await nextEventLoopTurn();
        await pause('c1 late edit and disconnect');
        context.docs[1].getMap('ops').set('b2', true);
        context.live[1] = false;
        context.connections[1].disconnect();
        await context.captures[1][2].promise;
        await pause('c1 teardown captured; commit PUT');
        context.puts[1][2].commit();
        await context.puts[1][2].done;
        context.peerFinished.finish();
      },
    ],
    async check(context) {
      await nextEventLoopTurn();
      const puts = context.puts.flat().length;
      maxPuts = Math.max(maxPuts, puts);
      expect(puts).toBeLessThanOrEqual(6);
      if (context.trace.indexOf('1.2') < context.trace.indexOf('0.1')) r1Orders++;
      await nextEventLoopTurn();
      expect(context.puts.flat()).toHaveLength(puts);
      const reload = new Y.Doc();
      Y.applyUpdate(reload, context.snapshot());
      expect([...reload.getMap('ops').keys()].sort()).toEqual(['a', 'b', 'b2']);
      reload.destroy();
    },
    teardown: context => context.cleanup(),
  }, {maxSchedules: 500, stopOnFailure: false});
  expect(result.complete).toBe(true);
  expect(result.failures).toEqual([]);
  expect(result.schedules).toBe(35);
  expect(r1Orders).toBe(5);
  console.info('C5 explored repair PUTs', {schedules: result.schedules, r1Orders, maxPuts});
}, 30_000);
