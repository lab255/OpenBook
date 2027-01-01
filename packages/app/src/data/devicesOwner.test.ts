import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {keepDevicesOwner} from './devicesOwner';

const h = vi.hoisted(() => ({
  answer: (() => 200) as (owner: string | null) => number | Promise<number>,
  said: [] as Array<string | null>,
  looked: 0,
  /** What the door and the library were told, in order. */
  order: [] as string[],
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args?: {waits: boolean}) => {
    if (command === 'direct_look') h.looked++;
    else h.order.push(`${command} ${args?.waits}`);
  },
}));
vi.mock('@book.dev/ui', () => ({useAccount: vi.fn()}));
vi.mock('./ipc', () => ({
  tauriFetch: async (_path: string, init: RequestInit) => {
    const {devicesOwner} = JSON.parse(init.body as string) as {devicesOwner: string | null};
    expect(new Headers(init.headers).has('X-OpenBook-Identity')).toBe(devicesOwner !== null);
    h.said.push(devicesOwner);
    h.order.push(`library ${devicesOwner}`);
    return new Response(null, {status: await h.answer(devicesOwner)});
  },
}));

const part = (value: object): string => btoa(JSON.stringify(value)).replace(/=+$/, '');
const signIn = (sub: string): string => `${part({alg: 'EdDSA', typ: 'JWT'})}.${part({iss: 'https://a.example', sub, exp: 4e9, iat: 1})}.AA`;
const who = (sub: string): string => `https://a.example#${sub}`;
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

let kept: ReturnType<typeof keepDevicesOwner>;
let inUse: string | null;
const both = [who('ada'), who('ben')];
const start = (here: Array<string | null> = both) => { kept = keepDevicesOwner(async () => inUse && signIn(inUse), here); };

beforeEach(() => {
  vi.useFakeTimers();
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  Object.assign(h, {answer: () => 200, said: [], looked: 0, order: []});
  inUse = 'ada';
  start();
});
afterEach(() => {
  kept.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('tells the library once that its owner is signed in, and that they signed out', async () => {
  kept.inUse(true);
  await settle(600_000);
  expect([h.said, h.looked]).toEqual([[who('ada')], 1]);
  inUse = null;
  kept.left(who('ada'));
  kept.inUse(false);
  await settle(600_000);
  expect([h.said, h.looked]).toEqual([[who('ada'), null], 2]);
});

it('doesn’t give up on a sign-out that the library hasn’t heard, also after a restart', async () => {
  kept.inUse(true);
  await settle();
  h.answer = () => { throw new Error('not there'); };
  inUse = null;
  kept.left(who('ada'));
  kept.inUse(false);
  await settle(12_000);
  expect(h.said).toEqual([who('ada'), null, null, null, null]);
  kept.stop();
  h.said = [];
  h.answer = () => 200;
  start();
  kept.inUse(false);
  await settle(60_000);
  expect(h.said).toEqual([null]);
});

it('says it last when they sign out while the library is being told', async () => {
  let go: (status: number) => void = () => undefined;
  h.answer = (owner) => (owner ? new Promise((done) => { go = done; }) : 200);
  kept.inUse(true);
  await settle();
  inUse = null;
  kept.left(who('ada'));
  kept.inUse(false);
  go(200);
  await settle(600_000);
  expect(h.said).toEqual([who('ada'), null]);
});

it('goes by the owner, whichever account is in use or signs out', async () => {
  h.answer = (owner) => (owner === null || owner === who('ada') ? 200 : 403);
  kept.inUse(true);
  await settle();
  inUse = 'ben';
  kept.inUse(true);
  await settle();
  kept.left(who('ben'));
  await settle();
  expect(h.said).toEqual([who('ada'), who('ben')]);
  kept.left(who('ada')); // not in use, but signed in until now
  await settle();
  expect(h.said).toEqual([who('ada'), who('ben'), null, who('ben')]);
});

it('tells it again later if they weren’t the owner yet', async () => {
  h.answer = () => 403;
  kept.inUse(true);
  await settle();
  h.answer = () => 200;
  await settle(60_000);
  await settle(600_000);
  expect(h.said).toEqual([who('ada'), who('ada')]);
});

it('keeps a sign-out for a library that was started without a door', async () => {
  kept.inUse(true);
  await settle();
  h.answer = () => 404;
  inUse = null;
  kept.left(who('ada'));
  kept.inUse(false);
  await settle(1_000);
  expect(h.said[0]).toBe(who('ada'));
  expect(new Set(h.said.slice(1))).toEqual(new Set([null]));
  kept.stop();
  h.said = [];
  h.answer = () => 200;
  start(); // the app is started again, and the library with a door
  kept.inUse(false);
  await settle(600_000);
  expect(h.said).toEqual([null]);
});

it('tells a library again that had no door when its owner signed in', async () => {
  h.answer = () => 404;
  kept.inUse(true);
  await settle(1_000);
  h.answer = () => 200;
  await settle(600_000);
  expect(h.said).toEqual([who('ada'), who('ada')]);
});

it('says at once that they signed out, also while the account service gives no answer', async () => {
  kept.inUse(true);
  await settle();
  const hangs = keepDevicesOwner(() => new Promise(() => undefined), both);
  hangs.inUse(true);
  await settle(1_000);
  hangs.left(who('ada'));
  await settle();
  expect(h.said).toEqual([who('ada'), null]);
  hangs.stop();
});

it('asks the account service again when it gives no answer', async () => {
  const ask = vi.fn(() => new Promise<string | null>(() => undefined));
  const hangs = keepDevicesOwner(ask, both);
  hangs.inUse(true);
  await settle(80_000);
  expect(ask).toHaveBeenCalledTimes(2);
  hangs.stop();
});

const WAITS = 'direct_sign_out_waits true';
const NONE_WAITS = 'direct_sign_out_waits false';

it('lets the door open after a start, also without a library or a sign-in that works', async () => {
  h.answer = () => { throw new Error('not there'); };
  kept.inUse(false);
  await settle();
  expect(h.order).toEqual([NONE_WAITS]);
});

it('closes the door before the library hears of a sign-out, and until it has', async () => {
  kept.inUse(true);
  await settle();
  let heard: (status: number) => void = () => undefined;
  h.answer = (owner) => (owner ? 200 : new Promise((resolve) => { heard = resolve; }));
  h.order = [];
  kept.left(who('ada'));
  expect(h.order).toEqual([WAITS]); // at once
  await settle(1_000);
  expect(h.order.at(-1)).toBe('library null');
  expect(h.order).not.toContain(NONE_WAITS);
  heard(503);
  await settle(1_000);
  expect(h.order).not.toContain(NONE_WAITS);
  await settle(5_000);
  kept.inUse(false);
  heard(200);
  await settle();
  expect(h.order.at(-1)).toBe(NONE_WAITS);
});

it('keeps the door closed after a start while a sign-out waits', async () => {
  kept.inUse(true);
  await settle();
  h.answer = () => { throw new Error('not there'); };
  kept.left(who('ada'));
  await settle();
  kept.stop();
  h.order = [];
  start();
  kept.inUse(false);
  await settle(20_000);
  expect(h.order[0]).toBe(WAITS);
  expect(h.order).not.toContain(NONE_WAITS);
});

it('notices at the start that the account it told of isn’t here any more', async () => {
  kept.inUse(true);
  await settle();
  for (const here of [[who('ben')], [null]]) {
    localStorage.setItem('openbook.devicesOwner', who('ada'));
    kept.stop();
    h.order = [];
    start(here);
    kept.inUse(false);
    await settle(60_000);
    expect(h.order).toEqual([WAITS, 'library null', NONE_WAITS]);
  }
  kept.stop();
  localStorage.setItem('openbook.devicesOwner', who('ada'));
  h.order = [];
  start([who('ben'), who('ada')]);
  kept.inUse(false); // such as when their sign-in has expired
  await settle(60_000);
  expect(h.order).toEqual([NONE_WAITS]);
});

it('tells the library that nobody is signed in when there is no account at all', async () => {
  kept.stop();
  h.answer = () => { throw new Error('not there'); };
  start([]);
  kept.inUse(false);
  await settle(20_000);
  expect(h.order).not.toContain(NONE_WAITS);
  h.answer = () => 200;
  await settle(5_000);
  expect(h.said.at(-1)).toBeNull();
  expect(h.order.at(-1)).toBe(NONE_WAITS);
  inUse = 'ada'; // and then somebody signs in
  kept.inUse(true);
  await settle();
  expect(h.said.at(-1)).toBe(who('ada'));
});
