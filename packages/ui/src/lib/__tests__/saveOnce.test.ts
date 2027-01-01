import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {DataClient} from '@book.dev/sdk';
import {saveOnce} from '../saveOnce';

const person = vi.hoisted(() => ({now: 'ann' as string | null}));
vi.mock('@/lib/person', () => ({lastPerson: () => person.now}));
beforeEach(() => { vi.useFakeTimers(); person.now = 'ann'; });
afterEach(() => { vi.useRealTimers(); });

/** What `press` sends, by key. The library isn't there while `down`. */
function library() {
  const keys: string[] = [];
  const state = {down: false};
  const client = {savePage: async ({idempotencyKey}: {idempotencyKey: string}) => {
    keys.push(idempotencyKey);
    if (state.down) throw new TypeError('Failed to fetch');
    return {id: idempotencyKey};
  }} as unknown as DataClient;
  const press = (action = 'new') => saveOnce(client, action, (once) => once.savePage({name: null, data: {} as never})).then(() => keys[keys.length - 1], () => keys[keys.length - 1]);
  return {state, press};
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
 *  again. A page that is saved with its id isn't made, and a page never gets a second database. */
function withoutKey(source: string): string[] {
  return [...source.matchAll(/([\w$]+|\))(?:\?|!)?\s*\??\.(savePage|createRow|createComment|createSuggestion)\(/g)].filter((call) => {
    if (call[1] === 'once') return false;
    let depth = 0;
    let end = call.index + call[0].length - 1;
    do depth += {'(': 1, ')': -1}[source[end++]] ?? 0; while (depth > 0 && end < source.length);
    const sent = source.slice(call.index + call[0].length, end);
    return !/\bidempotencyKey\b/.test(sent) && !(call[2] === 'savePage' && /^\{id[,:]/.test(sent));
  }).map((call) => call[0]);
}

it('recognises a call that would make the same thing twice', () => {
  expect(withoutKey('await client.savePage({name, data})')).toHaveLength(1);
  expect(withoutKey('data()\n  .createRow(db.id, {name: f(x)}); const idempotencyKey = 1')).toHaveLength(1);
  expect(withoutKey('client?.createComment({body})')).toHaveLength(1);
  expect(withoutKey('once.savePage({name}); client.savePage({id: page, name}); client.createRow(db, {name}, {idempotencyKey: key})')).toEqual([]);
});

const sources = import.meta.glob('../../../../{ui,app,web}/src/**/*.{ts,tsx}', {query: '?raw', import: 'default', eager: true}) as Record<string, string>;

it('nothing in the app makes something without one', () => {
  const files = Object.entries(sources).filter(([file]) => !/__tests__|\.test\./.test(file));
  for (const part of ['/saveOnce.ts', '/app/src/', '/web/src/']) expect(files.some(([file]) => file.includes(part)), part).toBe(true);
  const found = files.flatMap(([file, source]) => withoutKey(source).map((call) => `${file}: ${call}`));
  // A wrapper that sends on what it is given: its callers have the key.
  expect(found.filter((call) => !call.endsWith('/aiBridge.ts: client.savePage('))).toEqual([]);
});
