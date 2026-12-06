import * as Y from 'yjs';
import {expect} from 'vitest';
import {createSeededDoc, docToJSON, moveBlock, insertBlock, findBlock, blockChildren, blockText, makeTable, type BlockJSON} from '../model';
import {assertNoHiddenLiveIds, assertStructure, binaryReload} from './replicaHarness';
import {encodeSnapshot} from '../model';

/** Reproducible offline moves, insertions and edits, including whole tables.
 * Table ordering operations retain their separately registered known violation. */
export function runMoveFuzz(check?: (doc: Y.Doc, json: BlockJSON[]) => void, count = 3000): void {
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
    const docs = [10, 20].map(client => { const d = new Y.Doc(); Y.applyUpdate(d, bytes); d.clientID = client; return d; });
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
      }
      const updates = docs.map(d => Y.encodeStateAsUpdate(d));
      const order = random(2) ? [1, 0] : [0, 1];
      for (const peer of order) Y.applyUpdate(docs[peer], updates[1 - peer]);
      // Materialize on both peers, then deliver the concurrent identity writes.
      docs.forEach(docToJSON);
      const repairs = docs.map(d => Y.encodeStateAsUpdate(d));
      for (const peer of order) Y.applyUpdate(docs[peer], repairs[1 - peer]);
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
}
