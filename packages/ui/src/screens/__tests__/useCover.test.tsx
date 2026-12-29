import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {setIdentityToken, type DataClient} from '@book.dev/sdk';
import {personLeft} from '@/lib/person';

let client: DataClient;
vi.mock('@/data', () => ({useData: () => client, useOptionalData: () => client}));
import {useCover} from '../useCover';

const jws = (sub: string) => `${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`;
const present = (sub: string | null) => act(async () => { setIdentityToken(null); personLeft(); if (sub) setIdentityToken(jws(sub)); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const PAGE = {id: 'p'};
const answer = vi.fn<() => Promise<unknown>>();
const closed = vi.fn();
/** The page while it holds text of Mira. `saved` ends that. */
const held = () => renderHook(({by}: {by?: string}) => useCover('p', by, closed), {initialProps: {by: 'i#mira'} as {by?: string}});
const saved = {by: undefined};

beforeEach(() => { vi.useFakeTimers(); answer.mockReset(); closed.mockClear(); client = {getPage: answer} as unknown as DataClient; });
afterEach(async () => { cleanup(); await present(null); vi.useRealTimers(); });

it('covers the page until the library says that this person can open it', async () => {
  await present('noor');
  let open!: (page: unknown) => void;
  answer.mockReturnValue(new Promise((resolve) => { open = resolve; }));
  const page = held();
  expect(page.result.current).toBe(true);
  await wait(60_000);
  expect(page.result.current).toBe(true);
  await act(async () => { open(PAGE); });
  expect(page.result.current).toBe(false);
  expect(answer).toHaveBeenCalledOnce();
  page.rerender(saved);
  expect(page.result.current).toBe(false);
});

it.each([['can’t open it', async () => null, 1], ['can’t be recognised', async () => { throw new Error('rejected (401)'); }, 3], ['asks a library that is away', async () => { throw new TypeError('Failed to fetch'); }, 3]])('and for as long as the person %s', async (_what, says, asked) => {
  await present('noor');
  answer.mockImplementation(says);
  const page = held();
  await wait(9_000);
  expect(page.result.current).toBe(true);
  expect(answer).toHaveBeenCalledTimes(asked);
  expect(closed).not.toHaveBeenCalled();
});

it('asks nothing while nobody is signed in, also about a page that is open to all', async () => {
  answer.mockResolvedValue(PAGE);
  const page = held();
  await wait(9_000);
  expect(page.result.current).toBe(true);
  expect(answer).not.toHaveBeenCalled();
});

it('an answer counts only for the person who asked', async () => {
  await present('noor');
  let open!: (page: unknown) => void;
  answer.mockReturnValueOnce(new Promise((resolve) => { open = resolve; })).mockResolvedValue(null);
  const page = held();
  await present('omar');
  await act(async () => { open(PAGE); });
  expect(page.result.current).toBe(true);
});

it('nor does one from while they were away for a moment; the question is asked again', async () => {
  await present('noor');
  let open!: (page: unknown) => void;
  answer.mockReturnValueOnce(new Promise((resolve) => { open = resolve; })).mockResolvedValue(PAGE);
  const page = held();
  await act(async () => { setIdentityToken(null); open(PAGE); });
  expect(page.result.current).toBe(true);
  await act(async () => { setIdentityToken(jws('noor')); });
  await wait(4_100);
  expect(page.result.current).toBe(false);
});

it('and not when that person comes back later', async () => {
  await present('noor');
  answer.mockResolvedValueOnce(PAGE).mockResolvedValue(null);
  const page = held();
  await wait(0);
  expect(page.result.current).toBe(false);
  await present('omar');
  await present('noor');
  expect(page.result.current).toBe(true);
});

it('is open to the person whose text it is, without a question', async () => {
  await present('noor');
  answer.mockResolvedValue(null);
  const page = held();
  await present('mira');
  expect(page.result.current).toBe(false);
  page.rerender(saved);
  answer.mockClear();
  await present('noor');
  expect(page.result.current).toBe(false); // nothing of hers is on it any more
  expect(answer).not.toHaveBeenCalled();
});

it.each([['noor', 'noor' as string | null], ['nobody', null]])('text that is saved after all doesn’t uncover it: %s can’t open the page, so it closes', async (_who, who) => {
  await present(who);
  answer.mockImplementation(async () => { if (!who) throw new Error('OpenBook request failed (401 Unauthorized)'); return null; });
  const page = held();
  await wait(0);
  expect(closed).not.toHaveBeenCalled();
  page.rerender(saved);
  expect(page.result.current).toBe(true);
  await wait(0);
  expect(page.result.current).toBe(true);
  expect(closed).toHaveBeenCalledOnce();
});

it('and it opens then if everybody can open it', async () => {
  answer.mockResolvedValue(PAGE);
  const page = held();
  page.rerender(saved);
  await wait(0);
  expect(page.result.current).toBe(false);
  expect(closed).not.toHaveBeenCalled();
});
