import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {DataClient} from '@book.dev/sdk';
import {signingOut} from '../person';
import {recordRecent} from '../recents';
import {saveOnce} from '../saveOnce';

const person = vi.hoisted(() => ({now: 'ann' as string | null}));
vi.mock('@/lib/person', async (original) => ({...await original<object>(), lastPerson: () => person.now}));
beforeEach(() => { vi.useFakeTimers(); person.now = 'ann'; });
afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

/** What `press` sends, by key. The library isn't there while `down`. */
function library() {
  const keys: string[] = [];
  const state = {down: false};
  const client = {savePage: async ({idempotencyKey}: {idempotencyKey: string}) => {
    keys.push(idempotencyKey);
    if (state.down) throw new TypeError('Failed to fetch');
    return {id: idempotencyKey};
  }} as unknown as DataClient;
  const press = (action = 'new', goesOn = false) => saveOnce(client, action, (once) => once.savePage({name: null, data: {} as never}), goesOn).then(() => keys[keys.length - 1], () => keys[keys.length - 1]);
  return {state, press, client};
}

it('goes on with what failed until it succeeds, and then starts anew', async () => {
  const {state, press} = library();
  state.down = true;
  const first = await press();
  expect(await press()).toBe(first);
  state.down = false;
  expect(await press()).toBe(first);
  expect(await press()).not.toBe(first);
});

it('is something new for another action, another person, or after ten minutes', async () => {
  const {state, press} = library();
  state.down = true;
  const first = await press();
  expect(await press('other')).not.toBe(first);
  person.now = 'ben';
  expect(await press()).not.toBe(first);
  person.now = 'ann';
  vi.advanceTimersByTime(9 * 60_000);
  expect(await press()).toBe(first);
  vi.advanceTimersByTime(10 * 60_000);
  expect(await press()).not.toBe(first);
});

it('goes on with an unfinished import, also if its first page was opened', async () => {
  const {state, press} = library();
  state.down = true;
  const first = await press();
  state.down = false;
  recordRecent(first);
  expect(await press('new', true)).toBe(first);
});

it('forgets all of it at a sign-out, also what fails only then', async () => {
  const {state, press} = library();
  state.down = true;
  const first = await press();
  const second = press('other');
  signingOut();
  const other = await second;
  expect(await press()).not.toBe(first);
  expect(await press('other')).not.toBe(other);
});

it('lets go of old ones when something else is made', async () => {
  const forgotten = vi.fn();
  const {state, press, client} = library();
  state.down = true;
  // Whoever still has the old one asks it to start again.
  await saveOnce(client, 'old', async (_, repeat) => { repeat.again = forgotten; throw new Error('x'); }).catch(() => undefined);
  vi.advanceTimersByTime(11 * 60_000);
  await press();
  vi.setSystemTime(Date.now() - 11 * 60_000); // even if it were young again
  await saveOnce(client, 'old', async () => undefined);
  expect(forgotten).not.toHaveBeenCalled();
});

it('keeps two that were pressed at once apart', async () => {
  const {state, press} = library();
  state.down = true;
  const both = await Promise.all([press(), press()].map((pressed) => pressed));
  state.down = false;
  const again = [await press(), await press()];
  expect(new Set(again).size).toBe(2);
  expect(both.every((key: string) => again.includes(key))).toBe(true);
});

/** Calls that make something in a library, without a key that stays the same when it is sent
 *  again. A page that is saved with its id isn't made. Also finds a method that is taken out of
 *  the library first, and something else that is called `once`.
 *
 *  Not found: a function parameter called `once` that isn't from `saveOnce`, a library that is
 *  used under a computed name, what the SDK makes (`repeat.test.ts` goes through the templates
 *  and imports), and `importLibrary`. A library knows a bundle by what is in it, so whoever
 *  builds one has to send the same again, as `writeViaBundle` does. */
const MAKES = 'savePage|createRow|createDatabase|createComment|createSuggestion';
function withoutKey(source: string): string[] {
  const calls = [...source.matchAll(new RegExp(`([\\w$]+|\\))(?:\\?|!)?\\s*\\??\\.(${MAKES})(?:<[^()]*>)?\\(`, 'g'))].filter((call) => {
    if (call[1] === 'once') return false;
    let depth = 0;
    let end = call.index + call[0].length - 1;
    do depth += {'(': 1, ')': -1}[source[end++]] ?? 0; while (depth > 0 && end < source.length);
    const sent = source.slice(call.index + call[0].length, end);
    return !/\bidempotencyKey\b/.test(sent) && !(call[2] === 'savePage' && /^\{id[,:]/.test(sent));
  });
  const takenOut = source.matchAll(new RegExp(`[\\w$)]\\??\\.(?:${MAKES})\\b(?!\\s*[(<:'])|\\{[^{}]*\\b(?:${MAKES})\\b[^{}:]*\\}\\s*=(?!>)`, 'g'));
  const others = !new RegExp(`\\bonce\\.(?:${MAKES})\\b`).test(source) ? [] : source.matchAll(/\b(?:const|let|var)\s+once\b(?!\s*=\s*\w+\.through\()/g);
  return [...calls, ...takenOut, ...others].map((found) => found[0]);
}

it('recognises a call that would make the same thing twice', () => {
  for (const twice of [
    'await client.savePage({name, data})',
    'data()\n  .createRow(db.id, {name: f(x)}); const idempotencyKey = 1',
    'client?.createComment({body})',
    'client.createDatabase({pageId, schema})',
    'client.savePage<Page>({name})',
    'const make = client.savePage;',
    'const {getPage, createRow} = client;',
    'const once = client; once.savePage({name})',
  ]) expect(withoutKey(twice), twice).toHaveLength(1);
  expect(withoutKey('const once = repeat.through(client, true); once.savePage({name}); client.savePage({id: page, name}); client.createRow(db, {name}, {idempotencyKey: key})')).toEqual([]);
});

const sources = import.meta.glob('../../../../{ui,app,web}/src/**/*.{ts,tsx}', {query: '?raw', import: 'default', eager: true}) as Record<string, string>;

it('nothing in the app makes something without one', () => {
  const files = Object.entries(sources).filter(([file]) => !/__tests__|\.test\./.test(file));
  for (const part of ['/saveOnce.ts', '/app/src/', '/web/src/']) expect(files.some(([file]) => file.includes(part)), part).toBe(true);
  const found = files.flatMap(([file, source]) => withoutKey(source).map((call) => `${file}: ${call}`));
  const fine = [
    '/aiBridge.ts: client.savePage(', // sends on what it is given: its callers have the key
    // A page holds one database, so these can't make a second one.
    '/aiBridge.ts: client.createDatabase(', '/NavigationProvider.tsx: ).createDatabase(',
    '/FormBuilder.tsx: library.createDatabase(', // goes through `saveOnce`
  ];
  expect(found.filter((call) => !fine.some((one) => call.endsWith(one)))).toEqual([]);
});
