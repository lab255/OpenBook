import React from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {act, cleanup, renderHook} from '@testing-library/react';
import type {DataClient} from '@book.dev/sdk';
import LibraryNames, {useListedLibraries} from '../LibraryNames';
import {DataProvider} from '@/data/DataProvider';
import {setHereName, useLibraryLabel} from '@/lib/libraryName';
import {I18nProvider, LibraryProvider, useLibrary} from '@/providers';
import {LIBRARIES_KEY} from '@/providers/LibraryProvider';

let host: string | null = null;
vi.mock('@/providers/ForwardingProvider', async (original) => ({
  ...await original<typeof import('@/providers/ForwardingProvider')>(),
  useForwarding: () => ({host, publishedHost: host}),
}));

let info: () => Promise<unknown>;
const client = {getInstanceInfo: () => info()} as unknown as DataClient;
const wrapper = ({children}: {children: React.ReactNode}) => (
  <I18nProvider><DataProvider client={client}><LibraryProvider><LibraryNames />{children}</LibraryProvider></DataProvider></I18nProvider>
);
const see = async () => {
  const {result} = renderHook(() => ({listed: useListedLibraries(), all: useLibrary().libraries, label: useLibraryLabel()}), {wrapper});
  await act(async () => undefined);
  return result.current;
};

beforeEach(() => {
  info = async () => ({youRole: 'owner', localOwner: true, name: 'Recipes'});
  localStorage.setItem(LIBRARIES_KEY, JSON.stringify([
    {id: 'local', icon: '', name: 'My Library', serverUrl: null}, {id: 'web-recipes', icon: '', name: 'recipes.book.cloud', serverUrl: 'https://recipes.book.cloud'},
  ]));
});
afterEach(() => {
  cleanup();
  setHereName(null, false);
  localStorage.clear();
  host = null;
});

it('lists the library on this computer once, and gives its name to the entry other devices see', async () => {
  host = 'recipes.book.cloud';
  const {listed, all, label} = await see();
  expect(listed.map(label)).toEqual(['Recipes']);
  expect(all.map(({id, ownName}) => [id, ownName])).toEqual([['local', undefined], ['web-recipes', 'Recipes']]);
});

it('lists a library with a web address that is somewhere else beside it', async () => {
  const {listed, label} = await see();
  expect(listed.map(label)).toEqual(['Recipes', 'recipes.book.cloud']);
});

it('keeps the name other devices see until the library has said that it has none', async () => {
  host = 'recipes.book.cloud';
  setHereName(undefined, false);
  const named = JSON.parse(localStorage.getItem(LIBRARIES_KEY)!) as Array<{id: string}>;
  localStorage.setItem(LIBRARIES_KEY, JSON.stringify(named.map((lib) => (lib.id === 'local' ? lib : {...lib, ownName: 'Recipes'}))));
  const entry = async () => (await see()).all[1].ownName;
  info = async () => { throw new Error('offline'); };
  expect(await entry()).toBe('Recipes');
  cleanup();
  info = async () => ({youRole: 'owner', localOwner: true, name: null});
  expect(await entry()).toBeUndefined();
});
