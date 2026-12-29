import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {FetchLike} from '@book.dev/sdk';
import {librarySwitch} from '../webSwitch';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('gives up on a library that doesn’t answer, ends that request, and goes on with the next', async () => {
  let off = true;
  let stuck: AbortSignal | null = null;
  const localFetch: FetchLike = async (_input, init) => {
    if (!stuck) {
      stuck = init!.signal!;
      return await new Promise<Response>((_resolve, reject) => stuck!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    }
    if (init?.method === 'PUT') off = (JSON.parse(String(init.body)) as {webAddressOff: boolean}).webAddressOff;
    return new Response(JSON.stringify({webAddressOff: off}));
  };
  const web = librarySwitch(() => null, localFetch);
  const first = web.turnOff().then(() => null, (error: unknown) => error);
  const next = web.turnOn();
  await vi.advanceTimersByTimeAsync(9_900);
  expect(stuck!.aborted).toBe(false);
  expect(off).toBe(true);
  await vi.advanceTimersByTimeAsync(200);
  expect(stuck!.aborted).toBe(true);
  expect(await first).toMatchObject({name: 'TimeoutError'}); // which is tried again
  await next;
  expect(off).toBe(false);
});
