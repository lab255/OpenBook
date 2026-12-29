import {act, cleanup, render, waitFor} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import type {DataClient} from '@book.dev/sdk';
import {DataProvider} from '../../data/DataProvider';
import {NavigationProvider, useNavigation, type NavigationContextValue} from '../NavigationProvider';
import {registerPageSaver} from '@/lib/pageSaveStatus';
let nav: NavigationContextValue;
function Probe() {nav = useNavigation(); return null;}
afterEach(() => {cleanup(); vi.useRealTimers();});
for (const failure of [false, true]) {
  test(`W5 navigation flushes before delete and proceeds after failed save=${failure}`, async () => {
    const order: string[] = [];
    const client = {listPages: async () => [{id: 'p', name: 'Page'}], getPage: async () => ({id: 'p'}), subscribePages: () => () => {},
      deletePage: vi.fn(async () => {order.push('delete'); return true;})} as unknown as DataClient;
    const unregister = registerPageSaver('p', {resume() {}, leave() {}, hasUnsavedEdits: () => true, async flush() {order.push('flush'); if (failure) throw new Error('offline');}});
    try {
      render(<DataProvider client={client}><NavigationProvider><Probe /></NavigationProvider></DataProvider>);
      await waitFor(() => expect(nav.loading).toBe(false));
      await act(async () => {await expect(nav.deletePage('p')).resolves.toBeUndefined();});
      expect(order).toEqual(['flush', 'delete']);
    } finally {unregister();}
  });
}
test('W5 navigation proceeds after a stalled flush deadline', async () => {
  const remove = vi.fn(async () => true);
  const client = {listPages: async () => [{id: 'p'}], getPage: async () => ({id: 'p'}), subscribePages: () => () => {}, deletePage: remove} as unknown as DataClient;
  const unregister = registerPageSaver('p', {resume() {}, leave() {}, hasUnsavedEdits: () => true, flush: () => new Promise(() => {})});
  try {
    render(<DataProvider client={client}><NavigationProvider><Probe /></NavigationProvider></DataProvider>);
    await waitFor(() => expect(nav.loading).toBe(false));
    vi.useFakeTimers();
    await act(async () => {const deleting = nav.deletePage('p'); await vi.advanceTimersByTimeAsync(2001); await deleting;});
    expect(remove).toHaveBeenCalledTimes(1);
  } finally {unregister();}
});
