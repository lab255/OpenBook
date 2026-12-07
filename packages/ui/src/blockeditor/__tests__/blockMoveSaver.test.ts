import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {afterEach,expect,test,vi} from 'vitest';
import {connectPageSaver} from '../saver';
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});
test.each(['block-identity','local'])('B1 saver departure classifies %s without changing own-work rules',async origin=>{
  vi.useFakeTimers();vi.setSystemTime(0);
  const doc=new Y.Doc();doc.clientID=22;doc.getText('t').insert(0,'base');
  const awareness=new Awareness(doc);awareness.setLocalState({canWrite:true});awareness.getStates().set(11,{canWrite:true});
  const save=vi.fn();const saver=connectPageSaver(doc,awareness,{canWrite:true,initialSnapshot:Y.encodeStateAsUpdate(doc),save});
  doc.transact(()=>doc.getArray('_blockIds').push(['m:0,5']),origin);saver.disconnect();await vi.advanceTimersByTimeAsync(0);
  expect(save).toHaveBeenCalledTimes(origin==='local'?1:0);awareness.destroy();doc.destroy();
});
test('B1 a repair burst coalesces into one elected-saver PUT',async()=>{
  vi.useFakeTimers();vi.setSystemTime(0);
  const doc=new Y.Doc();doc.getText('t').insert(0,'base');const save=vi.fn();
  const saver=connectPageSaver(doc,null,{canWrite:true,initialSnapshot:Y.encodeStateAsUpdate(doc),save});
  for(let i=0;i<5;i++)doc.transact(()=>doc.getArray('_blockIds').push([`m:${i}`]),'block-identity');
  await vi.advanceTimersByTimeAsync(1000);expect(save).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(10000);expect(save).toHaveBeenCalledTimes(1);saver.disconnect();doc.destroy();
});
