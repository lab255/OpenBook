import {expect, it} from 'vitest';
import {mirrorNeedsReader} from './mirror';
import {materializePageSeed} from './pageSeed';

// Use independent binary snapshots. A store round trip can merge histories
// or regenerate the JSON projection, masking a missed type in the byte scan.
it('finds every expression type in update-only pages and ignores matches in prose', async () => {
  const snapshot = async (block: unknown) => {
    const data = await materializePageSeed('page', {
      editorjs: {blocks: []}, values: [], names: [], editor: 'blocks', blockdoc: {v: 1, blocks: [block]},
    });
    (data.blockdoc as {blocks: unknown[]}).blocks = [];
    return data;
  };
  for (const type of ['formula', 'code', 'searchselect', 'tagfield', 'statuslight', 'progressbar', 'kitchart']) {
    const data = await snapshot({id: 'b', type, props: {live: true, dynamic: true, source: '1 + 2'}});
    expect(mirrorNeedsReader(data), type).toBe(true);
  }
  expect(mirrorNeedsReader(await snapshot({id: 'p', type: 'paragraph', text: [{t: 'a formula'}]}))).toBe(false);
});

it('checks a stale formula list only if the authoritative update is unreadable', async () => {
  const data = await materializePageSeed('plain', {
    editorjs: {blocks: []}, values: [], names: [], editor: 'blocks',
    blockdoc: {v: 1, blocks: [{id: 'p', type: 'paragraph'}]},
  });
  const doc = data.blockdoc as {update: string; blocks: unknown[]};
  doc.blocks = [{id: 'f', type: 'formula'}];
  expect(mirrorNeedsReader(data)).toBe(false);
  doc.update = 'AQ=='; // truncated update with no type strings
  expect(mirrorNeedsReader(data)).toBe(true);
});
