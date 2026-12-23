import {expect, test} from 'vitest';
import {runMoveFuzz, runOnlineIdentityFuzz} from '@book.dev/ui/verification';
import {docToBlocksJSON} from './collabPersist';
test.each(Array.from({length: 30}, (_, i) => 1 + i * 100))(
  'Q5 client and server projections agree including tables and reloads, 100 seeds from %i',
  start => runMoveFuzz((doc, json) => expect(docToBlocksJSON(doc)).toEqual(json), 100, true, start), 120_000);

test('Q5 legacy duplicate tables retain both grids with the same client/server identities', async () => {
  const {createSeededDoc, rootBlocks, docToJSON, blockChildren} = await import('@book.dev/ui/verification');
  const doc = createSeededDoc(['one', 'two'].map(text => ({id: 'table', type: 'table', children: [{id: 'row', type: 'row', children: [{id: 'cell', type: 'cell', text}]}]})));
  const strip = (list: ReturnType<typeof rootBlocks>): void => {
    for (const b of list) { b.delete('_openbookMoveOrigin'); const children = blockChildren(b); if (children) strip(children); }
  };
  strip(rootBlocks(doc));
  try {
    const projected = docToBlocksJSON(doc);
    expect(projected).toHaveLength(2);
    expect(projected.every(table => table.children?.length === 1 && table.children[0].children?.length === 1)).toBe(true);
    expect(projected).toEqual(docToJSON(doc));
  } finally { doc.destroy(); }
});

test.each(Array.from({length: 30}, (_, i) => 1 + i * 10))(
  'R5 online identity projects equally on server, every replica and reload, 10 seeds from %i',
  start => runOnlineIdentityFuzz((doc, json) => expect(docToBlocksJSON(doc)).toEqual(json), 10, start), 300_000);
