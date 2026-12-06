import * as Y from 'yjs';
import {
  blockId, blockText, createSeededDoc, findBlock, insertBlock, mergeWithPrevious,
  removeBlock, rootBlocks, setBlockProp, splitBlock, tableColumns, tableDeleteColumn,
  tableDeleteRow, tableDuplicateRow, tableGrid, tableInsertColumn, tableInsertRow,
  tableMergeCells, tableMoveColumn, tableSplitCell, turnInto,
} from '../model';

export function createExtended(replica: number): Y.Doc {
  const doc = createSeededDoc([
    {id: 'a', type: 'paragraph', text: 'abc'},
    {id: 'b', type: 'paragraph', text: 'def'},
    {id: 'table', type: 'table', props: {header: true}, children: Array.from({length: 3}, (_, r) => ({
      type: 'row', children: Array.from({length: 3}, (_, c) => ({type: 'cell', text: `${r}/${c}`})),
    }))},
  ]);
  doc.clientID = 10 + replica;
  return doc;
}
const text = (doc: Y.Doc): Y.Text | undefined => {
  const found = findBlock(doc, 'a');
  return found ? blockText(found.block) : undefined;
};
export const extendedOperations = {
  split: (doc: Y.Doc) => { splitBlock(doc, 'a', 1); },
  mergePrevious: (doc: Y.Doc) => { mergeWithPrevious(doc, 'b'); },
  turn: (doc: Y.Doc) => turnInto(doc, 'a', 'heading', {level: 2}),
  text: (doc: Y.Doc) => {
    const target = text(doc);
    if (target) target.insert(0, '!');
  },
  format: (doc: Y.Doc) => {
    const target = text(doc);
    if (target?.length) target.format(0, 1, {b: true});
  },
  props: (doc: Y.Doc) => {
    const target = findBlock(doc, 'a');
    if (target) doc.transact(() => setBlockProp(target.block, 'align', 'center'), 'local');
  },
  deleteA: (doc: Y.Doc) => removeBlock(doc, 'a'),
  insert: (doc: Y.Doc, replica: number) => { insertBlock(doc, rootBlocks(doc), 0, {id: `fresh-${replica}`, type: 'paragraph'}); },
  insertRow: (doc: Y.Doc) => tableInsertRow(doc, 'table', 1),
  insertColumn: (doc: Y.Doc) => tableInsertColumn(doc, 'table', 1),
  deleteRow: (doc: Y.Doc) => tableDeleteRow(doc, 'table', 1),
  deleteColumn: (doc: Y.Doc) => tableDeleteColumn(doc, 'table', 1),
  duplicateRow: (doc: Y.Doc) => tableDuplicateRow(doc, 'table', 1),
  moveColumn: (doc: Y.Doc) => {
    const table = findBlock(doc, 'table');
    if (!table) return;
    const colId = tableColumns(table.block)[0]?.id ?? 'c0';
    tableMoveColumn(doc, 'table', colId, 1);
  },
  mergeCells: (doc: Y.Doc) => tableMergeCells(doc, 'table', {top: 0, left: 0, bottom: 0, right: 1}),
  splitCell: (doc: Y.Doc) => {
    const table = findBlock(doc, 'table');
    const cell = table && tableGrid(table.block).cells[0]?.[0];
    if (cell) tableSplitCell(doc, blockId(cell));
  },
};
export type ExtendedOp = keyof typeof extendedOperations;

export const blockPrograms: ExtendedOp[][][] = [
  [['split', 'turn'], ['text', 'mergePrevious']],
  [['turn', 'text'], ['split', 'format']],
  [['deleteA', 'insert'], ['text', 'props']],
];
export const tablePrograms: ExtendedOp[][][] = [
  [['insertRow', 'moveColumn'], ['insertColumn', 'duplicateRow']],
  [['mergeCells', 'splitCell'], ['deleteRow', 'deleteColumn']],
  [['duplicateRow', 'deleteRow'], ['moveColumn', 'insertColumn']],
];
