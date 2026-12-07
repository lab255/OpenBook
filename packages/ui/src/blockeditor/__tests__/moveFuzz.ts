import * as Y from 'yjs';
import {expect} from 'vitest';
import {createSeededDoc, docToJSON, moveBlock, insertBlock, findBlock, blockChildren, blockText, makeTable, setIdentityRepairWritable, type BlockJSON} from '../model';
import {assertNoHiddenLiveIds, assertStructure, binaryReload} from './replicaHarness';
import {encodeSnapshot} from '../model';

/** Reproducible offline moves, insertions and edits, including whole tables.
 * Table ordering operations retain their separately registered known violation. */
export async function runMoveFuzz(check?: (doc: Y.Doc, json: BlockJSON[]) => void, count = 3000, writable = true): Promise<void> {
  let writes=0;
  const seed = createSeededDoc([
    {id: 'T', type: 'togglelist', children: [{id: 'x', type: 'paragraph', text: 'x'}]},
    {id: 'U', type: 'togglelist', children: [{id: 'u', type: 'paragraph', text: 'u'}]},
    {id: 'y', type: 'paragraph', text: 'y'}, {id: 'z', type: 'paragraph', text: 'z'},
    {...makeTable(2, 2), id: 'table'},
  ]);
  const bytes = Y.encodeStateAsUpdate(seed); seed.destroy();
  for (let seedNumber = 1; seedNumber <= count; seedNumber++) {
    let state = seedNumber;
    const random = (n: number): number => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) % n; };
    const docs = [10, 20].map(client => { const d = new Y.Doc(); Y.applyUpdate(d, bytes); d.clientID = client; setIdentityRepairWritable(d,writable); d.on('update',(_u:Uint8Array,origin:unknown)=>{if(origin==='block-identity')writes++;}); return d; });
    try {
      for (let step = 0; step < 8; step++) {
        const peer = random(2), doc = docs[peer];
        const id = ['T', 'U', 'x', 'u', 'y', 'z', 'table'][random(7)];
        const target = [null, 'T', 'U'][random(3)];
        const action = random(4);
        if (action < 2) moveBlock(doc, id, target, random(5));
        else if (action === 2) {
          const container = findBlock(doc, target ?? 'T');
          if (container) insertBlock(doc, blockChildren(container.block)!, 0, {id: `new-${peer}-${step}`, type: 'paragraph', text: 'new'});
        } else {
          const found = findBlock(doc, id); const text = found && blockText(found.block);
          if (text) text.insert(0, 'edit:');
        }
        docs.forEach(assertNoHiddenLiveIds);
        await Promise.resolve(); await Promise.resolve();
      }
      const updates = docs.map(d => Y.encodeStateAsUpdate(d));
      const order = random(2) ? [1, 0] : [0, 1];
      for (const peer of order) Y.applyUpdate(docs[peer], updates[1 - peer]);
      // Flush the real deferred writer, exchange its updates, then fixed point.
      for(let turn=0;turn<4;turn++){
        docs.forEach(docToJSON);await Promise.resolve();await Promise.resolve();
        const repairs=docs.map(d=>Y.encodeStateAsUpdate(d));
        for(const peer of order)Y.applyUpdate(docs[peer],repairs[1-peer],'net');
      }
      for (const doc of docs) {
        assertNoHiddenLiveIds(doc); assertStructure(docToJSON(doc));
        expect(docToJSON(doc), `seed ${seedNumber}`).toEqual(docToJSON(docs[0]));
        check?.(doc, docToJSON(doc));
        const fresh = binaryReload(encodeSnapshot(doc));
        try { assertNoHiddenLiveIds(fresh); check?.(fresh, docToJSON(fresh)); }
        finally { fresh.destroy(); }
      }
    } catch (error) { throw new Error(`move fuzz seed ${seedNumber}: ${String(error)}`); }
    finally { docs.forEach(d => d.destroy()); }
  }
  if(writable)expect(writes).toBeGreaterThan(0);else expect(writes).toBe(0);
  (globalThis as unknown as {process:{stdout:{write(s:string):void}}}).process.stdout.write(`C1_MOVE_FUZZ writable=${writable} seeds=${count} writes=${writes}\n`);
}

/** Online identity lifetime: delivered conflict, optional further move, undo/redo,
 * keeper deletion and reload. Separate from the unchanged offline schedule corpus. */
export async function runOnlineIdentityFuzz(check?: (doc: Y.Doc, json: BlockJSON[]) => void, count=300): Promise<void> {
  const {removeBlock, rootBlocks} = await import('../model');
  const settle = async (docs:Y.Doc[]) => {
    for(let i=0;i<4;i++){docs.forEach(docToJSON);await Promise.resolve();await Promise.resolve();const updates=docs.map(d=>Y.encodeStateAsUpdate(d));docs.forEach(d=>updates.forEach(u=>Y.applyUpdate(d,u,'net')));}
    for(const doc of docs){assertNoHiddenLiveIds(doc);assertStructure(docToJSON(doc));expect(docToJSON(doc)).toEqual(docToJSON(docs[0]));check?.(doc,docToJSON(doc));const fresh=binaryReload(encodeSnapshot(doc));expect(docToJSON(fresh)).toEqual(docToJSON(doc));check?.(fresh,docToJSON(fresh));fresh.destroy();}
  };
  const ids=(blocks:BlockJSON[]):string[]=>blocks.flatMap(b=>[b.id,...ids(b.children??[])]);
  for(let seedNumber=1;seedNumber<=count;seedNumber++)for(const clients of [[10,20,30],[10,30,20],[20,10,30],[20,30,10],[30,10,20],[30,20,10]]){
    let state=seedNumber;const random=(n:number)=>{state^=state<<13;state^=state>>>17;state^=state<<5;return(state>>>0)%n;};
    const base=createSeededDoc([{id:'T',type:'togglelist',children:Array.from({length:1+random(5)},(_,i)=>({id:`child${i}`,type:'togglelist',text:`child${i}`,children:[{id:`leaf${i}`,type:'paragraph',text:`seed${seedNumber}`}]}))},{id:'tail',type:'paragraph'}]);
    const docs=clients.map(client=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(base));d.clientID=client;setIdentityRepairWritable(d,true);return d;});base.destroy();
    const mover=clients[0]>clients[1]?0:1;
    const history=new Y.UndoManager(rootBlocks(docs[mover]),{trackedOrigins:new Set(['local']),captureTimeout:0});
    const observer=new Y.UndoManager(rootBlocks(docs[2]),{trackedOrigins:new Set(['local']),captureTimeout:0});
    try{
      docs.slice(0,2).forEach((d,i)=>moveBlock(d,'T',null,i?0:2));await settle(docs);
      const copy=docToJSON(docs[1]).find(b=>b.type==='togglelist'&&b.id!=='T')!;const aliases=ids([copy]);
      if(random(2))moveBlock(docs[mover],copy.id,null,random(4));
      history.undo();await settle(docs);expect(ids(docToJSON(docs[0]))).toEqual(expect.arrayContaining(aliases));
      history.redo();await settle(docs);expect(ids(docToJSON(docs[0]))).toEqual(expect.arrayContaining(aliases));
      // A fully online third party restores the aliased branch, even when its
      // insertion client sorts before the keeper. Check both undo and redo.
      removeBlock(docs[2],copy.id);await settle(docs);
      observer.undo();await settle(docs);expect(ids(docToJSON(docs[0]))).toEqual(expect.arrayContaining(aliases));
      observer.redo();await settle(docs);observer.undo();await settle(docs);
      removeBlock(docs[0],'T');await settle(docs);
      expect(docToJSON(docs[0]).filter(b=>b.type==='togglelist').map(b=>b.id)).toEqual(['T']);
      expect(findBlock(docs[0],copy.id)?.block).toBe(findBlock(docs[0],'T')?.block);
      // Reclaimed lineage is concurrently cloned again, carrying equal _a.
      docs.slice(0,2).forEach((d,i)=>moveBlock(d,'T',null,i?0:2));await settle(docs);
      removeBlock(docs[2],'T');await settle(docs);
      expect(docToJSON(docs[0]).filter(b=>b.type==='togglelist')).toHaveLength(1);
    }catch(error){throw new Error(`online identity seed ${seedNumber} clients ${clients}: ${String(error)}`);}
    finally{history.destroy();observer.destroy();docs.forEach(d=>d.destroy());}
  }
}
