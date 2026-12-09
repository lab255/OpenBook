import {afterEach,expect,test,vi} from 'vitest';
import * as Y from 'yjs';
import {PageRevisionConflictError,type StoredPage} from '@book.dev/sdk';
import {connectPageSaver} from '../saver';
afterEach(()=>vi.useRealTimers());
test('H2 replacement suspension cancels a dispatched save before its projection microtask starts',async()=>{
  vi.useFakeTimers();const doc=new Y.Doc(),initial=Y.encodeStateAsUpdate(doc),save=vi.fn(async()=>{});
  const saver=connectPageSaver(doc,null,{canWrite:true,initialSnapshot:initial,save});
  try{
    doc.getText('text').insert(0,'TYPING');vi.advanceTimersByTime(600);
    saver.observeServerSnapshot(initial);
    saver.suspendConflict(new PageRevisionConflictError({id:'p',data:{}} as StoredPage,'foreign-history'));
    await Promise.resolve();await Promise.resolve();await Promise.resolve();
    expect(save).not.toHaveBeenCalled();expect(saver.hasUnsavedChanges()).toBe(true);
  }finally{saver.disconnect();doc.destroy();}
});

test('N3 stale-base retries while foreign-history remains terminal',async()=>{
  vi.useFakeTimers();const doc=new Y.Doc(),initial=Y.encodeStateAsUpdate(doc);
  const conflict=vi.fn();const save=vi.fn().mockRejectedValueOnce(new PageRevisionConflictError({id:'p',data:{}} as StoredPage,'stale-base')).mockResolvedValue(undefined);
  const saver=connectPageSaver(doc,null,{canWrite:true,initialSnapshot:initial,save,onConflict:conflict});
  try{
    doc.getText('text').insert(0,'typing');await vi.advanceTimersByTimeAsync(1200);
    expect(save).toHaveBeenCalledTimes(2);expect(conflict).not.toHaveBeenCalled();expect(saver.hasUnsavedChanges()).toBe(false);
  }finally{saver.disconnect();doc.destroy();}
});
