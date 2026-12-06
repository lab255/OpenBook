import {afterEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {connectPageSaver} from '../saver';
afterEach(() => vi.useRealTimers());
const refusal = () => Object.assign(new Error('page is in trash; restore it before editing'), {code: 'page-trashed', status: 409});
test('R4 trash refusal stops retries while retaining unconfirmed text', async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  const save = vi.fn().mockRejectedValue(refusal());
  const persisted = vi.fn();
  const conn = connectPageSaver(doc, null, {canWrite: true, save, onPersisted: persisted});
  try {
    doc.getMap('text').set('value', 'unsaved');
    await vi.advanceTimersByTimeAsync(60000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(doc.getMap('text').get('value')).toBe('unsaved');
    expect(persisted).not.toHaveBeenCalled();
    conn.disconnect();
    await vi.runAllTimersAsync();
    expect(save).toHaveBeenCalledTimes(2);
  } finally { conn.disconnect(); doc.destroy(); }
});

test('R4 restore resumes the retained edits without another keystroke', async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  const save = vi.fn().mockRejectedValueOnce(refusal()).mockResolvedValue(undefined);
  const persisted = vi.fn();
  const trashed = vi.fn();
  const conn = connectPageSaver(doc, null, {canWrite: true, save, onPersisted: persisted, onTrashed: trashed});
  try {
    doc.getMap('text').set('value', 'first');
    await vi.advanceTimersByTimeAsync(600);
    doc.getMap('text').set('value', 'latest');
    await vi.advanceTimersByTimeAsync(60000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(trashed).toHaveBeenCalledTimes(1);
    conn.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(persisted).toHaveBeenCalledTimes(1);
    expect(doc.getMap('text').get('value')).toBe('latest');
  } finally { conn.disconnect(); doc.destroy(); }
});

test('R4 trash flush waits for an in-flight save and persists edits typed during it', async () => {
  vi.useFakeTimers();
  const {registerPageSaver, trashAfterSaving} = await import('@/lib/pageSaveStatus');
  const doc = new Y.Doc();
  let release!: () => void;
  let stored: unknown;
  const first = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const conn = connectPageSaver(doc, null, {canWrite: true, save: async () => {
    const text = doc.getMap('text').get('value');
    if (++calls === 1) await first;
    stored = text;
  }});
  const unregister = registerPageSaver('trash-flush', conn);
  try {
    doc.getMap('text').set('value', 'first');
    await vi.advanceTimersByTimeAsync(600);
    doc.getMap('text').set('value', 'latest');
    let undoSnapshot: unknown;
    const remove = vi.fn(async () => { undoSnapshot = stored; });
    const trash = trashAfterSaving('trash-flush', remove);
    await vi.advanceTimersByTimeAsync(0);
    expect(remove).not.toHaveBeenCalled();
    release();
    await trash;
    expect(undoSnapshot).toBe('latest');
    expect(remove).toHaveBeenCalledTimes(1);
  } finally { unregister(); conn.disconnect(); doc.destroy(); }
});

test('W2 flush terminates after a gated save, another edit and disposal', async () => {
  const doc = new Y.Doc();
  let release!: () => void;
  const save = vi.fn(() => new Promise<void>(resolve => {release = resolve;}));
  const conn = connectPageSaver(doc, null, {canWrite: true, save});
  doc.getMap('text').set('value', 'first');
  const flushing = conn.flush();
  await Promise.resolve();
  doc.getMap('text').set('value', 'latest');
  conn.disconnect();
  release();
  await flushing;
  expect(save.mock.calls.length).toBeLessThanOrEqual(2);
  doc.destroy();
});

test('W3 edits probe a suspended saver slowly without a restore event, then teardown tries once', async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  let restored = false;
  const save = vi.fn(async () => {if (!restored) throw refusal();});
  const conn = connectPageSaver(doc, null, {canWrite: true, save});
  doc.getMap('text').set('value', 'first');
  await vi.advanceTimersByTimeAsync(600);
  for (let i = 0; i < 20; i++) {conn.resume(); await vi.advanceTimersByTimeAsync(100);}
  expect(save).toHaveBeenCalledTimes(1);
  restored = true;
  doc.getMap('text').set('value', 'after restore');
  await vi.advanceTimersByTimeAsync(61000);
  expect(save).toHaveBeenCalledTimes(2);
  restored = false;
  doc.getMap('text').set('value', 'blocked again');
  await vi.advanceTimersByTimeAsync(600);
  const before = save.mock.calls.length;
  doc.getMap('text').set('value', 'departing');
  conn.disconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(save).toHaveBeenCalledTimes(before + 1);
  doc.destroy();
});
