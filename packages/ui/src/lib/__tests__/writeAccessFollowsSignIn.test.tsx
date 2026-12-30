import type {PropsWithChildren} from 'react';
import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {setIdentityToken, type DataClient, type InstanceInfo} from '@book.dev/sdk';
import {PlatformCapabilitiesProvider} from '@/providers/PlatformCapabilitiesProvider';
import {personLeft, signInStarts} from '../person';
import {useCanWrite, useWriteAccess, type WriteAccess} from '../useCanWrite';

let client: DataClient;
vi.mock('@/data', () => ({useData: () => client}));

const jws = (sub: string, token = '1') => `${btoa('{"alg":"EdDSA"}')}.${btoa(JSON.stringify({iss: 'i', sub, token}))}.s`;
const signOut = () => { setIdentityToken(null); personLeft(); };
type Who = 'mira' | 'reader' | null;
/** Mira owns the library, a reader may look at it, and so may everybody else. */
const infoFor = (who: Who) => ({
  ownerSubject: 'i#mira', guestAccess: 'read', youRole: who === 'mira' ? 'owner' : who === 'reader' ? 'viewer' : null,
  you: who ? {verifiedVia: 'jws', subject: `i#${who}`} : {verifiedVia: 'guest'},
}) as unknown as InstanceInfo;

/** A library that answers only when it is told to, in any order. */
function library(connectionBaseUrl = 'https://books.example') {
  const asked: Array<{answer: (who: Who) => Promise<void>; fail: (error: Error) => Promise<void>}> = [];
  const own = {
    asked,
    connectionBaseUrl,
    getInstanceInfo: () => new Promise<InstanceInfo>((resolve, reject) => asked.push({
      answer: (who) => act(async () => resolve(infoFor(who))),
      fail: (error) => act(async () => reject(error)),
    })),
  };
  return own as typeof own & DataClient;
}
const refused = () => new Error('OpenBook request failed (401 Unauthorized)');

/** Everything the page was told, in order. */
function open(serverControls = false) {
  const seen: WriteAccess[] = [];
  const wrapper = ({children}: PropsWithChildren) => <PlatformCapabilitiesProvider value={serverControls ? {serverControls: {}} as never : {}}>{children}</PlatformCapabilitiesProvider>;
  const {result, rerender} = renderHook(() => {
    const access = useWriteAccess();
    if (seen[seen.length - 1] !== access) seen.push(access);
    return {access, editing: useCanWrite(), repair: useCanWrite({defaultWritable: false})};
  }, {wrapper});
  return {seen, rerender, now: () => result.current};
}
const change = (what: () => void) => act(async () => what());

beforeEach(() => { signOut(); });
afterEach(() => { cleanup(); signOut(); });

it('lets the owner edit once their sign-in arrives, and never says before that they can’t', async () => {
  const mine = client = library();
  const ready = signInStarts();
  const {seen, now} = open();
  await mine.asked[0].answer(null);
  expect(now()).toEqual({access: 'waiting', editing: false, repair: false});
  await change(() => { setIdentityToken(jws('mira')); ready(); });
  expect(mine.asked).toHaveLength(2);
  await mine.asked[1].answer('mira');
  expect(now()).toEqual({access: 'yes', editing: true, repair: true});
  expect(seen).toEqual(['waiting', 'yes']);
});

it('also when nobody knew that a sign-in was on its way', async () => {
  const mine = client = library();
  const {now} = open();
  await mine.asked[0].answer(null);
  expect(now().access).toBe('no');
  await change(() => setIdentityToken(jws('mira')));
  await mine.asked[1].answer('mira');
  expect(now().access).toBe('yes');
});

it('drops an answer from before the sign-in that arrives after the one to it', async () => {
  const mine = client = library();
  const {seen} = open();
  await change(() => setIdentityToken(jws('mira')));
  await mine.asked[1].answer('mira');
  await mine.asked[0].answer(null);
  expect(seen).toEqual(['waiting', 'yes']);
});

it('and a refusal from before it', async () => {
  const mine = client = library();
  const {seen} = open();
  await change(() => setIdentityToken(jws('mira')));
  await mine.asked[1].answer('mira');
  await mine.asked[0].fail(refused());
  expect(seen).toEqual(['waiting', 'yes']);
});

it('says so to somebody who only reads, and after a sign-in that didn’t work', async () => {
  const mine = client = library();
  const ready = signInStarts();
  const {seen} = open();
  await mine.asked[0].answer(null);
  expect(seen).toEqual(['waiting']);
  await change(ready);
  expect(seen).toEqual(['waiting', 'no']);
});

it('says so to somebody who isn’t signed in, where that is needed to get in', async () => {
  const mine = client = library();
  const ready = signInStarts();
  const {seen} = open();
  await mine.asked[0].fail(refused());
  expect(seen).toEqual(['waiting']); // a sign-in is on its way
  await change(ready);
  expect(seen).toEqual(['waiting', 'no']);
  await change(() => setIdentityToken(jws('mira')));
  await mine.asked[1].answer('mira');
  await change(() => setIdentityToken(null)); // away for a moment
  expect(seen).toEqual(['waiting', 'no', 'waiting', 'yes']);
  await change(signOut);
  await mine.asked[mine.asked.length - 1].fail(refused());
  expect(seen).toEqual(['waiting', 'no', 'waiting', 'yes', 'waiting', 'no']);
});

it.each([['answers strangers', () => infoFor(null)], ['refuses them', () => { throw refused(); }]])('doesn’t wait for good for a sign-in that never answers, and takes it when it does: a library that %s', async (_what, reply) => {
  vi.useFakeTimers();
  try {
    const mine = client = library();
    mine.getInstanceInfo = async () => reply();
    signInStarts(); // and nothing more is heard of it
    const {seen} = open();
    await act(async () => vi.advanceTimersByTimeAsync(9_900));
    expect(seen).toEqual(['waiting']);
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(seen).toEqual(['waiting', 'no']);
    mine.getInstanceInfo = async () => infoFor('mira');
    await change(() => setIdentityToken(jws('mira')));
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(seen[seen.length - 1]).toBe('yes');
  } finally { vi.useRealTimers(); }
});

it('asks again when the account is switched or signed out', async () => {
  setIdentityToken(jws('mira'));
  const mine = client = library();
  const {seen} = open();
  await mine.asked[0].answer('mira');
  await change(() => { signOut(); setIdentityToken(jws('reader')); });
  expect(seen).toEqual(['waiting', 'yes', 'waiting']);
  await mine.asked[1].answer('reader');
  await change(() => { signOut(); setIdentityToken(jws('mira')); });
  await mine.asked[2].answer('mira');
  await change(signOut);
  await mine.asked[3].answer(null);
  expect(seen).toEqual(['waiting', 'yes', 'waiting', 'no', 'waiting', 'yes', 'waiting', 'no']);
  expect(mine.asked).toHaveLength(4);
});

it('asks the library that is open', async () => {
  setIdentityToken(jws('mira'));
  const first = client = library();
  const {seen, rerender, now} = open();
  await first.asked[0].answer('mira');
  const second = client = library('https://other.example');
  rerender();
  expect(now().access).toBe('waiting');
  await second.asked[0].answer('reader');
  expect(now().access).toBe('no');
  client = first;
  rerender();
  expect(seen).toEqual(['waiting', 'yes', 'waiting', 'no', 'yes']);
});

it('asks again in a library that was closed when somebody signed in', async () => {
  const first = client = library();
  const {rerender, now} = open();
  await first.asked[0].answer(null);
  client = library('https://other.example');
  rerender();
  await change(() => setIdentityToken(jws('mira')));
  client = first;
  rerender();
  await act(async () => undefined);
  expect(first.asked).toHaveLength(2);
  await first.asked[1].answer('mira');
  expect(now().access).toBe('yes');
});

it('asks again once a refused sign-in is replaced', async () => {
  setIdentityToken(jws('mira', 'old'));
  const mine = client = library();
  const {seen} = open();
  await mine.asked[0].fail(refused());
  expect(seen).toEqual(['waiting']);
  await change(() => setIdentityToken(jws('mira', 'new')));
  await mine.asked[1].answer('mira');
  expect(seen).toEqual(['waiting', 'yes']);
});

it('interrupts nobody whose sign-in is renewed or away for a moment', async () => {
  setIdentityToken(jws('mira', 'old'));
  const mine = client = library();
  const {seen} = open();
  await mine.asked[0].answer('mira');
  await change(() => setIdentityToken(jws('mira', 'new')));
  const asked = mine.asked.length;
  await change(() => setIdentityToken(null));
  expect(mine.asked).toHaveLength(asked); // the library would answer for a stranger
  await change(() => setIdentityToken(jws('mira', 'newer')));
  for (const one of mine.asked.slice(1)) await one.answer('mira');
  expect(seen).toEqual(['waiting', 'yes']);
});

it('keeps on where everybody may write while somebody signs in', async () => {
  const mine = client = library();
  mine.getInstanceInfo = async () => ({...infoFor(null), ownerSubject: null, guestAccess: 'write'});
  const {seen} = open();
  await act(async () => undefined);
  await change(() => setIdentityToken(jws('mira')));
  expect(seen).toEqual(['waiting', 'yes']);
});

it('lets the owner edit on their own computer from the start', async () => {
  const mine = client = library('');
  const ready = signInStarts();
  const {seen} = open(true);
  await change(() => { setIdentityToken(jws('mira')); ready(); });
  await mine.asked[mine.asked.length - 1].answer('mira');
  await change(signOut);
  await mine.asked[mine.asked.length - 1].answer('mira');
  expect(seen).toEqual(['yes']);
});

it('lets somebody go on while the library can’t be reached, without its own yes', async () => {
  const mine = client = library();
  const {now} = open();
  await mine.asked[0].fail(new Error('offline'));
  expect(now()).toEqual({access: 'yes', editing: true, repair: false});
});

it('doesn’t stop them when their sign-in is renewed meanwhile', async () => {
  setIdentityToken(jws('mira', 'old'));
  const mine = client = library();
  const {seen} = open();
  await mine.asked[0].fail(new Error('offline'));
  for (const token of ['new', 'newer']) {
    await change(() => setIdentityToken(null));
    await change(() => setIdentityToken(jws('mira', token)));
    await mine.asked[mine.asked.length - 1].fail(new Error('offline'));
  }
  expect(seen).toEqual(['waiting', 'yes']);
  await change(() => { signOut(); setIdentityToken(jws('reader')); });
  await mine.asked[mine.asked.length - 1].answer('reader');
  expect(seen).toEqual(['waiting', 'yes', 'waiting', 'no']);
});

it('takes a library that doesn’t answer for one that can’t be reached, until it does', async () => {
  vi.useFakeTimers();
  try {
    const mine = client = library();
    const {seen, now} = open();
    await act(async () => vi.advanceTimersByTime(9_900));
    expect(seen).toEqual(['waiting']);
    await act(async () => vi.advanceTimersByTime(200));
    expect(now()).toEqual({access: 'yes', editing: true, repair: false});
    open(); // more of the page appears
    expect(mine.asked).toHaveLength(1);
    await mine.asked[0].answer('reader');
    expect(now().access).toBe('no');
  } finally { vi.useRealTimers(); }
});

it.each([
  ['nothing about who asks', {ownerSubject: null, guestAccess: 'write'}],
  ['nothing', undefined],
])('takes an answer that says %s for none', async (_what, answer) => {
  const mine = client = library();
  mine.getInstanceInfo = async () => answer as unknown as InstanceInfo;
  const {seen, now} = open();
  await act(async () => undefined);
  expect(seen).toEqual(['waiting', 'yes']);
  expect(now().repair).toBe(false);
});
