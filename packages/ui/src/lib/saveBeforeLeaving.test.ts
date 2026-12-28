import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {HttpDataClient} from '@book.dev/sdk';
import {registerPageDocActions} from './pageDocActions';
import {registerPageSaver, setPageSaveStatus} from './pageSaveStatus';
import {saveBeforeLeaving, type LeaveState} from './saveBeforeLeaving';

const undo: Array<() => void> = [];
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { undo.splice(0).forEach(fn => fn()); document.body.replaceChildren(); vi.useRealTimers(); });
const after = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** One saver of an open page. `takes`: ms per attempt; `fails`: attempts that don't arrive. */
function saver(page: string, name: string, log: string[], takes = 10, fails = 0) {
  let unsaved = true;
  undo.push(registerPageSaver(page, {
    resume() {},
    hasUnsavedEdits: () => unsaved,
    async flush() {
      log.push(name);
      await after(takes);
      if (fails-- > 0) throw new Error('offline');
      unsaved = false;
    },
  }));
}
/** Runs the step to its answer and says how long it took. */
async function leave() {
  const states: LeaveState[] = [], start = Date.now();
  const done = saveBeforeLeaving(state => states.push(state)).then(answer => ({answer, states, ms: Date.now() - start}));
  await vi.advanceTimersByTimeAsync(5000);
  return done;
}
const client = (respond: (input: string, init?: RequestInit) => Promise<Response>) =>
  new HttpDataClient('http://library', undefined, {fetchImpl: respond});

test('with nothing to save it answers at once', async () => {
  const {answer, states, ms} = await leave();
  expect(answer).toBe('saved');
  expect(states).toEqual(['saving', 'saved']);
  expect(ms).toBeLessThan(20);
});

test('leaves the field first, then saves each page in turn and all pages together', async () => {
  const log: string[] = [];
  const cell = document.body.appendChild(document.createElement('input'));
  cell.onblur = () => { log.push('field'); };
  cell.focus();
  saver('a', 'a text', log, 50); saver('a', 'a title', log); saver('b', 'b text', log);
  const {answer, ms} = await leave();
  expect(answer).toBe('saved');
  expect(log).toEqual(['field', 'a text', 'b text', 'a title']);
  expect(ms).toBeLessThan(200);
});

test('what leaving a field saves counts, and a refused value is reported', async () => {
  for (const ok of [true, false]) {
    const cell = document.body.appendChild(document.createElement('input'));
    const db = client(async () => { await after(300); return new Response('{}', {status: ok ? 200 : 500}); });
    cell.onblur = () => { void db.updateRow('d', 'r', {properties: {n: 1}}).catch(() => {}); };
    cell.focus();
    const {answer, ms} = await leave();
    expect(answer).toBe(ok ? 'saved' : 'failed');
    expect(ms).toBeGreaterThanOrEqual(300);
    // Back where they were, to try again.
    if (!ok) expect(document.activeElement).toBe(cell);
    cell.remove();
  }
});

test('tries again within the limit, then says so', async () => {
  const log: string[] = [];
  saver('a', 'try', log, 10, 2);
  expect(await leave()).toMatchObject({answer: 'saved'});
  expect(log).toHaveLength(3);

  saver('b', 'never', [], 10, Infinity);
  const {answer, ms} = await leave();
  expect(answer).toBe('failed');
  expect(ms).toBeGreaterThan(2500); expect(ms).toBeLessThan(3000);
});

test('a save that never answers can’t hold it past the limit', async () => {
  saver('a', 'hangs', [], 1e9);
  const {answer, ms} = await leave();
  expect(answer).toBe('failed');
  expect(ms).toBeLessThan(3000);
});

test('waits for a column change between two of its requests', async () => {
  undo.push(() => setPageSaveStatus('p', null, 'schema:d'));
  setPageSaveStatus('p', 'saving', 'schema:d');
  setTimeout(() => setPageSaveStatus('p', 'saved', 'schema:d'), 700);
  const {answer, ms} = await leave();
  expect(answer).toBe('saved'); expect(ms).toBeGreaterThanOrEqual(700);
});

test('a conflict asks once, however often the host does, and then that page is left alone', async () => {
  let choose!: (leaving: boolean) => void;
  const confirmLeave = vi.fn(() => new Promise<boolean>(resolve => { choose = resolve; }));
  undo.push(registerPageDocActions('a', {exportKinds: [], runExport() {}, conflict: {exportLocal: async () => {}, reload: async () => {}, confirmLeave}}));
  const log: string[] = [];
  saver('a', 'conflicted', log); saver('b', 'other', log);
  for (const leaving of [false, true]) {
    confirmLeave.mockClear();
    const states: LeaveState[] = [];
    const both = Promise.all([saveBeforeLeaving(s => states.push(s)), saveBeforeLeaving()]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(states).toEqual(['asking']); // The time limit doesn't run while they think.
    choose(leaving);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await both).toEqual(leaving ? ['saved', 'saved'] : ['stay', 'stay']);
    expect(confirmLeave).toHaveBeenCalledTimes(1);
    if (!leaving) expect(log).toEqual([]);
  }
  expect(log).not.toContain('conflicted');
});
