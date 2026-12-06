import * as Y from 'yjs';
import {expect,test} from 'vitest';
import {createSeededDoc,moveBlock,findBlock,blockText,docToJSON,resolvedBlocks} from '../model';
function setup(){
  const seed=createSeededDoc([{id:'a',type:'paragraph',text:'a'},{id:'z',type:'paragraph'}]);
  const docs=[10,20].map(client=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(seed));d.clientID=client;moveBlock(d,'a',null,2);blockText(findBlock(d,'a')!.block)!.insert(0,client===10?'A':'B');return d;});
  const c=new Y.Doc();docs.forEach(d=>Y.applyUpdate(c,Y.encodeStateAsUpdate(d)));resolvedBlocks(c).repair();seed.destroy();return {docs,c};
}
test('KNOWN VIOLATION C1-ID-STABILITY unseen repair does not travel with an offline clone',()=>{
  const {docs,c}=setup();const previous=docToJSON(c).find(b=>b.text?.[0]?.t==='Ba')!.id;
  moveBlock(docs[1],'a',null,0);Y.applyUpdate(c,Y.encodeStateAsUpdate(docs[1]));
  const moved=docToJSON(c).find(b=>b.text?.[0]?.t==='Ba')!;
  expect(moved.id).not.toBe(previous);expect(findBlock(c,previous)).toBeNull();[...docs,c].forEach(d=>d.destroy());
});
test('KNOWN VIOLATION C1-ID-STABILITY unseen lower-client move changes the original-ID lineage',()=>{
  const {docs,c}=setup();expect(blockText(findBlock(c,'a')!.block)!.toString()).toBe('Aa');
  const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(docs[1]));d.clientID=5;moveBlock(d,'a',null,0);Y.applyUpdate(c,Y.encodeStateAsUpdate(d));
  expect(blockText(findBlock(c,'a')!.block)!.toString()).toBe('Ba');[...docs,c,d].forEach(doc=>doc.destroy());
});
