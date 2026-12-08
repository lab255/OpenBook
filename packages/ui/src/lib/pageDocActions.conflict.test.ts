import {expect, test, vi} from 'vitest';
import {createPageCloseGuard, registerPageDocActions} from './pageDocActions';

test('R8 native close is prevented until the user approves, then closes once',async()=>{
  const confirmLeave=vi.fn().mockResolvedValue(false),beforeClose=vi.fn(),preventDefault=vi.fn();
  const unregister=registerPageDocActions('conflict',{exportKinds:[],runExport:()=>{},conflict:{exportLocal:async()=>{},reload:async()=>{},confirmLeave}});
  const close=vi.fn(async()=>{guard({preventDefault});}),guard=createPageCloseGuard(close,beforeClose);
  try {
    guard({preventDefault});await Promise.resolve();
    expect(preventDefault).toHaveBeenCalledTimes(1);expect(close).not.toHaveBeenCalled();expect(beforeClose).not.toHaveBeenCalled();
    confirmLeave.mockResolvedValue(true);guard({preventDefault});
    await vi.waitFor(()=>expect(close).toHaveBeenCalledTimes(1));
    expect(beforeClose).toHaveBeenCalledTimes(1);expect(preventDefault).toHaveBeenCalledTimes(2);
  }finally{unregister();}
});
