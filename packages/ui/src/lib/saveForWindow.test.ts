// @ts-expect-error -- Vitest runs in Node; the browser package omits Node ambient types.
import {readFileSync} from 'node:fs';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {HttpDataClient, pendingWrites} from '@book.dev/sdk';
import {saveDatabaseSchema, schemaSaves} from '@/components/database/saveDatabaseSchema';
import {saveWhenPageCloses} from './leaveBrowserPage';
import {registerPageDocActions} from './pageDocActions';
import {registerPageSaver} from './pageSaveStatus';

// The app hands these texts to the page in its window, so they run as text here too. The window
// puts in the capital words (src-tauri/src/library_window/mod.rs).
const script = (name: string): string => readFileSync(`../app/src-tauri/src/library_window/${name}.js`, 'utf8');
const AsyncFunction = (async () => {}).constructor as new (body: string) => () => Promise<string>;
const fill = (text: string, words: Record<string, unknown>) => Object.entries(words).reduce((all, [word, value]) => all.split(word).join(String(value)), text);

/** What the library has been asked, and hasn't answered yet. */
let waiting: Array<{what: string; answer: (status?: number) => void}>;
const undo: Array<() => void> = [];
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const answerAll = (status?: number) => waiting.splice(0).forEach(({answer}) => answer(status));
const schema = {properties: [{id: 'c', name: 'Old', type: 'text' as const}], views: []};
const stored = {id: 'd', pageId: 'p', name: 'T', schema, rev: 1};
const addRow = () => void new HttpDataClient('http://library').createRow('d', {name: 'Bread'}).catch(() => {});
const addColumn = () => {
  document.body.click();
  void saveDatabaseSchema(new HttpDataClient('http://library'), stored as never, {...schema, properties: [...schema.properties, {id: 'n', name: 'New', type: 'text'}]}).catch(() => {});
};

let run = 0;
/** The window's side: asks for one state after the other until it has the answer. */
async function save(round = 1000 + run) {
  const id = run += 1, states: string[] = [];
  const done = (async () => {
    do {
      states.push(await new AsyncFunction(fill(script('save'), {RUN: id, ROUND: round, SEEN: states.length}))());
    } while (['asking', 'saving'].includes(states[states.length - 1]));
  })();
  return {states, done};
}
/** Saves while the library doesn't answer, and says how that ends. */
async function saved(ms = 4000) {
  const {states} = await save();
  await pass(ms);
  return states.join(' ');
}

/** `tells`: whether it asks by itself about text that isn't saved, as from 4.9.2 on. */
function page(newVersion: boolean, tells = true) {
  delete window.openbookSave;
  sessionStorage.clear();
  // eslint-disable-next-line no-new-func
  new Function(fill(script('start'), {LOOK: '{"theme": "dark", "openbook.appearance": null}'}))();
  if (!newVersion) sessionStorage.clear(); // An older library doesn't look for the mark.
  if (tells) undo.push(saveWhenPageCloses());
}
beforeEach(() => {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance']});
  vi.setSystemTime(Date.now());
  vi.advanceTimersByTime(100); // A page has been there a moment when somebody types.
  waiting = [];
  // Each test is a new page for the script.
  const own = Object.defineProperty.bind(Object);
  vi.spyOn(Object, 'defineProperty').mockImplementation((on, name, how) => own(on, name, name === 'openbookSent' ? {...how, configurable: true} : how));
  vi.stubGlobal('fetch', vi.fn((to: string, how: RequestInit = {}) => new Promise<Response>((resolve) => {
    waiting.push({what: `${how.method ?? 'GET'} ${new URL(to).pathname}`, answer: (status = 200) => resolve(Response.json({...stored, rev: 2}, {status}))});
  })));
  window.fetch = globalThis.fetch;
});
afterEach(async () => {
  for (let i = 0; i < 5; i++) { answerAll(); await pass(200); }
  undo.splice(0).forEach((one) => one());
  document.body.replaceChildren();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

test.each([['a library that knows the window', true], ['an older library', false]])('%s: nothing to save, a new row, a new column', async (_, newVersion) => {
  page(newVersion);
  expect(localStorage.getItem('theme')).toBe('dark');
  expect(window.openbookSave !== undefined).toBe(newVersion);
  expect(await saved(300)).toBe('saving saved');

  addRow();
  expect(await saved()).toBe('saving failed');
  answerAll();
  expect(await saved(300)).toBe('saving saved');

  // The change itself only follows the answer to a read.
  addColumn();
  expect(await saved()).toBe('saving failed');
  const {states} = await save();
  await pass(200);
  expect(waiting.map(({what}) => what)).toEqual(['GET /api/databases/d']);
  answerAll();
  await pass(50);
  expect(waiting.map(({what}) => what)).toEqual(['PATCH /api/databases/d']);
  expect(states).toEqual(['saving']);
  answerAll();
  await pass(400);
  expect(states).toEqual(['saving', 'saved']);
  expect([pendingWrites().length, schemaSaves.running()]).toEqual([0, false]);

  addRow();
  const refused = await save();
  await pass(200);
  answerAll(500);
  await pass(300);
  expect(refused.states).toEqual(['saving', 'failed']);
});

test('an open page saves its text, also for an older library', async () => {
  for (const newVersion of [true, false]) {
    page(newVersion);
    let unsaved = true, stop = false;
    undo.push(registerPageSaver('p', {
      resume() {}, leave() {}, hasUnsavedEdits: () => unsaved,
      flush: () => new Promise((done, fail) => { setTimeout(() => { if (stop) return fail(new Error('offline')); unsaved = false; done(); }, 300); }),
    }));
    expect(await saved(1000)).toBe('saving saved');
    [unsaved, stop] = [true, true];
    expect(await saved()).toBe('saving failed');
    stop = false;
    undo.splice(0).forEach((one) => one());
  }
});

const type = (html: string, field = 'input, textarea, p') => {
  document.body.innerHTML = html;
  const typed = document.body.querySelector<HTMLElement>(field)!;
  typed.focus();
  typed.dispatchEvent(new Event('input', {bubbles: true}));
  return typed;
};

test('before 4.9.2: text counts as saved once something reached the library', async () => {
  page(false, false);
  type('<p contenteditable tabindex="0"></p>');
  expect(await saved()).toBe('saving failed');
  setTimeout(addRow, 500);
  setTimeout(answerAll, 800);
  expect(await saved(1200)).toBe('saving saved');
});

test.each([
  ['a search', '<input type="search">'], ['the search in a table', '<label><svg class="lucide lucide-search"></svg><input></label>'], ['a question to the AI', '<textarea data-agent-input></textarea>'],
])('before 4.9.2: %s is never unsaved', async (_, html) => {
  page(false, false);
  type(html);
  expect(await saved(300)).toBe('saving saved');
});

test('before 4.9.2: a field that sends nothing when it is left stores nothing', async () => {
  page(false, false);
  type('<input>');
  expect(await saved(1400)).toBe('saving');
  await pass(3000);
  expect(await saved(300)).toBe('saving saved');

  // It is gone without having been left, as with Escape.
  type('<input>').remove();
  await pass(2000);
  expect(await saved(300)).toBe('saving saved');

  // One that stores sends it now, and the window waits for that.
  const cell = type('<input>');
  cell.addEventListener('blur', addRow);
  const {states} = await save();
  await pass(1800);
  expect([waiting.length, states]).toEqual([1, ['saving']]);
  answerAll();
  await pass(300);
  expect(states).toEqual(['saving', 'saved']);

  // What was refused is still only in the page.
  type('<input>').addEventListener('blur', addRow);
  (document.activeElement as HTMLElement).blur();
  await pass(100);
  answerAll(500);
  await pass(5000);
  expect(await saved()).toBe('saving failed');
});

test('from 4.9.2 on the page says itself what is unsaved', async () => {
  page(false);
  type('<p contenteditable tabindex="0"></p>');
  expect(await saved(300)).toBe('saving saved');
  type('<input>');
  expect(await saved(300)).toBe('saving saved');
});

test('a question in the page is one state, and is asked once in a round', async () => {
  page(true);
  let choose!: (leaves: boolean) => void;
  const confirmLeave = vi.fn(() => new Promise<boolean>((resolve) => { choose = resolve; }));
  undo.push(registerPageDocActions('a', {exportKinds: [], runExport() {}, conflict: {exportLocal: async () => {}, reload: async () => {}, confirmLeave}}));
  for (const [round, leaves, rest] of [[1, false, ['stay']], [2, true, ['saving', 'saved']]] as const) {
    const {states} = await save(round);
    await pass(60_000);
    expect(states).toEqual(['asking']);
    choose(leaves);
    await pass(200);
    expect(states).toEqual(['asking', ...rest]);
  }
  const again = await save(2);
  await pass(200);
  expect(again.states).toEqual(['saving', 'saved']);
  expect(confirmLeave).toHaveBeenCalledTimes(2);
});
