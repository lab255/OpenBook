import * as Y from 'yjs';
import {
  blockText, createSeededDoc, dropBeside, findBlock, insertBlock,
  makeTable, moveBlock, nestInToggle, removeBlock, rootBlocks,
  setBlockProp, tableInsertRow, tableInsertColumn, tableMoveRow, tableGrid,
} from '../model';

export const create = (replica: number): Y.Doc => {
  const doc = createSeededDoc([
    {id: 'toggle', type: 'togglelist', text: 'T', children: [{id: 'child', type: 'paragraph', text: 'child'}]},
    {id: 'a', type: 'paragraph', text: 'abc'},
    {id: 'b', type: 'paragraph', text: 'def'},
    {...makeTable(2, 2), id: 'table'},
  ]);
  doc.clientID = replica + 10;
  return doc;
};
export const operations = {
  insert: (doc: Y.Doc, r: number) => insertBlock(doc, rootBlocks(doc), 1, {id: `new-${r}`, type: 'paragraph', text: 'new'}),
  delete: (doc: Y.Doc) => removeBlock(doc, 'b'),
  move: (doc: Y.Doc) => moveBlock(doc, 'a', null, 4),
  text: (doc: Y.Doc) => {
    const b = findBlock(doc, 'a');
    if (b) blockText(b.block)!.insert(1, '!');
  },
  format: (doc: Y.Doc) => {
    const b = findBlock(doc, 'a');
    if (b) blockText(b.block)!.format(0, 1, {b: true});
  },
  props: (doc: Y.Doc) => {
    const b = findBlock(doc, 'a');
    if (b) doc.transact(() => setBlockProp(b.block, 'align', 'center'), 'local');
  },
  nest: (doc: Y.Doc) => nestInToggle(doc, 'a'),
  unnest: (doc: Y.Doc) => nestInToggle(doc, 'child', true),
  columns: (doc: Y.Doc) => dropBeside(doc, 'b', 'a', 'right'),
  row: (doc: Y.Doc) => tableInsertRow(doc, 'table', 1),
  column: (doc: Y.Doc) => tableInsertColumn(doc, 'table', 1),
  rowMove: (doc: Y.Doc) => tableMoveRow(doc, 'table', String(tableGrid(findBlock(doc, 'table')!.block).rows[0].get('id')), 1),
};
export type Op = keyof typeof operations;
