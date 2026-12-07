import {expect, test} from 'vitest';
import {runMoveFuzz, runOnlineIdentityFuzz} from '@book.dev/ui/verification';
import {docToBlocksJSON} from './collabPersist';
test('Q5 client and server projections agree across 3000 move fuzz seeds including tables and reloads', async () => {
  await runMoveFuzz((doc, json) => expect(docToBlocksJSON(doc)).toEqual(json));
}, 120_000);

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

test('R5 online identity lifecycle across all client orderings projects equally on server, every replica and reload', () => runOnlineIdentityFuzz((doc,json)=>expect(docToBlocksJSON(doc)).toEqual(json)),300_000);
