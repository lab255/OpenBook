import {act, cleanup, render} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

const h = vi.hoisted(() => ({
  forwarding: {enabled: true, status: 'online'} as {enabled: boolean; status: string; waitsFor?: object | null},
  keepAwake: undefined as ((on: boolean) => Promise<void>) | undefined,
}));
vi.mock('@/providers', () => ({
  useForwarding: () => h.forwarding,
  usePlatformCapabilities: () => ({keepAwake: h.keepAwake}),
}));

import {KEEP_AWAKE_KEY, writeKeepAwake} from '@/lib/keepAwake';
import {KeepAwake} from '../KeepAwake';

const asked = vi.fn<(on: boolean) => Promise<void>>(async () => undefined);
const calls = () => asked.mock.calls.map(([on]) => on);

beforeEach(() => {
  vi.useFakeTimers();
  h.forwarding = {enabled: true, status: 'online'};
  h.keepAwake = asked;
  asked.mockClear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('asks for nothing unless the person chose it', () => {
  render(<KeepAwake />);
  vi.advanceTimersByTime(10 * 60_000);
  expect(calls()).toEqual([]);
});

it('asks again every minute, and stops at once when it is turned off', () => {
  writeKeepAwake(true);
  render(<KeepAwake />);
  expect(calls()).toEqual([true]);
  vi.advanceTimersByTime(2 * 60_000);
  expect(calls()).toEqual([true, true, true]);
  act(() => writeKeepAwake(false));
  vi.advanceTimersByTime(10 * 60_000);
  expect(calls()).toEqual([true, true, true, false]);
});

it('follows another window that turned it on or off', () => {
  render(<KeepAwake />);
  const elsewhere = (on: boolean) => act(() => {
    if (on) localStorage.setItem(KEEP_AWAKE_KEY, '1');
    else localStorage.removeItem(KEEP_AWAKE_KEY);
    window.dispatchEvent(new StorageEvent('storage', {key: KEEP_AWAKE_KEY}));
  });
  elsewhere(true);
  expect(calls()).toEqual([true]);
  elsewhere(false);
  expect(calls()).toEqual([true, false]);
});

it.each([
  ['the address is turned off', {enabled: false, status: 'offline'}],
  ['it stopped for good', {enabled: true, status: 'offline'}],
  ['it waits for its account, though the old connection still tries', {enabled: true, status: 'stalled', waitsFor: {reason: 'signIn', account: 'mira@example.com', id: 'mira'}}],
])('lets the Mac sleep when %s', (_words, next) => {
  writeKeepAwake(true);
  const {rerender} = render(<KeepAwake />);
  h.forwarding = next;
  rerender(<KeepAwake />);
  vi.advanceTimersByTime(10 * 60_000);
  expect(calls()).toEqual([true, false]);
});

it.each(['connecting', 'reconnecting', 'stalled'])('keeps it awake while the connection is %s, so that it can come back', (status) => {
  writeKeepAwake(true);
  const {rerender} = render(<KeepAwake />);
  h.forwarding = {enabled: true, status};
  rerender(<KeepAwake />);
  expect(calls()).toEqual([true]);
});

it('lets the Mac sleep when the library is closed', () => {
  writeKeepAwake(true);
  render(<KeepAwake />).unmount();
  expect(calls()).toEqual([true, false]);
});

it('does nothing where the app can’t do it, and a refusal breaks nothing', async () => {
  writeKeepAwake(true);
  h.keepAwake = undefined;
  render(<KeepAwake />);
  cleanup();
  h.keepAwake = vi.fn(async () => { throw new Error('no'); });
  render(<KeepAwake />).unmount();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.keepAwake).toHaveBeenCalledTimes(2);
});
