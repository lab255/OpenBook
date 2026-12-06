import {afterEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {connectPageSaver, type ConnectSaverOptions} from '../saver';
import {harness, sameState, jsonOpenOutcome} from './saver.acceptance.harness';

afterEach(() => { vi.restoreAllMocks(); vi.clearAllTimers(); vi.useRealTimers(); });
import golden from './fixtures/saver-main-transcripts.json';
const begin = () => { vi.useFakeTimers(); vi.setSystemTime(0); };

test('C5 A1 JSON-only load flushes its binary base on the awareness re-bind', async () => {
  begin();
  const doc = new Y.Doc();
  doc.getText('text').insert(0, 'JSON seed');
  let durable: Uint8Array = new Uint8Array([0, 0]);
  const times: number[] = [];
  const options: ConnectSaverOptions & {initialSnapshot: null} = {canWrite: true, initialSnapshot: null, save() {
    times.push(Date.now()); durable = Y.encodeStateAsUpdate(doc);
  }};
  const first = connectPageSaver(doc, null, options);
  await vi.advanceTimersByTimeAsync(200);
  first.disconnect();
  const awareness = new Awareness(doc);
  const rebound = connectPageSaver(doc, awareness, options);
  await vi.advanceTimersByTimeAsync(0);
  expect(times).toEqual([200]);
  expect(sameState(doc, durable)).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  rebound.disconnect(); await vi.advanceTimersByTimeAsync(0);
  expect(times).toEqual([200]);
  const seedVector = Y.encodeStateVector(doc);
  doc.getText('text').insert(9, ' + relay');
  const buffered = Y.encodeStateAsUpdate(doc, seedVector);
  const reload = new Y.Doc();
  Y.applyUpdate(reload, durable); Y.applyUpdate(reload, buffered, 'net');
  expect(reload.getText('text').toString()).toBe('JSON seed + relay');
  reload.destroy(); awareness.destroy(); doc.destroy();
});

test('C5 A2 a stale overwrite observed after commit but before response remains missing', async () => {
  begin();
  const doc = new Y.Doc();
  const stale = Y.encodeStateAsUpdate(doc);
  let durable = stale;
  const times: number[] = [];
  const connection = connectPageSaver(doc, null, {canWrite: true, async save() {
    times.push(Date.now());
    durable = Y.encodeStateAsUpdate(doc); // commit now, response later
    if (times.length === 1) await new Promise<void>(resolve => setTimeout(resolve, 2000));
  }});
  doc.getText('text').insert(0, 'edit');
  await vi.advanceTimersByTimeAsync(1100);
  durable = stale;
  await vi.advanceTimersByTimeAsync(300);
  connection.observeServerSnapshot(stale);
  await vi.advanceTimersByTimeAsync(59600);
  expect(times).toEqual([600, 3200]);
  expect(sameState(doc, durable)).toBe(true);
  connection.disconnect(); doc.destroy();
});

test.each([false, true])('C5 A3 departing non-saver leaves a fresh peer change to its saver (delete=%s)', async deletion => {
  begin();
  const h = await harness(connectPageSaver, true);
  if (deletion) {
    const peer = new Y.Doc(); Y.applyUpdate(peer, h.initial);
    const {blockText, findBlock} = await import('../model');
    blockText(findBlock(peer, 'p')!.block)!.delete(0, 1);
    Y.applyUpdate(h.doc, Y.encodeStateAsUpdate(peer), 'net'); peer.destroy();
  } else h.relay();
  await h.tick(199);
  h.disconnect(); await h.tick(0);
  expect(h.puts).toHaveLength(0);
  h.destroy();
});

test('C5 A3 departing non-saver flushes peer state still missing after a backstop interval', async () => {
  begin();
  const h = await harness(connectPageSaver, true);
  h.relay();
  await h.tick(8000);
  h.disconnect(); await h.tick(0);
  expect(h.puts.map(put => put.at)).toEqual([8000]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.destroy();
});

test('C5 A4 no indicator callbacks after disconnect, including final peer flush', async () => {
  begin();
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.getStates().set(0, {canWrite: true});
  const onPending = vi.fn(); const onPersisted = vi.fn();
  const conn = connectPageSaver(doc, awareness, {canWrite: true, save() {}, onPending, onPersisted});
  const peer = new Y.Doc(); peer.getText('text').insert(0, 'peer');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'net');
  await vi.advanceTimersByTimeAsync(8000);
  onPending.mockClear(); onPersisted.mockClear();
  conn.disconnect(); await vi.advanceTimersByTimeAsync(0);
  expect(onPending).not.toHaveBeenCalled(); expect(onPersisted).not.toHaveBeenCalled();
  awareness.destroy(); peer.destroy(); doc.destroy();
});

test('C5 A4 tolerates awareness closing while publishing capability', () => {
  begin();
  const doc = new Y.Doc(); const awareness = new Awareness(doc);
  const publish = vi.spyOn(awareness, 'setLocalStateField').mockImplementation(() => { throw new Error('closed'); });
  let conn: ReturnType<typeof connectPageSaver> | undefined;
  expect(() => { conn = connectPageSaver(doc, awareness, {canWrite: true, save() {}}); }).not.toThrow();
  conn?.disconnect(); publish.mockRestore(); awareness.destroy(); doc.destroy();
});

test('C5 A4 read-only update handler does not inspect or summarize the document', () => {
  begin();
  const doc = new Y.Doc(); const on = vi.spyOn(doc, 'on');
  const conn = connectPageSaver(doc, null, {canWrite: false, save() {}});
  const update = on.mock.calls.find(([event]) => event === 'update')?.[1] as ((update: Uint8Array, origin: unknown) => void) | undefined;
  const store = doc.store;
  Object.defineProperty(doc, 'store', {configurable: true, get() { throw new Error('read-only snapshot work'); }});
  try { expect(() => update?.(new Uint8Array([0, 0]), 'net')).not.toThrow(); }
  finally { Object.defineProperty(doc, 'store', {configurable: true, writable: true, value: store}); conn.disconnect(); doc.destroy(); }
});


test('C5 A1/P3 JSON-only opens and awareness re-binds exactly match main PUT times', async () => {
  begin();
  for (const {scenario, ...expected} of golden.jsonOpens) {
    expect(await jsonOpenOutcome(connectPageSaver, scenario), JSON.stringify(scenario)).toEqual(expected);
  }
});

test('C5 A5 harness separates commit, stale event and response (A2)', async () => {
  begin();
  const h = await harness(connectPageSaver, false, false, {asyncEvents: true});
  h.responseDelay = 2000;
  h.edit();
  await h.tick(1100);
  expect(h.puts[0].committed).toBe(600);
  expect(h.puts[0].accepted).toBeUndefined();
  h.peerDelay = 300;
  h.overwrite();
  await h.tick(300);
  await h.tick(59600);
  expect(h.puts.map(put => put.at)).toEqual([600, 3200]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); await h.tick(0); h.destroy();
});

test('C5 A3 departure preserves its flush obligation across an older own PUT', async () => {
  begin();
  const h = await harness(connectPageSaver, true);
  h.responseDelay = 2000;
  h.edit(); await h.tick(8000);
  h.relay();
  h.disconnect(); await h.tick(5000);
  expect(h.puts.map(put => put.at)).toEqual([8000, 10000]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.destroy();
});

test('C5 A5 re-binding preserves the pending repair backstop deadline', async () => {
  begin();
  const h = await harness(connectPageSaver, true);
  h.relay(); h.peerCommit(); h.overwrite();
  await h.tick(2000); h.rebind();
  await h.tick(6000);
  expect(h.puts.map(put => put.at)).toEqual([8000]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); await h.tick(0); h.destroy();
});
