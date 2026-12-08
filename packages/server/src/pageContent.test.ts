import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot, type StoredPage} from '@book.dev/sdk';
import {tableMergeCells, docToJSON, encodeSnapshot, create, operations, findBlock, blockText, seed, projectCanvas, registerPropsProjection} from '@book.dev/ui/verification';
import {mergePageContent} from './pageContent';

const page = (doc: Y.Doc): StoredPage => ({id: 'p', rev: 1, name: 'p', data: {...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeSnapshot(doc)}, properties: {}, parentId: null, databaseId: null, hostedDatabaseId: null, deletedAt: null, createdAt: '', updatedAt: ''});
const reload = (data: StoredPage['data']) => { const doc = new Y.Doc(); Y.applyUpdate(doc, Buffer.from((data.blockdoc as {update: string}).update, 'base64')); return doc; };

test('JSON table subtree seed round-trips sorted cells, spans and generated ids', () => {
  for (let n = 0; n < 24; n++) {
    const doc = create(0);
    for (let i = 0; i < n % 5; i++) operations.row(doc);
    if (n % 2) operations.rowMove(doc);
    if (n % 3) operations.column(doc);
    if (n % 4 === 0) tableMergeCells(doc, 'table', {top: 0, left: 0, bottom: 0, right: 1});
    const before = page(doc);
    const blocks = docToJSON(doc);
    const table = blocks.find(block => block.id === 'table')!;
    table.props = {...table.props, test: n};
    const changed = mergePageContent(before, {...before.data, blockdoc: {blocks}});
    const fresh = reload(changed);
    expect(docToJSON(fresh)).toEqual(blocks);
    fresh.destroy(); doc.destroy();
  }
});

test.each(['constant', 'variable'] as const)('canvas subtree reseeding retains %s pressure; server projection gap belongs to fix/server-projection-parity', mode => {
  const unregister = registerPropsProjection('canvas', projectCanvas);
  const doc = new Y.Doc(); Y.applyUpdate(doc, seed(mode));
  try {
    const before = page(doc), blocks = docToJSON(doc);
    blocks[0].props = {...blocks[0].props, width: 777};
    const changed = mergePageContent(before, {...before.data, blockdoc: {blocks}});
    const fresh = reload(changed);
    try {
      expect(docToJSON(fresh)).toEqual(blocks); // editor seed/project round-trip
      const plain = JSON.parse(JSON.stringify(changed.blockdoc)).blocks;
      expect(plain).not.toEqual(blocks); // existing C7-SERVER-PROJECTION, separate worker
    } finally { fresh.destroy(); }
  } finally { doc.destroy(); unregister(); }
});

test('KNOWN VIOLATION C5-JSON-LEGACY table JSON replacement loses unconfirmed edits inside that block, even with a current revision', () => {
  const doc = create(0), before = page(doc), peer = reload(before.data);
  const table = findBlock(peer, 'table')!.block;
  const row = (table.get('children') as Y.Array<Y.Map<unknown>>).get(0);
  const cell = (row.get('children') as Y.Array<Y.Map<unknown>>).get(0);
  (cell.get('text') as Y.Text).insert(0, 'unconfirmed');
  blockText(findBlock(peer, 'a')!.block)!.insert(0, 'outside ');
  const blocks = docToJSON(doc); blocks.find(b => b.id === 'table')!.props = {tool: true};
  const accepted = mergePageContent(before, {...before.data, blockdoc: {blocks}});
  const late = mergePageContent({...before, data: accepted}, {...before.data, blockdoc: encodeSnapshot(peer)});
  const fresh = reload(late);
  try {
    expect(JSON.stringify(docToJSON(fresh))).not.toContain('unconfirmed');
    expect(blockText(findBlock(fresh, 'a')!.block)!.toString()).toBe('outside abc');
  } finally { fresh.destroy(); doc.destroy(); peer.destroy(); }
});
