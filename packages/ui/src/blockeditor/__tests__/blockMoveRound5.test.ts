import * as Y from 'yjs';
import {expect,test,vi} from 'vitest';
import * as m from '../model';
const orders=[[10,20,30],[10,30,20],[20,10,30],[20,30,10],[30,10,20],[30,20,10]];
function replicas(ids:number[], blocks:m.NewBlock[]){const base=m.createSeededDoc(blocks);const docs=ids.map(id=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(base));d.clientID=id;m.setIdentityRepairWritable(d,true);return d;});base.destroy();return docs;}
async function settle(docs:Y.Doc[]){for(let i=0;i<4;i++){docs.forEach(m.docToJSON);await Promise.resolve();const updates=docs.map(d=>Y.encodeStateAsUpdate(d));docs.forEach(d=>updates.forEach(u=>Y.applyUpdate(d,u,'net')));}}
function original(docs:Y.Doc[]){for(const doc of docs){const fresh=m.decodeSnapshot(m.encodeSnapshot(doc));for(const d of [doc,fresh]){expect(m.docToJSON(d).filter(b=>b.id==='T')).toHaveLength(1);expect(m.findBlock(d,'T')).not.toBeNull();expect(m.docToJSON(d)).toEqual(m.docToJSON(docs[0]));}fresh.destroy();}}
test.each(['moveBlock','moveBlocks','dropBeside'])('R5 moves a table with a synthetic void cell: %s',api=>{
  const docs=replicas([10,20],[{...m.makeTable(2,2),id:'table'},{id:'tail',type:'paragraph'}]);
  try{m.tableInsertRow(docs[0],'table',1);m.tableInsertColumn(docs[1],'table',1);const updates=docs.map(d=>Y.encodeStateAsUpdate(d));docs.forEach(d=>updates.forEach(u=>Y.applyUpdate(d,u)));
    expect(JSON.stringify(m.docToJSON(docs[0]))).toContain('-void-');
    if(api==='moveBlock')m.moveBlock(docs[0],'table',null,2);else if(api==='moveBlocks')m.moveBlocks(docs[0],['table'],null,2);else m.dropBeside(docs[0],'table','tail','left');
    expect(m.findBlock(docs[0],'table')).not.toBeNull();const fresh=m.decodeSnapshot(m.encodeSnapshot(docs[0]));expect(m.docToJSON(fresh)).toEqual(m.docToJSON(docs[0]));fresh.destroy();
  }finally{docs.forEach(d=>d.destroy());}
});
test.each(orders)('R5 third-party delete/undo/redo retains an original holder: clients %s %s %s',async(a,b,c)=>{
  const docs=replicas([a,b,c],[{id:'T',type:'togglelist',text:'T',children:[{id:'x',type:'paragraph',text:'x'}]},{id:'tail',type:'paragraph'}]);
  const history=new Y.UndoManager(m.rootBlocks(docs[2]),{trackedOrigins:new Set(['local']),captureTimeout:0});
  try{m.moveBlock(docs[0],'T',null,2);m.moveBlock(docs[1],'T',null,0);await settle(docs);original(docs);
    const alias=m.docToJSON(docs[2]).find(b=>b.type==='togglelist'&&b.id!=='T')!.id;
    m.removeBlock(docs[2],alias);await settle(docs);original(docs);
    history.undo();await settle(docs);original(docs);expect(m.docToJSON(docs[0]).map(b=>b.id)).toContain(alias);
    history.redo();await settle(docs);original(docs);
  }finally{history.destroy();docs.forEach(d=>d.destroy());}
});
test.each(orders)('R5 reclaim then re-conflict retains an original holder: clients %s %s %s',async(a,b,c)=>{
  const docs=replicas([a,b,c],[{id:'T',type:'togglelist',children:[{id:'x',type:'paragraph',text:'x'}]},{id:'tail',type:'paragraph'}]);
  try{m.moveBlock(docs[0],'T',null,2);m.moveBlock(docs[1],'T',null,0);await settle(docs);
    m.removeBlock(docs[2],'T');await settle(docs);original(docs);
    m.moveBlock(docs[0],'T',null,2);m.moveBlock(docs[1],'T',null,0);await settle(docs);original(docs);
    m.removeBlock(docs[2],'T');await settle(docs);original(docs);
  }finally{docs.forEach(d=>d.destroy());}
});
test('R5 an unconfigured document never writes repair metadata',async()=>{
  vi.useFakeTimers();const docs=replicas([10,20],[{id:'T',type:'paragraph'},{id:'tail',type:'paragraph'}]);const observer=new Y.Doc();observer.clientID=10;
  try{m.moveBlock(docs[0],'T',null,2);m.moveBlock(docs[1],'T',null,0);docs.forEach(d=>Y.applyUpdate(observer,Y.encodeStateAsUpdate(d)));let writes=0;observer.on('update',()=>writes++);
    m.docToJSON(observer);await Promise.resolve();await vi.advanceTimersByTimeAsync(10000);expect(writes).toBe(0);expect(observer.share.has('_blockIds')).toBe(false);
  }finally{docs.forEach(d=>d.destroy());observer.destroy();vi.useRealTimers();}
});
test.each(orders)('R5 plain mover undo and redo preserve online addresses: clients %s %s %s',async(a,b,c)=>{
  const docs=replicas([a,b,c],[{id:'T',type:'togglelist',text:'T',children:[{id:'x',type:'paragraph',text:'x'}]},{id:'tail',type:'paragraph'}]);
  const histories=docs.slice(0,2).map(d=>new Y.UndoManager(m.rootBlocks(d),{trackedOrigins:new Set(['local']),captureTimeout:0}));
  try{m.moveBlock(docs[0],'T',null,2);m.moveBlock(docs[1],'T',null,0);await settle(docs);
    const ids=m.docToJSON(docs[0]).map(b=>b.id).sort();
    for(const history of histories){history.undo();await settle(docs);original(docs);expect(m.docToJSON(docs[0]).map(b=>b.id).sort()).toEqual(ids);history.redo();await settle(docs);original(docs);expect(m.docToJSON(docs[0]).map(b=>b.id).sort()).toEqual(ids);}
  }finally{histories.forEach(h=>h.destroy());docs.forEach(d=>d.destroy());}
});
test.each(orders)('R5 observer redo does not rename the untouched keeper: clients %s %s %s',async(a,b,c)=>{
  const docs=replicas([a,b,c],[{id:'T',type:'paragraph',text:'T'},{id:'tail',type:'paragraph'}]);
  const history=new Y.UndoManager(m.rootBlocks(docs[2]),{trackedOrigins:new Set(['local']),captureTimeout:0});
  try{m.moveBlock(docs[0],'T',null,2);m.moveBlock(docs[1],'T',null,0);await settle(docs);
    const keeper=m.findBlock(docs[2],'T')!.block;
    const alias=m.docToJSON(docs[2]).find(b=>b.id!=='T'&&b.id!=='tail')!.id;
    m.removeBlock(docs[2],alias);await settle(docs);history.undo();await settle(docs);
    const beforeRedo=m.blockId(keeper);history.redo();await settle(docs);
    expect(m.blockId(keeper)).toBe(beforeRedo);original(docs);
  }finally{history.destroy();docs.forEach(d=>d.destroy());}
});
test('R5 seed 2380: conflict routing cannot side-drop a moved container into its own deleted columns',async()=>{
  const docs=replicas([11,22,33],[{id:'T',type:'togglelist',children:[{id:'x',type:'paragraph'},{id:'U',type:'togglelist',children:[{id:'y',type:'paragraph'}]}]},{id:'a',type:'paragraph'},{id:'b',type:'paragraph'},{id:'c',type:'paragraph'},{id:'P',type:'columns',children:[{id:'L',type:'column',children:[{id:'l',type:'paragraph'}]},{id:'R',type:'column',children:[{id:'r',type:'paragraph'}]}]}]);
  try{m.moveBlocks(docs[1],['T','b'],null,3);m.nestInToggle(docs[2],'x',true);m.dropBeside(docs[1],'r','U','left');await settle(docs);
    const before=m.docToJSON(docs[1]);expect(()=>m.dropBeside(docs[1],'T','U','left')).not.toThrow();expect(m.docToJSON(docs[1])).toEqual(before);
  }finally{docs.forEach(d=>d.destroy());}
});
test('KNOWN VIOLATION C1-ID-HOLDER-UNDO online undo can replace the original-ID holder',async()=>{
  let switches=0;
  for(const clients of orders){
    const docs=replicas(clients,[{id:'T',type:'togglelist',children:[{id:'x',type:'paragraph',text:'child'}]},{id:'tail',type:'paragraph'}]);
    const history=new Y.UndoManager(m.rootBlocks(docs[2]),{trackedOrigins:new Set(['local']),captureTimeout:0});
    try{m.moveBlock(docs[2],'T',null,2);await settle(docs);m.moveBlock(docs[0],'T',null,0);await settle(docs);
      const holder=m.findBlock(docs[0],'T')!.block;history.undo();await settle(docs);
      expect(holder._item?.deleted).toBe(false);expect(m.docToJSON(docs[0]).filter(b=>b.type==='togglelist')).toHaveLength(2);original(docs);
      const switched=m.findBlock(docs[0],'T')!.block !== holder;expect(switched).toBe(clients[2]<clients[0]);if(switched)switches++;
    }finally{history.destroy();docs.forEach(d=>d.destroy());}
  }
  expect(switches).toBe(3);
});
