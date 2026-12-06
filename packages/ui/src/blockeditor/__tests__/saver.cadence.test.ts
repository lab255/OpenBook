import {afterEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {connectPageSaver} from '../saver';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function nonSaver(doc: Y.Doc) {
  const awareness = new Awareness(doc);
  awareness.getStates().set(0, {canWrite: true});
  return awareness;
}

test('C5 T1 sustained typing retains main backstop cadence from the first edit', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const doc = new Y.Doc();
  const awareness = nonSaver(doc);
  const attempts: number[] = [];
  const connection = connectPageSaver(doc, awareness, {canWrite: true, save() { attempts.push(Date.now()); }});
  doc.getText('text').insert(0, 'a');
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    doc.getText('text').insert(doc.getText('text').length, 'a');
  }
  expect(attempts).toEqual(Array.from({length: 12}, (_, i) => 8000 * (i + 1)));
  connection.disconnect();
  await vi.advanceTimersByTimeAsync(0);
  awareness.destroy();
  doc.destroy();
});

test('C5 T2 saver-confirmed non-saver does not flush a redundant snapshot on teardown', async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  const awareness = nonSaver(doc);
  const save = vi.fn();
  const connection = connectPageSaver(doc, awareness, {canWrite: true, save});
  doc.getText('text').insert(0, 'a');
  awareness.getStates().set(0, {canWrite: true, saved: btoa(String.fromCharCode(...Y.encodeStateVector(doc)))});
  awareness.emit('change', [{added: [], updated: [0], removed: []}, 'test']);
  connection.disconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(save).not.toHaveBeenCalled();
  awareness.destroy();
  doc.destroy();
});

test.each(['net', 'bc-remote'])('C5 T3 fresh %s edit ends a pure repair cooldown', async origin => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const author = new Y.Doc();
  const doc = new Y.Doc();
  const stale = Y.encodeStateAsUpdate(doc);
  author.getText('text').insert(0, 'peer');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(author));
  let online = false;
  let durable = stale;
  const save = vi.fn(async () => {
    if (!online) throw new Error('offline');
    durable = Y.encodeStateAsUpdate(doc);
  });
  const connection = connectPageSaver(doc, null, {canWrite: true, save});
  connection.observeServerSnapshot(stale);
  await vi.advanceTimersByTimeAsync(40_000);
  expect(save).toHaveBeenCalledTimes(6);
  online = true;
  author.getText('text').insert(4, ' new');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(author), origin);
  await vi.advanceTimersByTimeAsync(600);
  expect(save).toHaveBeenCalledTimes(7);
  const reload = new Y.Doc();
  Y.applyUpdate(reload, durable);
  expect(reload.getText('text').toString()).toBe('peer new');
  connection.disconnect();
  reload.destroy();
  doc.destroy();
  author.destroy();
});

test('C5 T4 fallback unregistered UndoManager undo/redo is own ordinary work', async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  doc.getText('text').insert(0, 'a');
  const undo = new Y.UndoManager(doc.getText('text'), {trackedOrigins: new Set(['local']), captureTimeout: 400});
  doc.transact(() => doc.getText('text').insert(1, 'b'), 'local');
  let release!: () => void;
  const flags: boolean[] = [];
  const connection = connectPageSaver(doc, null, {canWrite: true, async save(options) {
    flags.push(options?.repair ?? false);
    if (flags.length === 1) await new Promise<void>(resolve => { release = resolve; });
  }});
  doc.getText('text').insert(2, 'c');
  await vi.advanceTimersByTimeAsync(600);
  undo.undo();
  undo.redo();
  release();
  await vi.advanceTimersByTimeAsync(1200);
  expect(flags).toEqual([false, false]);
  connection.disconnect();
  undo.destroy();
  doc.destroy();
});

test.each(['local', 'net'])('C5 T1/T3 %s work shortens a cooldown-extended non-saver backstop', async origin => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const author = new Y.Doc();
  const doc = new Y.Doc();
  const stale = Y.encodeStateAsUpdate(doc);
  author.getText('text').insert(0, 'peer');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(author));
  const awareness = nonSaver(doc);
  let online = false;
  const save = vi.fn(async () => { if (!online) throw new Error('offline'); });
  const connection = connectPageSaver(doc, awareness, {canWrite: true, save});
  connection.observeServerSnapshot(stale);
  await vi.advanceTimersByTimeAsync(70_000);
  const before = save.mock.calls.length;
  online = true;
  if (origin === 'local') doc.getText('text').insert(4, ' local');
  else {
    author.getText('text').insert(4, ' fresh');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(author), origin);
  }
  await vi.advanceTimersByTimeAsync(8000);
  expect(save.mock.calls.length).toBe(before + 1);
  connection.disconnect();
  await vi.advanceTimersByTimeAsync(0);
  awareness.destroy();
  doc.destroy();
  author.destroy();
});
