import {act, cleanup, render} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {LibraryOpening, WindowLibrary} from '@/providers';

const ada = {id: 'ada', accountUrl: 'https://account.book.pub', needsSignIn: false, identityOnly: false};
const h = vi.hoisted(() => ({
  account: {} as Record<string, unknown>,
  kept: [] as unknown[],
  askSignIn: (() => undefined) as (address: string) => void,
  open: undefined as unknown,
  only: undefined as unknown,
}));
const platform = {
  open: (opening: LibraryOpening) => (h.open as (one: LibraryOpening) => Promise<void>)(opening),
  only: (account: string | null) => (h.only as (one: string | null) => Promise<boolean>)(account),
  list: async () => h.kept as WindowLibrary[],
  onChange: () => () => undefined,
  onSignIn: (told: (address: string) => void) => { h.askSignIn = told; return () => undefined; },
};
vi.mock('@/providers', () => ({
  useOptionalAccount: () => h.account,
  useLibrary: () => ({libraries: [{id: 'r', name: 'Recipes', serverUrl: 'https://recipes.book.cloud', icon: ''}]}),
  usePlatformCapabilities: () => ({libraryWindows: platform}),
  useTranslation: () => ({t: (key: string) => key}),
  libraryHostLabel: (url: string) => new URL(url).host,
}));

import {LibraryWindows} from '../LibraryWindows';

const open = vi.fn<(opening: LibraryOpening) => Promise<void>>(async () => undefined);
const only = vi.fn<(account: string | null) => Promise<boolean>>(async () => true);
const signIn = vi.fn();
const kept = {address: 'https://recipes.book.cloud', name: 'Recipes', account: 'ada', open: false, again: true, cantReach: false};
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(h, {account: {activeAccountId: 'ada', accounts: [ada], signIn, signInPending: false, signedIn: null}, kept: [kept], open, only});
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

it('opens the windows again that were open, behind the main one, and only once', async () => {
  const {rerender} = render(<LibraryWindows />);
  await settle();
  expect(only).toHaveBeenCalledWith('ada');
  expect(open.mock.calls.map(([one]) => [one.address, one.account, one.behind])).toEqual([[kept.address, 'ada', true]]);
  h.account = {...h.account, activeAccountId: 'ben', accounts: [ada, {...ada, id: 'ben'}]};
  rerender(<LibraryWindows />);
  await settle();
  expect(only).toHaveBeenLastCalledWith('ben');
  expect(open).toHaveBeenCalledTimes(1);
});

it('opens none of them for somebody who is signed out', async () => {
  h.account = {...h.account, accounts: [{...ada, needsSignIn: true}]};
  render(<LibraryWindows />);
  await settle();
  expect(open).not.toHaveBeenCalled();
});

it('uses a sign-in only where it was made for', async () => {
  h.account = {...h.account, accounts: [{...ada, accountUrl: 'https://account.example'}]};
  render(<LibraryWindows />);
  await settle();
  expect(open.mock.calls[0][0].account).toBeNull();
});

it('signs in when a window asks, and then opens it', async () => {
  h.kept = [];
  h.account = {...h.account, activeAccountId: null, accounts: []};
  const {rerender} = render(<LibraryWindows />);
  await settle();
  act(() => h.askSignIn(kept.address));
  expect(signIn).toHaveBeenCalledTimes(1);
  h.account = {...h.account, signInPending: true};
  rerender(<LibraryWindows />);
  h.account = {...h.account, signInPending: false, activeAccountId: 'ada', accounts: [ada], signedIn: {name: 'Ada'}};
  rerender(<LibraryWindows />);
  await settle();
  expect(open.mock.calls.map(([one]) => [one.address, one.name, one.account, one.behind])).toEqual([[kept.address, 'Recipes', 'ada', false]]);
});

it('opens nothing after a sign-in that was given up', async () => {
  h.kept = [];
  h.account = {...h.account, activeAccountId: null, accounts: []};
  const {rerender} = render(<LibraryWindows />);
  act(() => h.askSignIn(kept.address));
  h.account = {...h.account, signInPending: true};
  rerender(<LibraryWindows />);
  h.account = {...h.account, signInPending: false};
  rerender(<LibraryWindows />);
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  h.account = {...h.account, activeAccountId: 'ada', accounts: [ada], signedIn: {name: 'Ada'}};
  rerender(<LibraryWindows />);
  await settle();
  expect(open).not.toHaveBeenCalled();
});
