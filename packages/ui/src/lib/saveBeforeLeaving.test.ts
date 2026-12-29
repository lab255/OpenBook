import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {HttpDataClient} from '@book.dev/sdk';
import {registerPageDocActions} from './pageDocActions';
import {saveDatabaseSchema, sendSchemaSaves} from '@/components/database/saveDatabaseSchema';
import {registerPageSaver} from './pageSaveStatus';
import {saveBeforeLeaving, type LeaveState} from './saveBeforeLeaving';

const recording = vi.hoisted(() => ({stop: vi.fn(), storing: false}));
vi.mock('@/blockeditor/meetingSessions', () => ({stopAllMeetingSessions: recording.stop, meetingSessionsStoring: () => recording.storing}));

const undo: Array<() => void> = [];
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { undo.splice(0).forEach(fn => fn()); document.body.replaceChildren(); vi.useRealTimers(); });
const after = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** One saver of an open page. `takes`: ms per attempt; `fails`: attempts that don't arrive. */
function saver(page: string, name: string, log: string[], takes = 10, fails = 0) {
  let unsaved = true;
  undo.push(registerPageSaver(page, {
    resume() {},
    leave() {}, hasUnsavedEdits: () => unsaved,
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

/** Renames a column as leaving its field does, against a server with these answers in turn. */
function renameColumn(readTakes: number, ...answers: Array<() => Response>) {
  const field = document.body.appendChild(document.createElement('input'));
  const schema = {properties: [{id: 'c', name: 'Old', type: 'text' as const}], views: []};
  const stored = {id: 'd', pageId: 'p', name: 'T', schema, rev: 1};
  const db = client(async (_url, init) => {
    if (init?.method === 'PATCH') { await after(300); return answers.shift()!(); }
    if (readTakes) await after(readTakes);
    return Response.json(stored);
  });
  field.onblur = () => { void saveDatabaseSchema(db, stored as never, {...schema, properties: [{...schema.properties[0], name: 'New'}]}).catch(() => {}); };
  field.focus();
  return stored;
}

test('a column change counts by how it ends, not by its first try', async () => {
  const again = renameColumn(0,
    () => Response.json({error: 'changed', code: 'rev-conflict', entity: {kind: 'database', id: 'd'}, current: {...again, rev: 2}}, {status: 409}),
    () => Response.json({...again, rev: 3}),
  );
  expect(await leave()).toMatchObject({answer: 'saved'});

  renameColumn(0, () => new Response('{}', {status: 500}));
  expect(await leave()).toMatchObject({answer: 'failed'});
});

test('a column change counts while it is still reading', async () => {
  const stored = renameColumn(700, () => Response.json({...stored, rev: 2}));
  const {answer, ms} = await leave();
  expect(answer).toBe('saved'); expect(ms).toBeGreaterThanOrEqual(1000);
});

test('a page that closes sends a column change without the read, for the revision it was made on', async () => {
  const sent: RequestInit[] = [];
  const read: Array<(answer: Response) => void> = [];
  const db = client((_url, init) => {
    if (init?.method === 'PATCH') { sent.push(init); return Promise.resolve(Response.json({id: 'd', rev: 8})); }
    return new Promise(resolve => { read.push(resolve); });
  });
  const named = (name: string) => ({properties: [{id: 'c', name, type: 'text' as const}], views: []});
  const from = (schema: ReturnType<typeof named>) => ({id: 'd', name: 'T', schema, rev: 7}) as never;
  const first = named('First');
  const save = saveDatabaseSchema(db, from(named('Old')), first);
  sendSchemaSaves(); sendSchemaSaves();
  expect(sent).toHaveLength(1);
  expect(sent[0].keepalive).toBe(true);
  expect(JSON.parse(String(sent[0].body))).toEqual({expectedRev: 7, schema: first});
  // Back again: the change isn't sent twice.
  read[0](Response.json({id: 'd', schema: first, rev: 8}));
  expect(await save).toMatchObject({rev: 8});

  // The server never confirmed the setup this one starts from.
  const second = saveDatabaseSchema(db, from(first), named('Second'));
  sendSchemaSaves();
  expect(sent).toHaveLength(1);
  read[1](Response.json({id: 'd', schema: first, rev: 8}));
  await second;
});

test('a change that fails at once is still noticed', async () => {
  const away = client(() => Promise.reject(new TypeError('Failed to fetch')));
  const changes = [
    () => saveDatabaseSchema(away, {id: 'd', schema: {properties: [], views: []}} as never, 'New name'),
    () => away.updateRow('d', 'r', {properties: {n: 1}}),
  ];
  for (const change of changes) {
    const field = document.body.appendChild(document.createElement('input'));
    field.onblur = () => { void change().catch(() => {}); };
    field.focus();
    expect(await leave()).toMatchObject({answer: 'failed'});
  }
});

test('a page save that is refused and tried again is no failure', async () => {
  const db = client(async () => new Response('{}', {status: log.length < 2 ? 503 : 200}));
  const log: string[] = [];
  let unsaved = true;
  undo.push(registerPageSaver('a', {
    resume() {}, leave() {}, hasUnsavedEdits: () => unsaved,
    async flush() { log.push('try'); await db.renamePage('a', 'Name'); unsaved = false; },
  }));
  expect(await leave()).toMatchObject({answer: 'saved'});
  expect(log).toHaveLength(2);
});

test('stops recordings and waits until their sound is stored', async () => {
  recording.stop.mockImplementation(() => { recording.storing = true; setTimeout(() => { recording.storing = false; }, 700); });
  const {answer, ms} = await leave();
  expect(answer).toBe('saved'); expect(ms).toBeGreaterThanOrEqual(700);
  recording.stop.mockImplementation(() => { recording.storing = true; });
  expect(await leave()).toMatchObject({answer: 'failed'});
  recording.stop.mockReset(); recording.storing = false;
});

test('a conflict that shows up during the save goes back to the person at once', async () => {
  undo.push(registerPageSaver('a', {
    resume() {}, leave() {}, hasUnsavedEdits: () => true,
    async flush() {
      await after(50);
      undo.push(registerPageDocActions('a', {exportKinds: [], runExport() {}, conflict: {exportLocal: async () => {}, reload: async () => {}, confirmLeave: async () => true}}));
    },
  }));
  const {answer, ms} = await leave();
  expect(answer).toBe('failed'); expect(ms).toBeLessThan(500);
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

  // Asked a second time in the same round, only something new is a question.
  const given = new Set<string>();
  confirmLeave.mockImplementation(async () => true);
  confirmLeave.mockClear();
  for (let i = 0; i < 2; i++) {
    const done = saveBeforeLeaving(undefined, given);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await done).toBe('saved');
  }
  expect(confirmLeave).toHaveBeenCalledTimes(1);
});
