import {revisionedCommit} from './revisionedCommit';
import {afterEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {connectPageSaver} from '../saver';
import {createDoc, findBlock, removeBlock} from '../model';

afterEach(() => vi.useRealTimers());

// Deletion-only state has the same vector. The binary coverage check must still repair it.
test.each([false, true])('C5 teardown flushes a deletion (non-saver=%s)', nonSaver => {
  vi.useFakeTimers();
  const doc = createDoc([{id: 'deleted', type: 'paragraph', text: 'remove me'}]);
  const stale = Y.encodeStateAsUpdate(doc);
  const awareness = new Awareness(doc);
  if (nonSaver) awareness.getStates().set(0, {canWrite: true});
  let durable = stale;
  const save = vi.fn(() => { durable = Y.encodeStateAsUpdate(doc); });
  const connection = connectPageSaver(doc, awareness, {canWrite: true, save});
  removeBlock(doc, 'deleted');
  connection.disconnect();
  // Test below separately exercises live repair with async timers; this teardown flush
  // also ensures a deletion isn't treated as confirmed just because its clock is unchanged.
  return Promise.resolve().then(() => {
    expect(save).toHaveBeenCalledTimes(1);
    const reload = new Y.Doc();
    Y.applyUpdate(reload, durable);
    expect(findBlock(reload, 'deleted')).toBeNull();
    reload.destroy();
    awareness.destroy();
    doc.destroy();
  });
});

test.each([false, true])('C5 repairs a no-op stale merge without resurrecting deleted blocks (non-saver=%s)', async nonSaver => {
  vi.useFakeTimers();
  const doc = createDoc([{id: 'deleted', type: 'paragraph', text: 'remove me'}]);
  const stale = Y.encodeStateAsUpdate(doc);
  const awareness = new Awareness(doc);
  if (nonSaver) awareness.getStates().set(0, {canWrite: true});
  let durable = stale;
  const save = vi.fn(() => { durable = Y.encodeStateAsUpdate(doc); });
  const connection = connectPageSaver(doc, awareness, {canWrite: true, save});
  removeBlock(doc, 'deleted');
  await vi.advanceTimersByTimeAsync(8_001);
  const before = save.mock.calls.length;
  expect(before).toBeGreaterThan(0);
  const update = vi.fn();
  doc.on('update', update);
  durable = stale;
  Y.applyUpdate(doc, stale, 'server');
  expect(update).not.toHaveBeenCalled();
  connection.observeServerSnapshot(stale);
  await vi.advanceTimersByTimeAsync(8_001);
  expect(save).toHaveBeenCalledTimes(before + 1);
  const reload = new Y.Doc();
  Y.applyUpdate(reload, durable);
  expect(findBlock(reload, 'deleted')).toBeNull();
  connection.observeServerSnapshot(durable);
  await vi.advanceTimersByTimeAsync(24_000);
  connection.disconnect();
  await Promise.resolve();
  expect(save).toHaveBeenCalledTimes(before + 1);
  reload.destroy();
  awareness.destroy();
  doc.destroy();
});

test('C5-DEPART-ORDER old capture preserves the parallel departure repair', async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  let durable = Y.encodeStateAsUpdate(doc);
  const stale = durable;
  let release!: () => void;
  let saves = 0;
  const connection = connectPageSaver(doc, null, {
    canWrite: true,
    async save() {
      const snapshot = Y.encodeStateAsUpdate(doc);
      if (++saves === 1) await new Promise<void>(resolve => { release = resolve; });
      durable = revisionedCommit(durable, snapshot);
    },
  });
  doc.getMap('ops').set('a', true);
  await vi.advanceTimersByTimeAsync(601);
  doc.getMap('ops').set('b', true);
  Y.applyUpdate(doc, stale, 'server');
  connection.observeServerSnapshot(stale);
  connection.disconnect();
  release();
  await vi.advanceTimersByTimeAsync(1);
  expect(saves).toBe(2);
  const reload = new Y.Doc();
  Y.applyUpdate(reload, durable);
  expect(reload.getMap('ops').size).toBe(2); // server union; no chained save after departure
  expect(reload.getMap('ops').has('a')).toBe(true);
  expect(reload.getMap('ops').has('b')).toBe(true);
  reload.destroy();
  doc.destroy();
});

test('C5 a server deletion is durable and never resurrected by an older live replica', async () => {
  vi.useFakeTimers();
  const doc = createDoc([{id: 'deleted', type: 'paragraph', text: 'remove me'}]);
  const server = new Y.Doc();
  Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
  removeBlock(server, 'deleted');
  const durable = Y.encodeStateAsUpdate(server);
  const save = vi.fn();
  const connection = connectPageSaver(doc, null, {canWrite: true, save});
  Y.applyUpdate(doc, durable, 'server');
  connection.observeServerSnapshot(durable);
  await vi.advanceTimersByTimeAsync(24_000);
  connection.disconnect();
  await Promise.resolve();
  expect(save).not.toHaveBeenCalled();
  expect(findBlock(doc, 'deleted')).toBeNull();
  const reload = new Y.Doc();
  Y.applyUpdate(reload, durable);
  expect(findBlock(reload, 'deleted')).toBeNull();
  reload.destroy();
  server.destroy();
  doc.destroy();
});

test.each([2, 3])('C5 %i clients with concurrent repair PUTs quiesce in two rounds', async count => {
  vi.useFakeTimers();
  const docs = Array.from({length: count}, () => new Y.Doc());
  let durable = Y.encodeStateAsUpdate(docs[0]);
  let puts = 0;
  const commits: (() => void)[] = [];
  const connections = docs.map(doc => connectPageSaver(doc, null, {
    canWrite: true,
    async save() {
      const snapshot = Y.encodeStateAsUpdate(doc);
      puts++;
      await new Promise<void>(resolve => { commits.push(resolve); });
      durable = snapshot;
      docs.forEach((peer, id) => {
        Y.applyUpdate(peer, snapshot, 'server');
        connections[id].observeServerSnapshot(snapshot);
      });
    },
  }));
  try {
    docs.forEach((doc, id) => doc.getMap('ops').set(`edit-${id}`, true));
    await vi.advanceTimersByTimeAsync(600);
    expect(puts).toBe(count); // every initial snapshot is concurrently in flight
    commits.splice(0).forEach(commit => commit());
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(puts).toBe(2 * count); // every union repair is also concurrently in flight
    commits.splice(0).forEach(commit => commit());
    await vi.advanceTimersByTimeAsync(24_000);
    expect(puts).toBe(2 * count);
    connections.forEach(connection => connection.disconnect());
    await vi.advanceTimersByTimeAsync(24_000);
    expect(puts).toBe(2 * count);
    const reload = new Y.Doc();
    Y.applyUpdate(reload, durable);
    expect(reload.getMap('ops').size).toBe(count);
    reload.destroy();
  } finally {
    commits.splice(0).forEach(commit => commit());
    connections.forEach(connection => connection.disconnect());
    docs.forEach(doc => doc.destroy());
  }
});
