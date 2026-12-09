import {afterEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {connectPageSaver} from '../saver';

afterEach(() => vi.useRealTimers());

// Every PUT, including repairs and teardown, can be held independently. Writers
// never receive their own echo (the HTTP response can beat ConnectedPageDocument's SSE).
test('C5 R1 a covering peer snapshot cannot hide an older in-flight repair PUT', async () => {
  vi.useFakeTimers();
  const docs = [new Y.Doc(), new Y.Doc()];
  const live = [true, true];
  const puts: {snapshot: Uint8Array; commit: () => void}[][] = [[], []];
  let durable = Y.encodeStateAsUpdate(docs[0]);
  const connections = docs.map((doc, id) => connectPageSaver(doc, null, {
    canWrite: true,
    async save() {
      const snapshot = Y.encodeStateAsUpdate(doc);
      await new Promise<void>(resolve => { puts[id].push({snapshot, commit: resolve}); });
      durable = snapshot;
      docs.forEach((peer, peerId) => {
        if (id === peerId || !live[peerId]) return;
        Y.applyUpdate(peer, snapshot, 'server');
        connections[peerId].observeServerSnapshot(snapshot);
      });
    },
  }));
  try {
    docs[0].getMap('ops').set('a', true);
    docs[1].getMap('ops').set('b', true);
    await vi.advanceTimersByTimeAsync(600);
    puts[0][0].commit();
    puts[1][0].commit();
    await vi.advanceTimersByTimeAsync(600);
    expect(puts.map(client => client.length)).toEqual([2, 2]);
    puts[1][1].commit(); // peer repair covers [a,b]
    await vi.advanceTimersByTimeAsync(0);
    docs[1].getMap('ops').set('b2', true);
    live[1] = false;
    connections[1].disconnect();
    await vi.advanceTimersByTimeAsync(0);
    puts[1][2].commit(); // teardown covers [a,b,b2], clearing c0's repair flags
    await vi.advanceTimersByTimeAsync(0);
    puts[0][1].commit(); // older repair erases b2; no self-echo
    await vi.advanceTimersByTimeAsync(600);
    expect(puts[0]).toHaveLength(3);
    puts[0][2].commit();
    await vi.advanceTimersByTimeAsync(24_000);
    expect(puts.map(client => client.length)).toEqual([3, 3]);
    const reload = new Y.Doc();
    Y.applyUpdate(reload, durable);
    expect([...reload.getMap('ops').keys()].sort()).toEqual(['a', 'b', 'b2']);
    reload.destroy();
  } finally {
    connections.forEach(connection => connection.disconnect());
    puts.flat().forEach(put => put.commit());
    await vi.advanceTimersByTimeAsync(0);
    docs.forEach(doc => doc.destroy());
  }
});

test.each([403, 413, 'offline'])('C5 R4 rejected repair %s backs off with a capped delay', async error => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const author = new Y.Doc();
  const doc = new Y.Doc();
  const stale = Y.encodeStateAsUpdate(doc);
  author.getMap('ops').set('someone-elses-edit', true);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(author)); // this client never typed
  const attempts: number[] = [];
  const connection = connectPageSaver(doc, null, {
    canWrite: true,
    save() { attempts.push(Date.now()); return Promise.reject(error); },
  });
  try {
    connection.observeServerSnapshot(stale);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts).toEqual([600, 1800, 4200, 9000, 18600, 37800]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(attempts[attempts.length - 1]).toBe(67800);
  } finally {
    connection.disconnect();
    await vi.advanceTimersByTimeAsync(0);
    doc.destroy();
    author.destroy();
  }
});

test('C5 R4 a read-only holder never attempts repair or teardown PUTs', async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  const stale = Y.encodeStateAsUpdate(doc);
  doc.getMap('ops').set('held', true);
  const save = vi.fn();
  const connection = connectPageSaver(doc, null, {canWrite: false, save});
  connection.observeServerSnapshot(stale);
  await vi.advanceTimersByTimeAsync(60_000);
  connection.disconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(save).not.toHaveBeenCalled();
  doc.destroy();
});


test('R8 a covering server snapshot clears conflict and resumes ordinary saving', async () => {
  vi.useFakeTimers();
  const {PageRevisionConflictError} = await import('@book.dev/sdk');
  const doc = new Y.Doc(), persisted = vi.fn(), save = vi.fn(async () => {});
  const connection = connectPageSaver(doc, null, {canWrite:true, save, onPersisted:persisted});
  try {
    doc.getText('text').insert(0,'typed');
    connection.suspendConflict(new PageRevisionConflictError({id:'page', data:{}} as never,'foreign-history'));
    connection.observeServerSnapshot(Y.encodeStateAsUpdate(doc));
    expect(persisted).toHaveBeenCalled();
    doc.getText('text').insert(5,' again');
    await vi.advanceTimersByTimeAsync(600);
    expect(save).toHaveBeenCalledTimes(1);
  } finally {connection.disconnect(); doc.destroy();}
});
