import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {getServerToken, getServerUrlOverride, setServerToken, setServerUrlOverride} from '@book.dev/sdk';
import type {DataClient, InstanceInfo} from '@book.dev/sdk';
import {DataProvider} from '@/data/DataProvider';
import {setHereName} from '@/lib/libraryName';
import LibrarySettings from '../LibrarySettings';
import LibraryNames from '@/components/LibraryNames';
import {ToastHost} from '@/components/ui/toast';
import {LIBRARIES_KEY} from '@/providers/LibraryProvider';
import {I18nProvider, LibraryProvider} from '@/providers';

vi.mock('@/lib/leaveBrowserPage', () => ({useReloadAfterSaving: () => async (change: () => void) => change()}));
vi.mock('@/components/LibraryStatusDot', () => ({LibraryStatusDot: () => null}));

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
  setHereName(null, false);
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

const setInstancePolicy = vi.fn(async ({name}: {name?: string | null}) => ({name}));
const openHere = async (info: Partial<InstanceInfo>): Promise<HTMLInputElement> => {
  cleanup();
  setServerUrlOverride(null);
  localStorage.clear();
  const data = {getInstanceInfo: async () => info, setInstancePolicy} as unknown as DataClient;
  render(<I18nProvider><DataProvider client={data}><LibraryProvider><LibrarySettings /></LibraryProvider></DataProvider></I18nProvider>);
  await act(async () => undefined);
  return screen.getAllByRole<HTMLInputElement>('textbox', {name: 'Name'})[0];
};
const give = (field: HTMLInputElement, name: string): void => {
  fireEvent.change(field, {target: {value: name}});
  fireEvent.blur(field);
};

it('lets its owner name the library itself, and go back to no name', async () => {
  const field = await openHere({youRole: 'owner', localOwner: true, name: null});
  give(field, ' Recipes ');
  await waitFor(() => expect(field.value).toBe('Recipes'));
  expect(setInstancePolicy).toHaveBeenLastCalledWith({name: 'Recipes'});
  give(field, '');
  await waitFor(() => expect(field.value).toBe('My Library'));
  expect(setInstancePolicy).toHaveBeenLastCalledWith({name: null});
});

it('leaves no name behind in the browser of somebody at the web address', async () => {
  const field = await openHere({youRole: 'owner', localOwner: false, name: null});
  give(field, 'Recipes');
  await waitFor(() => expect(field.value).toBe('Recipes'));
  await act(async () => undefined);
  expect(JSON.stringify({...localStorage})).not.toContain('Recipes');
});

it('says who sees the name that somebody gives who isn’t the owner', async () => {
  const field = await openHere({youRole: 'viewer'});
  expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toBe('Only you see this name, on this device.');
});

it('keeps what was typed, and says so, if the library didn’t take the name', async () => {
  const field = await openHere({youRole: 'owner', localOwner: true, name: null});
  setInstancePolicy.mockRejectedValueOnce(new Error('offline'));
  give(field, 'Recipes');
  expect((await screen.findByRole('alert')).textContent).toBe('The name couldn’t be saved. Try again.');
  expect(field.value).toBe('Recipes');
});

it.each([['a member', {youRole: 'viewer' as const, name: 'Recipes'}], ['a library that knows no names', {youRole: 'owner' as const}]])('leaves the library’s own name alone for %s', async (_who, info) => {
  setInstancePolicy.mockClear();
  give(await openHere(info), 'Mine');
  expect(setInstancePolicy).not.toHaveBeenCalled();
});

it('removes a library without asking, and offers Undo', async () => {
  cleanup();
  localStorage.setItem(LIBRARIES_KEY, JSON.stringify([{id: 'here', icon: '', name: 'Here', serverUrl: null}, {id: 'two', icon: '', name: 'Two', serverUrl: two}]));
  setServerToken(two, 'key of two');
  render(<I18nProvider><LibraryProvider><LibraryNames /><LibrarySettings /><ToastHost /></LibraryProvider></I18nProvider>);
  fireEvent.click(screen.getByRole('button', {name: 'Remove Two'}));
  expect([screen.queryByDisplayValue('Two'), getServerToken(two)]).toEqual([null, null]);
  expect(screen.getByText('“Two” removed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
  expect([!!screen.queryByDisplayValue('Two'), getServerToken(two)]).toEqual([true, 'key of two']);
});
