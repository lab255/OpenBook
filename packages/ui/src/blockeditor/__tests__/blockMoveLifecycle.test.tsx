import {setIdentityRepairWritable} from '../model';
import * as Y from 'yjs';
import {afterEach, expect, test, vi} from 'vitest';
import {act, cleanup, render, waitFor} from '@testing-library/react';
import {setAssetBridge} from '@/lib/assetBridge';
import {BlockEditor} from '../BlockEditor';
import {createSeededDoc, moveBlock, docToJSON, rootBlocks, blockRenderKey, findBlock} from '../model';
import {writeSelection, readSelection} from '../richtext';
afterEach(cleanup);
const seed = () => createSeededDoc([{id:'T',type:'togglelist',children:[]},{id:'a',type:'paragraph',text:'aaa'},{id:'b',type:'paragraph',text:'b'}]);
function conflict(children=0) {
  const base=createSeededDoc([{id:'a',type:'togglelist',children:Array.from({length:children},(_,i)=>({id:`c${i}`,type:'paragraph' as const,text:`child ${i}`}))},{id:'b',type:'paragraph'}]);
  const movers=[11,22].map(client=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(base));d.clientID=client;setIdentityRepairWritable(d,true);return d;});
  movers.forEach((d,i)=>moveBlock(d,'a',null,i?0:2));
  const raw=new Y.Doc();movers.forEach(d=>Y.applyUpdate(raw,Y.encodeStateAsUpdate(d)));
  base.destroy();movers.forEach(d=>d.destroy());return raw;
}
test('B2 materialization never writes synchronously or joins local undo', async()=>{
  const doc=conflict();doc.clientID=11;const bytes=Y.encodeStateAsUpdate(doc);let writes=0;doc.on('update',()=>writes++);
  docToJSON(doc);expect(writes).toBe(0);expect(Y.encodeStateAsUpdate(doc)).toEqual(bytes);
  const history=new Y.UndoManager(rootBlocks(doc),{trackedOrigins:new Set(['local']),captureTimeout:0});
  moveBlock(doc,'b',null,0);await Promise.resolve();await Promise.resolve();const aliases=doc.getArray('_blockIds').toJSON();history.undo();expect(doc.getArray('_blockIds').toJSON()).toEqual(aliases);
  expect(docToJSON(doc).filter(b=>b.type==='togglelist')).toHaveLength(2);
  history.destroy();doc.destroy();
});
test('B2 remote conflict preserves the focused DOM node and caret without render writes',async()=>{
  const a=seed(),b=seed();a.clientID=30;b.clientID=10;
  moveBlock(a,'a','T',0);moveBlock(b,'a',null,3);
  const {container}=render(<BlockEditor doc={a}/>);
  const text=container.querySelector<HTMLElement>('[data-block-text="a"]')!;
  act(()=>{text.focus();writeSelection(text,2);});
  const errors=vi.spyOn(console,'error').mockImplementation(()=>{});
  try {
    await act(async()=>{Y.applyUpdate(a,Y.encodeStateAsUpdate(b),'net');await Promise.resolve();await Promise.resolve();});
    expect(document.activeElement).toBe(text);
    expect(text.isConnected).toBe(true);expect(readSelection(text)?.start).toBe(2);
    expect(errors.mock.calls.flat().join(' ')).not.toContain('Cannot update a component');
  } finally {errors.mockRestore();a.destroy();b.destroy();}
});
test('M1 one conflict has one writer and bounded size at 2/4/8 replicas',async()=>{
  const raw=conflict(10),bytes=Y.encodeStateAsUpdate(raw);const sizes:number[]=[];
  for(const n of [2,4,8]) {
    const docs=Array.from({length:n},(_,i)=>{const d=new Y.Doc();Y.applyUpdate(d,bytes);d.clientID=11*(i+1);setIdentityRepairWritable(d,true);return d;});let writes=0;
    docs.forEach(d=>d.on('update',(_u:Uint8Array,origin:unknown)=>{if(origin==='block-identity')writes++;}));
    docs.forEach(docToJSON);await Promise.resolve();await Promise.resolve();
    const updates=docs.map(d=>Y.encodeStateAsUpdate(d));for(const d of docs)for(const u of updates)Y.applyUpdate(d,u,'net');await Promise.resolve();await Promise.resolve();
    sizes.push(Y.encodeStateAsUpdate(docs[0]).length);expect(writes).toBe(1);docs.forEach(d=>d.destroy());
  }
  (globalThis as unknown as {process:{stdout:{write(s:string):void}}}).process.stdout.write('M1 '+JSON.stringify({baseline:bytes.length,replicas:[2,4,8],sizes})+'\n');
  expect(Math.max(...sizes)/Math.min(...sizes)).toBeLessThanOrEqual(1.1);
  expect(Math.max(...sizes)/bytes.length).toBeLessThanOrEqual(1.05);raw.destroy();
});
test('M1 absent designated writer has a bounded fallback that other observers skip',async()=>{
  vi.useFakeTimers();
  const raw=conflict(10),bytes=Y.encodeStateAsUpdate(raw);
  const docs=[30,40,50].map(client=>{const d=new Y.Doc();Y.applyUpdate(d,bytes);d.clientID=client;setIdentityRepairWritable(d,true);return d;});let writes=0;
  docs.forEach(d=>d.on('update',(u:Uint8Array,origin:unknown)=>{if(origin==='block-identity'){writes++;for(const other of docs)if(other!==d)Y.applyUpdate(other,u,'net');}}));
  try {
    docs.forEach(docToJSON);await Promise.resolve();await Promise.resolve();expect(writes).toBe(0);
    await vi.advanceTimersByTimeAsync(3000);expect(writes).toBe(1);
    const json=docToJSON(docs[0]);docs.forEach(d=>expect(docToJSON(d)).toEqual(json));
  } finally {docs.forEach(d=>d.destroy());raw.destroy();vi.useRealTimers();}
});
test('M1 repeated conflicts append one compact batch per conflict',async()=>{
  const base=createSeededDoc([{id:'a',type:'togglelist',children:Array.from({length:10},(_,i)=>({id:`c${i}`,type:'paragraph',text:`child ${i}`}))},{id:'b',type:'paragraph'}]);
  const docs=[11,22,33].map(client=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(base));d.clientID=client;setIdentityRepairWritable(d,true);return d;});
  const measurements:{round:number;raw:number;repaired:number}[]=[];
  try {
    for(let round=1;round<=8;round++){
      moveBlock(docs[0],'a',null,0);moveBlock(docs[1],'a',null,2);
      const updates=docs.map(d=>Y.encodeStateAsUpdate(d));for(const d of docs)for(const u of updates)Y.applyUpdate(d,u,'net');
      const before=Y.encodeStateAsUpdate(docs[0]).length;docs.forEach(docToJSON);await Promise.resolve();await Promise.resolve();
      const repaired=docs.map(d=>Y.encodeStateAsUpdate(d));for(const d of docs)for(const u of repaired)Y.applyUpdate(d,u,'net');await Promise.resolve();await Promise.resolve();
      measurements.push({round,raw:before,repaired:Y.encodeStateAsUpdate(docs[0]).length});
      expect(docs[0].getArray('_blockIds').length).toBe(round);
    }
    (globalThis as unknown as {process:{stdout:{write(s:string):void}}}).process.stdout.write('M1_REPEATED '+JSON.stringify(measurements)+'\n');
  } finally {base.destroy();docs.forEach(d=>d.destroy());}
});
test.each(['remote-focused','local-focused','remote-sibling'])('R4 ordinary %s reorder preserves DOM, focus and caret',async mode=>{
  const a=seed(),b=seed();a.clientID=30;b.clientID=10;
  const {container}=render(<BlockEditor doc={a}/>);
  const text=container.querySelector<HTMLElement>('[data-block-text="a"]')!;
  act(()=>{text.focus();writeSelection(text,2);});
  await act(async()=>{if(mode==='local-focused')moveBlock(a,'a',null,0);else {moveBlock(b,mode==='remote-focused'?'a':'b',null,0);Y.applyUpdate(a,Y.encodeStateAsUpdate(b),'net');}});
  expect(text.isConnected).toBe(true);expect(document.activeElement).toBe(text);expect(readSelection(text)?.start).toBe(2);
  expect(blockRenderKey(findBlock(a,'a')!.block)).toBe('a');
  a.destroy();b.destroy();
});
test('R4 read-only conflict viewer never repairs, including the fallback timer',async()=>{
  vi.useFakeTimers();const doc=conflict();doc.clientID=30;let writes=0;doc.on('update',()=>writes++);
  try {render(<BlockEditor doc={doc} readOnly/>);await act(async()=>{await vi.advanceTimersByTimeAsync(4000);});expect(writes).toBe(0);expect(doc.share.has('_blockIds')).toBe(false);}
  finally {doc.destroy();vi.useRealTimers();}
});

test('R4 an ordinary moved container keeps its iframe mounted',async()=>{
  setAssetBridge({putAsset:async()=>({id:'asset'}),getAsset:async()=>({bytes:new TextEncoder().encode('<p>embed</p>'),mime:'text/html'})});
  const doc=createSeededDoc([{id:'T',type:'togglelist',children:[{id:'frame',type:'htmlArtifact',props:{assetId:'asset',title:'frame'}}]},{id:'z',type:'paragraph'}]);
  try {
    const {container}=render(<BlockEditor doc={doc}/>);await waitFor(()=>expect(container.querySelector('iframe')).not.toBeNull());
    const frame=container.querySelector('iframe');await act(async()=>moveBlock(doc,'T',null,2));
    expect(container.querySelector('iframe')).toBe(frame);expect(frame!.isConnected).toBe(true);
  } finally {doc.destroy();setAssetBridge(null);}
});
test('R4 partitioned fallback appends at most one batch per observer per conflict',async()=>{
  vi.useFakeTimers();const raw=conflict(10),bytes=Y.encodeStateAsUpdate(raw);
  const docs=Array.from({length:8},(_,i)=>{const d=new Y.Doc();Y.applyUpdate(d,bytes);d.clientID=100+i;setIdentityRepairWritable(d,true);return d;});
  try {
    docs.forEach(docToJSON);await Promise.resolve();await Promise.resolve();await vi.advanceTimersByTimeAsync(10000);
    docs.forEach(d=>expect(d.getArray('_blockIds').length).toBe(1));
    const updates=docs.map(d=>Y.encodeStateAsUpdate(d));docs.forEach(d=>updates.forEach(u=>Y.applyUpdate(d,u,'net')));
    await vi.advanceTimersByTimeAsync(10000);docs.forEach(d=>expect(d.getArray('_blockIds').length).toBe(8));
  } finally {docs.forEach(d=>d.destroy());raw.destroy();vi.useRealTimers();}
});
test('R6 Present plus a read-only editor never enables repair on the live document',async()=>{
  const {PresentBlocks}=await import('../PresentBlocks');vi.useFakeTimers();const doc=conflict();doc.clientID=11;let writes=0;doc.on('update',()=>writes++);
  try{render(<><BlockEditor doc={doc} readOnly/><PresentBlocks doc={doc} blocks={rootBlocks(doc).toArray()}/></>);await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(writes).toBe(0);expect(doc.share.has('_blockIds')).toBe(false);}
  finally{doc.destroy();vi.useRealTimers();}
});
test('R6 only a mounted editor with resolved permission owns the repair lease',async()=>{
  const {PresentBlocks}=await import('../PresentBlocks');const {IdentityRepairPermission}=await import('../identityRepairHost');
  vi.useFakeTimers();const doc=conflict();doc.clientID=11;let writes=0;doc.on('update',(_u:Uint8Array,origin:unknown)=>{if(origin==='block-identity')writes++;});
  const content=(allowed:boolean,editor:boolean)=><IdentityRepairPermission.Provider value={allowed}>{editor&&<BlockEditor doc={doc}/>}<PresentBlocks doc={doc} blocks={rootBlocks(doc).toArray()}/></IdentityRepairPermission.Provider>;
  try{const {rerender}=render(content(false,true));await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(writes).toBe(0);
    rerender(content(true,true));await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(writes).toBe(1);
    rerender(content(true,false));act(()=>{rootBlocks(doc).push([findBlock(doc,'a')!.block.clone()]);});const before=writes;await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(writes).toBe(before);
  }finally{doc.destroy();vi.useRealTimers();}
});
