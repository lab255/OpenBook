import {setIdentityRepairWritable} from '../model';
import * as Y from 'yjs';
import {expect, test} from 'vitest';
import {createSeededDoc, rootBlocks, moveBlock, blockText, findBlock, docToJSON, encodeSnapshot, decodeSnapshot, removeBlock, setBlockProp, type BlockJSON} from '../model';
const seed = () => createSeededDoc([{id: 'T', type: 'togglelist', text: 'container', children: [{id: 'x', type: 'paragraph', text: 'child'}]}, {id: 'z', type: 'paragraph'}]);
const flat = (blocks: BlockJSON[]): BlockJSON[] => blocks.flatMap(b => [b, ...flat(b.children ?? [])]);
function settle(docs: Y.Doc[]) {
  let writes = 0;
  const count = (_u: Uint8Array, origin: unknown) => { if (origin === 'block-identity') writes++; };
  docs.forEach(d => d.on('update', count));
  for (let turn = 0; turn < 4; turn++) {
    docs.forEach(docToJSON);
    const updates = docs.map(d => Y.encodeStateAsUpdate(d));
    for (const doc of docs) for (const update of updates) Y.applyUpdate(doc, update);
  }
  docs.forEach(d => d.off('update', count));
  return writes;
}
for (const count of [2, 3]) test(`R1 ${count} offline movers keep every copy, edit and child; IDs survive later moves/deletes/reload`, () => {
  const docs = Array.from({length: count}, (_, i) => { const doc = seed(); doc.clientID = 10 + i; return doc; });
  docs.forEach((doc, i) => { moveBlock(doc, 'T', null, i % 2 ? 0 : 2); blockText(findBlock(doc, 'x')!.block)!.insert(0, `peer${i}:`); setBlockProp(findBlock(doc, 'T')!.block, 'title', `offline${i}`); });
  expect(settle(docs)).toBeLessThanOrEqual(count * 2);
  const before = docToJSON(docs[0]);
  expect(before.filter(b => b.type === 'togglelist')).toHaveLength(count);
  const ids = flat(before).map(b => b.id); expect(new Set(ids).size).toBe(ids.length);
  for (let i = 0; i < count; i++) { expect(JSON.stringify(before)).toContain(`peer${i}:child`); expect(before.some(b => b.props?.title === `offline${i}`)).toBe(true); }
  for (const doc of docs) expect(docToJSON(doc)).toEqual(before);
  expect(settle(docs)).toBe(0);
  const copies = before.filter(b => b.type === 'togglelist');
  const moved = copies.find(b => b.id !== 'T')!;
  moveBlock(docs[0], moved.id, null, 0); settle(docs);
  expect(docToJSON(docs[0]).find(b => b.id === moved.id)).toEqual(moved);
  removeBlock(docs[0], 'T'); settle(docs);
  expect(docToJSON(docs[0]).find(b => b.id === (count === 2 ? 'T' : moved.id))).toEqual(count === 2 ? {...moved, id: 'T', children: moved.children?.map(child => ({...child, id: 'x'}))} : moved);
  const fresh = decodeSnapshot(encodeSnapshot(docs[0]));
  expect(docToJSON(fresh)).toEqual(docToJSON(docs[0]));
  fresh.destroy(); docs.forEach(d => d.destroy());
});
test('R1 four observers plus an offline replica use one repair writer and quiesce', async () => {
  const a = seed(), b = seed(); a.clientID = 10; b.clientID = 20;
  moveBlock(a, 'T', null, 2); moveBlock(b, 'T', null, 0);
  const updates = [a,b].map(d => Y.encodeStateAsUpdate(d));
  const docs = Array.from({length: 5}, (_, i) => { const doc = new Y.Doc(); updates.forEach(u => Y.applyUpdate(doc, u)); doc.clientID = 10 * (i + 1); setIdentityRepairWritable(doc,true); return doc; });
  const active = docs.slice(0,4);
  let writes = 0; docs.forEach(doc => doc.on('update', (_u: Uint8Array, origin: unknown) => { if (origin === 'block-identity') writes++; }));
  settle(active); await Promise.resolve();await Promise.resolve(); settle(active);
  expect(writes).toBe(1);
  settle(docs); await Promise.resolve();await Promise.resolve(); settle(docs);
  expect(writes).toBe(1); expect(settle(docs)).toBe(0);
  docs.forEach(doc => expect(docToJSON(doc)).toEqual(docToJSON(docs[0])));
  [...docs,a,b].forEach(d => d.destroy());
});
test('R1 identity-only reads preserve complete raw subtrees including containers without a children array', () => {
  const doc = createSeededDoc([{id:'same',type:'paragraph',text:'one'},{id:'same',type:'togglelist',text:'two',children:[{id:'c',type:'paragraph',text:'child'}]}]);
  const raw = rootBlocks(doc).toArray();
  expect(docToJSON(doc)).toHaveLength(2);
  expect(flat(docToJSON(doc))).toHaveLength(3);
  expect(raw.every(b => rootBlocks(doc).toArray().includes(b))).toBe(true);
  expect(Y.encodeStateAsUpdate(doc).length).toBeGreaterThan(0); doc.destroy();
});
for (const kind of ['cell','row'] as const) test(`R1 concurrent ${kind} moves remain distinct despite the constituent-creation exception`, async () => {
  const {makeTable, tableGrid, tableMergeCells, tableSplitCell, blockId, blockChildren} = await import('../model');
  const base = createSeededDoc([{...makeTable(2,2),id:'table'}]);
  const originalGrid = tableGrid(findBlock(base,'table')!.block);
  const anchor = blockId(originalGrid.cells[0][0]!);
  tableMergeCells(base,'table',{top:0,left:0,bottom:1,right:1});tableSplitCell(base,anchor);
  const grid = tableGrid(findBlock(base,'table')!.block);
  const row = blockId(grid.rows[0]), cell = blockId(grid.cells[0][1]!);
  const docs=[10,20].map(client=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(base));d.clientID=client;setIdentityRepairWritable(d,true);return d;});
  docs.forEach((d,i)=>moveBlock(d,kind==='row'?row:cell,kind==='row'?'table':row,i));
  settle(docs);
  for(const doc of docs) {
    const table=findBlock(doc,'table')!.block;
    const rows=blockChildren(table)!.toArray();
    expect(rows).toHaveLength(kind==='row'?3:2);
    const cells=rows.flatMap(r=>blockChildren(r)!.toArray());
    expect(cells).toHaveLength(kind==='row'?6:5);
    expect(new Set(cells.map(blockId)).size).toBe(cells.length);
    expect(tableGrid(table).cells.flat().filter(Boolean)).toHaveLength(cells.length);
    const fresh=decodeSnapshot(encodeSnapshot(doc));expect(docToJSON(fresh)).toEqual(docToJSON(doc));fresh.destroy();
  }
  base.destroy();docs.forEach(d=>d.destroy());
});
