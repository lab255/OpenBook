import {act,renderHook,cleanup} from '@testing-library/react';
import {afterEach,expect,test,vi} from 'vitest';
import type {DataClient,InstanceInfo} from '@book.dev/sdk';
import {useCanWrite} from '../useCanWrite';
let client:DataClient;
vi.mock('@/data',()=>({useData:()=>client}));
afterEach(cleanup);
test('R6 repair permission fails closed while loading, on error, and on client changes',async()=>{
  let resolve!:(info:InstanceInfo)=>void;
  client={getInstanceInfo:()=>new Promise<InstanceInfo>(r=>resolve=r)} as DataClient;
  const {result,rerender}=renderHook(()=>({ui:useCanWrite(),repair:useCanWrite({defaultWritable:false})}));
  expect(result.current).toEqual({ui:false,repair:false});
  await act(async()=>resolve({youRole:'owner'} as InstanceInfo));expect(result.current.repair).toBe(true);
  client={getInstanceInfo:()=>Promise.reject(new Error('offline'))} as DataClient;rerender();expect(result.current.repair).toBe(false);
  await act(async()=>{});expect(result.current).toEqual({ui:true,repair:false});
  client={getInstanceInfo:()=>new Promise<InstanceInfo>(r=>resolve=r)} as DataClient;rerender();expect(result.current.repair).toBe(false);
  await act(async()=>resolve({youRole:'viewer'} as InstanceInfo));expect(result.current).toEqual({ui:false,repair:false});
});
