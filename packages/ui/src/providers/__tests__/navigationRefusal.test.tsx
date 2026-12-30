import {act, cleanup, render, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import type {DataClient, InstanceInfo} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {pagesCanBeAdded} from '@/lib/pageLinks';
import {NavigationProvider, useNavigation, type NavigationContextValue} from '../NavigationProvider';

const showToast = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/toast', async (original) => ({...await original<object>(), showToast}));
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); showToast.mockClear(); });

async function open(status: number, youRole: 'viewer' | 'owner') {
  let nav!: NavigationContextValue;
  const Probe = () => { nav = useNavigation(); return null; };
  const no = async () => { throw new Error(`OpenBook request failed (${status} No): {"error":"no"}`); };
  const client = {
    connectionBaseUrl: 'https://books.example', listPages: async () => [{id: 'local', name: 'Local'}], getPage: async (id: string) => ({id, properties: {}, data: {}}), subscribePages: () => () => {},
    getInstanceInfo: async () => ({claimed: true, youRole, you: {verifiedVia: 'jws'}}) as InstanceInfo,
    savePage: no, renamePage: no, movePage: no, deletePage: no,
  } as unknown as DataClient;
  render(<DataProvider client={client}><NavigationProvider><Probe /></NavigationProvider></DataProvider>);
  await waitFor(() => expect(nav.pages).toHaveLength(1));
  return nav;
}

it('says so when the server refuses what was pressed, each time', async () => {
  const nav = await open(403, 'viewer');
  const all: Array<() => Promise<unknown>> = [() => nav.createPage(), () => nav.createDatabasePage(), () => nav.createSubpage('local'), () => nav.duplicatePage('local'), () => nav.renamePage('local', 'x'), () => nav.movePage('local', null, []), () => nav.deletePage('local')];
  for (const [i, press] of all.entries()) {
    await act(async () => { await expect(press()).rejects.toThrow('403'); });
    expect(showToast).toHaveBeenCalledTimes(i + 1);
    expect(showToast).toHaveBeenLastCalledWith({message: 'You don’t have permission to do this here.', durationMs: 4_000});
  }
});

it('doesn’t call another failure a refusal', async () => {
  const nav = await open(500, 'owner');
  await act(async () => { await expect(nav.createPage()).rejects.toThrow('500'); });
  expect(showToast).not.toHaveBeenCalled();
});

it('the editor offers new pages only to whoever can add them', async () => {
  await open(200, 'viewer');
  await waitFor(() => expect(pagesCanBeAdded()).toBe(false));
  cleanup();
  await open(200, 'owner');
  expect(pagesCanBeAdded()).toBe(true);
});
