import {afterEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {connectPageSaver} from '../saver';
import {registerLocalHistory} from '../localHistoryOrigin';
import {blockText, createDoc, findBlock, type BlockDocSnapshot} from '../model';
import {projectBlockPageSnapshot} from '../saveProjection';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return {promise, resolve};
}

test('C5 S1 offline typing recovers on navigation even inside the old repair cooldown', async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  const first = deferred();
  let online = true;
  let calls = 0;
  let durable = Y.encodeStateAsUpdate(doc);
  const connection = connectPageSaver(doc, null, {canWrite: true, async save() {
    const snapshot = Y.encodeStateAsUpdate(doc);
    if (++calls === 1) await first.promise;
    else if (!online) throw new Error('offline');
    durable = snapshot;
  }});
  doc.getText('text').insert(0, 'a');
  await vi.advanceTimersByTimeAsync(600);
  doc.getText('text').insert(1, 'b'); // while first PUT is in flight
  online = false;
  first.resolve();
  await vi.advanceTimersByTimeAsync(45_000);
  online = true;
  doc.getText('text').insert(2, 'c');
  const before = calls;
  connection.disconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toBe(before + 1);
  const reload = new Y.Doc();
  Y.applyUpdate(reload, durable);
  expect(reload.getText('text').toString()).toBe('abc');
  reload.destroy();
  doc.destroy();
});

test('C5 S1 a local edit resets pure repair cooldown', async () => {
  vi.useFakeTimers();
  const author = new Y.Doc();
  const doc = new Y.Doc();
  const stale = Y.encodeStateAsUpdate(doc);
  author.getText('text').insert(0, 'peer');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(author));
  const save = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  const connection = connectPageSaver(doc, null, {canWrite: true, save});
  connection.observeServerSnapshot(stale);
  await vi.advanceTimersByTimeAsync(600);
  doc.getText('text').insert(4, ' local');
  await vi.advanceTimersByTimeAsync(600);
  expect(save).toHaveBeenCalledTimes(2);
  connection.disconnect();
  doc.destroy();
  author.destroy();
});

test.each([false, true])('C5 S1 teardown bypasses pure repair cooldown (in-flight=%s)', async inFlight => {
  vi.useFakeTimers();
  const author = new Y.Doc();
  const doc = new Y.Doc();
  let durable = Y.encodeStateAsUpdate(doc);
  author.getText('text').insert(0, 'peer');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(author));
  const first = deferred();
  let calls = 0;
  const connection = connectPageSaver(doc, null, {canWrite: true, async save() {
    if (++calls === 1) { await first.promise; throw new Error('offline'); }
    durable = Y.encodeStateAsUpdate(doc);
  }});
  connection.observeServerSnapshot(durable);
  await vi.advanceTimersByTimeAsync(600);
  if (inFlight) connection.disconnect();
  first.resolve();
  await vi.advanceTimersByTimeAsync(0);
  if (!inFlight) connection.disconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toBe(2);
  const reload = new Y.Doc();
  Y.applyUpdate(reload, durable);
  expect(reload.getText('text').toString()).toBe('peer');
  reload.destroy();
  doc.destroy();
  author.destroy();
});

test('C5 S3 unchanged capture completion does not reconstruct a coverage document', async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  const connection = connectPageSaver(doc, null, {canWrite: true, save() {}});
  const destroyed = vi.spyOn(Y.Doc.prototype, 'destroy');
  doc.getText('text').insert(0, 'solo');
  await vi.advanceTimersByTimeAsync(600);
  expect(destroyed).not.toHaveBeenCalled();
  connection.disconnect();
  doc.destroy();
});

test.each([false, true])('C5 S3 mid-flight type then undo uses the production binary projection (self-echo=%s)', async selfEcho => {
  vi.useFakeTimers();
  const doc = createDoc([{id: 'p', type: 'paragraph', text: ''}]);
  const text = blockText(findBlock(doc, 'p')!.block)!;
  const first = deferred();
  const captured = deferred();
  const repairFlags: boolean[] = [];
  const updates: string[] = [];
  let lastJson = '';
  let puts = 0;
  let durable = Y.encodeStateAsUpdate(doc);
  const connection = connectPageSaver(doc, null, {canWrite: true, async save(options) {
    repairFlags.push(options?.repair ?? false);
    const projected = await projectBlockPageSnapshot(doc, {editorjs: {blocks: []}, values: [], names: []});
    updates.push((projected.blockdoc as BlockDocSnapshot).update);
    const json = JSON.stringify(projected);
    if (!options?.repair && json === lastJson) return;
    const snapshot = Uint8Array.from(atob((projected.blockdoc as BlockDocSnapshot).update), char => char.charCodeAt(0));
    options?.onCaptured?.(snapshot);
    if (++puts === 1) { captured.resolve(); await first.promise; }
    durable = snapshot;
    lastJson = json;
    if (selfEcho) {
      Y.applyUpdate(doc, snapshot, 'server');
      connection.observeServerSnapshot(snapshot);
    }
  }});
  text.insert(0, 'a');
  await vi.advanceTimersByTimeAsync(600);
  await captured.promise;
  const undo = new Y.UndoManager(text, {trackedOrigins: new Set(['local'])});
  const unregister = registerLocalHistory(doc, undo);
  doc.transact(() => text.insert(1, 'b'), 'local');
  undo.undo();
  first.resolve();
  await vi.advanceTimersByTimeAsync(1200);
  expect(repairFlags).toEqual([false, false]);
  // Text is unchanged, but the real JSON embeds a different binary history.
  expect(text.toString()).toBe('a');
  expect(updates[1]).not.toBe(updates[0]);
  expect(puts).toBe(2);
  unregister();
  undo.destroy();
  const reload = new Y.Doc();
  Y.applyUpdate(reload, durable);
  expect(blockText(findBlock(reload, 'p')!.block)!.toString()).toBe(text.toString());
  connection.disconnect();
  reload.destroy();
  doc.destroy();
});
