import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {keepDevicesOwner} from './devicesOwner';

const h = vi.hoisted(() => ({
  answer: (() => 200) as (owner: string | null) => number | Promise<number>,
  said: [] as Array<string | null>,
  looked: 0,
}));
vi.mock('@tauri-apps/api/core', () => ({invoke: async () => void h.looked++}));
vi.mock('@book.dev/ui', () => ({useAccount: vi.fn()}));
vi.mock('./ipc', () => ({
  tauriFetch: async (_path: string, init: RequestInit) => {
    const {devicesOwner} = JSON.parse(init.body as string) as {devicesOwner: string | null};
    expect(new Headers(init.headers).has('X-OpenBook-Identity')).toBe(devicesOwner !== null);
    h.said.push(devicesOwner);
    return new Response(null, {status: await h.answer(devicesOwner)});
  },
}));

const part = (value: object): string => btoa(JSON.stringify(value)).replace(/=+$/, '');
const signIn = (sub: string): string => `${part({alg: 'EdDSA', typ: 'JWT'})}.${part({iss: 'https://a.example', sub, exp: 4e9, iat: 1})}.AA`;
const who = (sub: string): string => `https://a.example#${sub}`;
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

let kept: ReturnType<typeof keepDevicesOwner>;
let inUse: string | null;
const start = () => { kept = keepDevicesOwner(async () => inUse && signIn(inUse)); };

beforeEach(() => {
  vi.useFakeTimers();
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  Object.assign(h, {answer: () => 200, said: [], looked: 0});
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

it('leaves a library alone that lets no computers in', async () => {
  h.answer = () => 404;
  kept.inUse(true);
  await settle(600_000);
  kept.left(who('ada'));
  await settle(600_000);
  expect(h.said).toEqual([who('ada')]);
});
