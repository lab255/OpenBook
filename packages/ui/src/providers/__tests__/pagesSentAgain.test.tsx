/** A page that is made again, because making it failed, is there once. */
import {act, cleanup, render, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import type {DataClient} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {pageLinks} from '@/lib/pageLinks';
import {recordRecent} from '@/lib/recents';
import {NavigationProvider, useNavigation, type NavigationContextValue} from '../NavigationProvider';

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.restoreAllMocks(); });

type Made = {rev?: number; id: string; name: string | null; parentId?: string | null; pageId?: string; data: object; properties: object};

/** A library in which the request that makes something and has this number goes wrong. */
async function library(goesWrong = 0, how: 'lost' | 'failed' = 'lost') {
  localStorage.clear(); // ids are used again
  const pages: Made[] = [{id: 'plans', name: 'Plans', parentId: null, data: {}, properties: {}}];
  const rows: Made[] = [{id: 'r1', name: 'One', parentId: null, data: {}, properties: {}}, {id: 'r2', name: 'Two', parentId: 'r1', data: {}, properties: {needs: ['r1']}}];
  const databases: Made[] = [{id: 'table', name: 'Table', pageId: 'plans', data: {}, properties: {}}];
  const byKey = new Map<string, Made>();
  let asked = 0;
  const make = async (into: Made[], key: string, made: Partial<Made>): Promise<Made> => {
    const wrong = ++asked === goesWrong;
    if (wrong && how === 'failed') throw new TypeError('Failed to fetch');
    if (!byKey.has(key)) {
      byKey.set(key, {id: `${into === pages ? 'page' : into === rows ? 'row' : 'database'}-${byKey.size}`, name: null, data: {}, properties: {}, ...made});
      into.push(byKey.get(key)!);
    }
    if (wrong) throw new TypeError('Failed to fetch');
    return byKey.get(key)!;
  };
  const client = {
    connectionBaseUrl: 'https://books.example', subscribePages: () => () => {}, getInstanceInfo: async () => null,
    listPages: async () => pages.map(({id, name, parentId}) => ({id, name, parentId})),
    getPage: async (id: string) => {
      const page = [...pages, ...rows].find((one) => one.id === id);
      return page ? {...page, rev: page.rev ?? 1, hostedDatabaseId: databases.find((one) => one.pageId === id)?.id ?? null} : null;
    },
    getDatabase: async (id: string) => ({...databases.find((one) => one.id === id), schema: {}}),
    getPageDatabase: async (id: string) => databases.find((one) => one.pageId === id) ?? null,
    listRows: async () => rows.filter((row) => row.id.startsWith('r') && !row.id.startsWith('row-')),
    updateRow: async (_: string, id: string, {properties}: {properties: object}) => Object.assign(rows.find((row) => row.id === id)!, {properties}),
    savePage: ({name, parentId, idempotencyKey}: {name: string | null; parentId?: string | null; idempotencyKey: string}) => make(pages, idempotencyKey, {name, parentId}),
    // A page holds one.
    createDatabase: async ({id, pageId, name}: {id: string; pageId: string; name: string | null}) => {
      if (databases.some((one) => one.pageId === pageId)) throw new Error('OpenBook request failed (409 Conflict): a conflicting record already exists');
      return make(databases, id, {id, pageId, name});
    },
    createRow: (_: string, {name, parentId, properties}: Made, {idempotencyKey}: {idempotencyKey: string}) => make(rows, idempotencyKey, {name, parentId, properties}),
  };
  let nav!: NavigationContextValue;
  const Probe = () => { nav = useNavigation(); return null; };
  render(<DataProvider client={client as unknown as DataClient}><NavigationProvider><Probe /></NavigationProvider></DataProvider>);
  await waitFor(() => expect(nav.pages.length).toBeGreaterThan(0));
  vi.spyOn(window, 'open').mockReturnValue(null);
  return {
    client,
    asked: () => asked,
    nav: () => nav,
    /** The page that was made last. */
    page: () => pages[pages.length - 1],
    made: () => ({
      pages: pages.slice(1).map(({name, parentId}) => [name, parentId ?? null]),
      databases: databases.slice(1).map(({pageId}) => pages.some((page) => page.id === pageId)),
      rows: rows.slice(2).map(({name, parentId, properties}) => [name, rows.find((row) => row.id === parentId)?.name ?? null, Object.values(properties).flat().every((id) => String(id).startsWith('row-'))]),
    }),
  };
}

const actions: Record<string, (nav: NavigationContextValue) => Promise<unknown>> = {
  'a page under this one': (nav) => nav.createSubpage('plans'),
  'a table under this one': (nav) => nav.createSubpage('plans', 'database'),
  'a page from a link': () => pageLinks.createPage('Trip', 'plans'),
  'a page in a new window': (nav) => nav.newPageIn('window'),
  'a copy with its table': (nav) => nav.duplicatePage('plans'),
};

it.each(Object.entries(actions))('%s', async (_, press) => {
  const clean = await library();
  await act(async () => { await press(clean.nav()); });
  const once = clean.made();
  const requests = clean.asked();
  expect(once.pages).toHaveLength(1);
  cleanup();
  for (let wrong = 1; wrong <= requests; wrong += 1) {
    for (const how of ['lost', 'failed'] as const) {
      const {nav, made} = await library(wrong, how);
      await act(async () => { await expect(press(nav())).rejects.toThrow('Failed to fetch'); });
      await act(async () => { await press(nav()); });
      expect(made(), `${how} at ${wrong}`).toEqual(once);
      // And now it is meant to be another one.
      await act(async () => { await press(nav()); });
      expect(made().pages).toHaveLength(2);
      cleanup();
    }
  }
});

it.each(Object.entries(actions))('%s, once the first one is in use', async (_, press) => {
  const clean = await library();
  await act(async () => { await press(clean.nav()); });
  const [name] = Object.entries(clean.made());
  const requests = clean.asked();
  cleanup();
  for (const use of [(page: Made) => { page.rev = 2; }, (page: Made) => recordRecent(page.id)]) {
    for (let wrong = 1; wrong <= requests; wrong += 1) {
      const {nav, made, page} = await library(wrong);
      await act(async () => { await expect(press(nav())).rejects.toThrow('Failed to fetch'); });
      use(page());
      await act(async () => { await press(nav()); });
      expect(made().pages, `${wrong}`).toEqual([...name[1], ...name[1]]);
      // What goes with it is all in the new one.
      const {databases, rows} = clean.made();
      expect(made().databases.slice(-databases.length || 9)).toEqual(databases);
      expect(made().rows.slice(-rows.length || 9)).toEqual(rows);
      cleanup();
    }
  }
});

it('a page is made, even if the list can’t be read afterwards', async () => {
  const {nav, made, client} = await library();
  client.listPages = async () => { throw new TypeError('Failed to fetch'); };
  await act(async () => { await nav().createSubpage('plans'); });
  expect(made().pages).toHaveLength(1);
});
