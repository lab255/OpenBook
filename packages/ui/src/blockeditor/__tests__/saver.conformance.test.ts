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

function partitionedClients() {
  const docs = [new Y.Doc(), new Y.Doc()];
  const awareness = docs.map(doc => new Awareness(doc));
  const clients = docs.map((doc, id) => ({
    doc,
    id,
    pause: noPause,
    confirmed: completion(),
    fire: (): void => { throw new Error('debounce not armed'); },
  }));
  const nativeTimeout = globalThis.setTimeout;
  const timerSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms?: number, ...args: unknown[]) => {
    const client = clients.find(candidate => ms === DEBOUNCE_MS + candidate.id);
    if (client) {
      client.fire = callback;
      return nativeTimeout(() => {}, 0);
    }
    return nativeTimeout(callback, ms, ...args);
  }) as typeof setTimeout);
  const store = {snapshot: Y.encodeStateAsUpdate(docs[0]), saves: 0};
  const connections = clients.map(client => connectPageSaver(client.doc, awareness[client.id], {
    canWrite: true,
    debounceMs: DEBOUNCE_MS + client.id,
    onPersisted: client.confirmed.finish,
    async save() {
      const snapshot = Y.encodeStateAsUpdate(client.doc);
      await client.pause('snapshot captured; commit PUT');
      store.snapshot = snapshot;
      store.saves++;
      // Whole-page notifications arrive, but partitioned relay/awareness does
      // not. 'server' merges preserve live ops without revoking confirmations.
      for (const doc of docs) Y.applyUpdate(doc, snapshot, 'server');
    },
  }));
  return {clients, docs, awareness, connections, store, timerSpy};
}

// Partitioned awareness/relay: each real saver sees only its own writer. This
// characterises failed repair after W6 last-writer-wins PUT, not election agreement.
test('KNOWN VIOLATION C5 savers do not repair a later stale whole-snapshot overwrite (W6, reload)', async () => {
  const started = performance.now();
  let lost = 0;
  let retained = 0;
  const result = await exploreSchedules({
    setup: partitionedClients,
    tasks: [0, 1].map(id => async (context: ReturnType<typeof partitionedClients>, pause: Pause) => {
      const client = context.clients[id];
      client.pause = pause;
      client.doc.transact(() => client.doc.getMap('ops').set(`edit-${id}`, true), 'local');
      await pause('debounce');
      client.fire();
      await client.confirmed.promise;
    }),
    async check(context) {
      context.connections.forEach(connection => connection.disconnect());
      await nextEventLoopTurn();
      expect(context.store.saves).toBe(2);
      for (const client of context.clients) {
        expect(client.doc.getMap('ops').has(`edit-${client.id}`)).toBe(true);
      }
      const reloaded = new Y.Doc();
      Y.applyUpdate(reloaded, context.store.snapshot);
      if (reloaded.getMap('ops').size === 2) retained++;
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
  expect(lost, 'C5/W6 witness gone: update registry and enforce reload durability').toBeGreaterThan(0);
  expect(retained).toBeGreaterThan(0);
  console.info('C5 partitioned writers', {schedules: result.schedules, lost, retained, ms: performance.now() - started});
});
