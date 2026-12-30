import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, render, waitFor} from '@testing-library/react';
import type {DataClient} from '@book.dev/sdk';
import {DataProvider} from '../../data/DataProvider';
import {NavigationProvider, useNavigation, type NavigationContextValue} from '../NavigationProvider';
import {registerPageDocActions} from '../../lib/pageDocActions';
import WindowTitle from '../../components/WindowTitle';
afterEach(cleanup);

test('R8 navigation retains a conflicting page until its leave confirmation succeeds',async()=>{
  localStorage.clear();sessionStorage.clear();window.history.replaceState(null,'','/');localStorage.setItem('openbook.currentPageId','local');
  let nav:NavigationContextValue;const Probe=()=>{nav=useNavigation();return null;};
  const client={listPages:async()=>[{id:'local',name:'Local'},{id:'other',name:'Other'}],getPage:async(id:string)=>({id}),subscribePages:()=>()=>{}} as unknown as DataClient;
  render(<DataProvider client={client}><NavigationProvider><Probe/></NavigationProvider></DataProvider>);
  await waitFor(()=>expect(nav!.primaryPageId).toBe('local'));
  const confirmLeave=vi.fn().mockResolvedValue(false);
  const unregister=registerPageDocActions('local',{exportKinds:[],runExport:()=>{},conflict:{exportLocal:async()=>{},reload:async()=>{},confirmLeave}});
  try{
    await act(async()=>{nav!.selectPage('other');});
    expect(confirmLeave).toHaveBeenCalledTimes(1);expect(nav!.primaryPageId).toBe('local');
    confirmLeave.mockResolvedValue(true);
    await act(async()=>{nav!.selectPage('other');});
    expect(nav!.primaryPageId).toBe('other');
  }finally{unregister();}
});

test.each([['stays open', 'i#mira', false, 'local'], ['stays open while its author is just back', undefined, true, 'local'], ['closes when there is none', undefined, false, 'other']])('a page that is gone from the list %s: unsaved text of another person', async (_what, typedBy, keeps, open) => {
  localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, '', '/'); localStorage.setItem('openbook.currentPageId', 'local');
  let nav: NavigationContextValue, listed: (pages: unknown[]) => void = () => {};
  const Probe = () => { nav = useNavigation(); return null; };
  const client = {listPages: async () => [{id: 'local', name: 'Local'}, {id: 'other', name: 'Other'}], getPage: async (id: string) => ({id}), subscribePages: (listener: typeof listed) => { listed = listener; return () => {}; }} as unknown as DataClient;
  render(<DataProvider client={client}><NavigationProvider><Probe /></NavigationProvider></DataProvider>);
  await waitFor(() => expect(nav!.primaryPageId).toBe('local'));
  const confirmLeave = vi.fn().mockResolvedValue(true);
  const unregister = registerPageDocActions('local', {exportKinds: [], runExport: () => {}, keepsText: () => keeps, conflict: typedBy ? {exportLocal: async () => {}, confirmLeave, typedBy} : undefined});
  try {
    await act(async () => { listed([{id: 'other', name: 'Other'}]); });
    expect(nav!.primaryPageId).toBe(open);
    expect(confirmLeave).not.toHaveBeenCalled();
  } finally { unregister(); }
});

/** Two pages, `local` open, with what `Probe` sees of the window. */
async function open(address: string) {
  localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, '', address);
  const seen = {nav: undefined as unknown as NavigationContextValue};
  const Probe = () => { seen.nav = useNavigation(); return <WindowTitle />; };
  const client = {listPages: async () => [{id: 'local', name: 'Local'}, {id: 'other', name: 'Other'}], getPage: async (id: string) => ({id}), subscribePages: () => () => {}} as unknown as DataClient;
  render(<DataProvider client={client}><NavigationProvider><Probe /></NavigationProvider></DataProvider>);
  await waitFor(() => expect(seen.nav.primaryPageId).not.toBeNull());
  return seen;
}
const holds = (id: string, covered: boolean) => registerPageDocActions(id, {exportKinds: [], runExport: () => {}, covered, conflict: {confirmLeave: async () => true, typedBy: 'i#mira'}});
const query = () => Object.fromEntries(new URLSearchParams(window.location.search));

test('a covered page shows in neither the title, the address nor the tab, and does again afterwards', async () => {
  const seen = await open('/?page=local&view=board');
  expect(document.title).toBe('Local · OpenBook');
  const entries = window.history.length;
  let uncover = () => {};
  await act(async () => { uncover = holds('local', true); });
  try {
    expect(document.title).toBe('OpenBook');
    expect(query()).toEqual({page: 'home'});
    expect(localStorage.getItem('openbook.currentPageId')).toBe('home');
    expect(seen.nav.pageLabel('local')).toBe('Unsaved changes');
    expect(seen.nav.pageLabel('other')).toBe('Other');
    expect([seen.nav.currentPageId, seen.nav.primaryPageId]).toEqual([null, null]);
    expect(seen.nav.panes.map(({pageId}) => pageId)).toEqual(['local']);
  } finally { await act(async () => { uncover(); }); }
  expect(document.title).toBe('Local · OpenBook');
  expect(query()).toEqual({page: 'local', view: 'board'});
  expect(seen.nav.primaryPageId).toBe('local');
  expect(window.history.length).toBe(entries);
});

test('nor beside another page', async () => {
  const seen = await open('/?page=other&split=local');
  let uncover = () => {};
  await act(async () => { uncover = holds('local', true); });
  try {
    expect(query()).toEqual({page: 'other'});
    expect(seen.nav.splitOpen).toBe(true);
  } finally { await act(async () => { uncover(); }); }
  expect(query()).toEqual({page: 'other', split: 'local'});
});

test.each([['a pane about the page', 'history', false], ['another page', 'other', true]])('when a page is held, %s beside it stays: %s', async (_what, pane, stays) => {
  const seen = await open('/?page=local');
  await act(async () => { seen.nav.openInSplit(pane); });
  expect(seen.nav.splitOpen).toBe(true);
  let release = () => {};
  await act(async () => { release = holds('local', false); });
  try {
    expect(seen.nav.splitOpen).toBe(stays);
    expect(seen.nav.primaryPageId).toBe('local');
  } finally { release(); }
});
