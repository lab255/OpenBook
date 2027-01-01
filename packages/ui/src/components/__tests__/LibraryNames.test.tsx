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

const client = {getInstanceInfo: async () => ({youRole: 'owner', localOwner: true, name: 'Recipes'})} as unknown as DataClient;
const wrapper = ({children}: {children: React.ReactNode}) => (
  <I18nProvider><DataProvider client={client}><LibraryProvider><LibraryNames />{children}</LibraryProvider></DataProvider></I18nProvider>
);
const see = async () => {
  const {result} = renderHook(() => ({listed: useListedLibraries(), all: useLibrary().libraries, label: useLibraryLabel()}), {wrapper});
  await act(async () => undefined);
  return result.current;
};

beforeEach(() => {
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
