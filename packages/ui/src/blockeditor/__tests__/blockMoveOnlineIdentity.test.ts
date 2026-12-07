import {setIdentityRepairWritable} from '../model';
import * as Y from 'yjs';
import {expect,test} from 'vitest';
import {createSeededDoc,moveBlock,removeBlock,findBlock,docToJSON,rootBlocks,blockText,encodeSnapshot,decodeSnapshot} from '../model';
function setup(){
  const base=createSeededDoc([{id:'a',type:'paragraph',text:'copy'},{id:'z',type:'paragraph'}]);
  const docs=[10,20].map(client=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(base));d.clientID=client;setIdentityRepairWritable(d,true);return d;});
  const histories=docs.map(d=>new Y.UndoManager(rootBlocks(d),{trackedOrigins:new Set(['local']),captureTimeout:0}));
  docs.forEach((d,i)=>{moveBlock(d,'a',null,i?0:2);blockText(findBlock(d,'a')!.block)!.insert(0,`${i}:`);});base.destroy();return {docs,histories};
}
async function settle(docs:Y.Doc[]){for(let i=0;i<3;i++){docs.forEach(docToJSON);await Promise.resolve();await Promise.resolve();const bytes=docs.map(d=>Y.encodeStateAsUpdate(d));for(const d of docs)for(const b of bytes)Y.applyUpdate(d,b,'net');}}
test.each([false,true])('R4 sole survivor reclaims original id with repair already delivered=%s',async repair=>{
  const {docs,histories}=setup();const bytes=docs.map(d=>Y.encodeStateAsUpdate(d));docs.forEach(d=>bytes.forEach(b=>Y.applyUpdate(d,b,'net')));
  if(repair)await settle(docs);
  const alias=docToJSON(docs[0]).find(b=>b.id!=='a'&&b.type==='paragraph'&&b.text?.[0].t.includes('copy'))!.id;
  removeBlock(docs[0],'a');await settle(docs);
  for(const d of docs){expect(blockText(findBlock(d,'a')!.block)!.toString()).toBe('1:copy');expect(findBlock(d,alias)?.block).toBe(findBlock(d,'a')!.block);const fresh=decodeSnapshot(encodeSnapshot(d));expect(docToJSON(fresh)).toEqual(docToJSON(d));expect(findBlock(fresh,'a')).not.toBeNull();fresh.destroy();}
  histories.forEach(h=>h.destroy());docs.forEach(d=>d.destroy());
});
test.each([false,true])('R4 online aliased copy preserves alias across undo and redo; further move=%s',async further=>{
  const {docs,histories}=setup();await settle(docs);const alias=docToJSON(docs[1]).find(b=>b.text?.[0].t==='1:copy')!.id;
  if(further)moveBlock(docs[1],alias,null,2);
  histories[1].undo();await settle(docs);expect(findBlock(docs[0],alias)).not.toBeNull();expect(docToJSON(docs[0]).map(b=>b.id)).toContain(alias);
  histories[1].redo();await settle(docs);expect(findBlock(docs[0],alias)).not.toBeNull();expect(docToJSON(docs[0]).map(b=>b.id)).toContain(alias);
  const fresh=decodeSnapshot(encodeSnapshot(docs[0]));expect(findBlock(fresh,alias)).not.toBeNull();fresh.destroy();
  histories.forEach(h=>h.destroy());docs.forEach(d=>d.destroy());
});

test('R4 repeated online undo/redo uses bounded live alias fields, not a growing alias ledger',async()=>{
  const {docs,histories}=setup();await settle(docs);const alias=docToJSON(docs[1]).find(b=>b.text?.[0].t==='1:copy')!.id;
  const batches=docs[0].getArray('_blockIds').length;
  try {for(let i=0;i<20;i++){histories[1].undo();await settle(docs);histories[1].redo();await settle(docs);expect(docToJSON(docs[0]).map(b=>b.id)).toContain(alias);expect(docs[0].getArray('_blockIds').length).toBe(batches);expect(rootBlocks(docs[0]).toArray().filter(b=>b.has('_a')).length).toBeLessThanOrEqual(1);}}
  finally {histories.forEach(h=>h.destroy());docs.forEach(d=>d.destroy());}
});

test('R4 deleting a keeper among three online copies keeps one original holder and resolves both remaining aliases',async()=>{
  const base=createSeededDoc([{id:'a',type:'paragraph',text:'copy'},{id:'z',type:'paragraph'}]);
  const docs=[10,20,30].map(client=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(base));d.clientID=client;moveBlock(d,'a',null,0);return d;});base.destroy();
  try {await settle(docs);const aliases=docToJSON(docs[0]).filter(b=>b.id!=='a'&&b.id!=='z').map(b=>b.id);
    removeBlock(docs[0],'a');await settle(docs);expect(docToJSON(docs[0]).filter(b=>b.id==='a')).toHaveLength(1);for(const alias of aliases)expect(findBlock(docs[0],alias)).not.toBeNull();
    removeBlock(docs[0],aliases[0]);await settle(docs);expect(docToJSON(docs[0]).filter(b=>b.id!=='z').map(b=>b.id)).toEqual(['a']);expect(findBlock(docs[0],aliases[1])?.block).toBe(findBlock(docs[0],'a')?.block);
  } finally {docs.forEach(d=>d.destroy());}
});
test('R4 undoing deletion restores an aliased copy under the same alias',async()=>{
  const {docs,histories}=setup();await settle(docs);const alias=docToJSON(docs[1]).find(b=>b.text?.[0].t==='1:copy')!.id;
  try {removeBlock(docs[1],alias);await settle(docs);histories[1].undo();await settle(docs);expect(docToJSON(docs[0]).map(b=>b.id)).toContain(alias);}
  finally {histories.forEach(h=>h.destroy());docs.forEach(d=>d.destroy());}
});
