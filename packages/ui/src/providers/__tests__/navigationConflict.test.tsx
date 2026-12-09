import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, render, waitFor} from '@testing-library/react';
import type {DataClient} from '@book.dev/sdk';
import {DataProvider} from '../../data/DataProvider';
import {NavigationProvider, useNavigation, type NavigationContextValue} from '../NavigationProvider';
import {registerPageDocActions} from '../../lib/pageDocActions';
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
