import * as Y from 'yjs';
import {expect,test} from 'vitest';
import fixture from './c1LegacySplits.fixture.json';
import {findBlock,tableSplitCell,tableGrid,blockText,docToJSON} from '../model';
const apply=(d:Y.Doc,s:string)=>Y.applyUpdate(d,Uint8Array.from(atob(s),c=>c.charCodeAt(0)));
test.each(['main/main','head/main'])('M3 %s deterministic split cells keep the legacy 2x2 grid',mode=>{
  const doc=new Y.Doc();apply(doc,fixture.base);
  if(mode==='head/main') {doc.clientID=30;tableSplitCell(doc,'c00');blockText(tableGrid(findBlock(doc,'table')!.block).cells[1][1]!)!.insert(0,'head');}
  else apply(doc,fixture.peers[1]);
  apply(doc,fixture.peers[0]);
  const before=Y.encodeStateAsUpdate(doc);docToJSON(doc);
  const grid=tableGrid(findBlock(doc,'table')!.block);expect(grid.width).toBe(2);expect(grid.cells.flat().filter(Boolean)).toHaveLength(4);
  expect(Y.encodeStateAsUpdate(doc)).toEqual(before);doc.destroy();
});
