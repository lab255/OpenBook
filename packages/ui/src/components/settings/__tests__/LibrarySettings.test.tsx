import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {getServerToken, getServerUrlOverride, setServerToken, setServerUrlOverride} from '@book.dev/sdk';
import LibrarySettings from '../LibrarySettings';
import {I18nProvider, LibraryProvider} from '@/providers';

vi.mock('@/lib/leaveBrowserPage', () => ({useReloadAfterSaving: () => async (change: () => void) => change()}));
vi.mock('@/components/LibraryStatusDot', () => ({LibraryStatusDot: () => null}));
vi.mock('@/providers', async (original) => ({...await original<typeof import('@/providers')>(), useConfirm: () => async () => true}));

const [one, two] = ['https://one.example', 'https://two.example'];
beforeEach(() => {
  localStorage.clear();
  setServerUrlOverride(one);
  setServerToken(one, 'key of one');
  setServerToken(two, 'key of two');
  render(<I18nProvider><LibraryProvider><LibrarySettings /></LibraryProvider></I18nProvider>);
});
afterEach(() => {
  cleanup();
  setServerUrlOverride(null);
  localStorage.clear();
});
const key = () => document.querySelector<HTMLInputElement>('input[type=password]')!;
const address = () => screen.getByDisplayValue<HTMLInputElement>(/^https:..one/);

it('shows the access key of the server whose address is in the field, and no other one', () => {
  const field = address();
  expect(key().value).toBe('key of one');
  fireEvent.change(field, {target: {value: 'https://one.example/books'}});
  expect(key().value).toBe('key of one');
  fireEvent.change(field, {target: {value: 'http://one.example'}});
  expect(key().value).toBe('');
  fireEvent.change(field, {target: {value: two}});
  expect(key().value).toBe('key of two');
});

it('connects to another address without the access key of the one before, and forgets that', async () => {
  const field = address();
  fireEvent.change(field, {target: {value: 'https://three.example'}});
  fireEvent.blur(field);
  expect([getServerUrlOverride(), getServerToken(one)]).toEqual([one, 'key of one']); // not connected yet
  fireEvent.click(screen.getByRole('button', {name: 'Reconnect'}));
  await waitFor(() => expect(getServerUrlOverride()).toBe('https://three.example'));
  expect([getServerToken('https://three.example'), getServerToken(one), getServerToken(two)]).toEqual([null, null, 'key of two']);
});

it('stores a typed access key for the address beside it', async () => {
  fireEvent.change(key(), {target: {value: ' a new one '}});
  fireEvent.click(screen.getByRole('button', {name: 'Reconnect'}));
  await waitFor(() => expect(getServerToken(one)).toBe('a new one'));
  fireEvent.change(key(), {target: {value: ''}});
  fireEvent.click(screen.getByRole('button', {name: 'Reconnect'}));
  await waitFor(() => expect(getServerToken(one)).toBeNull());
  expect(getServerToken(two)).toBe('key of two');
});
