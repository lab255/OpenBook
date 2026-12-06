import {expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {exploreSchedules, type Pause} from '@book.dev/verify';
import {connectPageSaver} from '../saver';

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
