import * as Y from 'yjs';
import {jsonPageSeed, seedBlockTree, type SeedBlock, type PageSnapshot} from '@book.dev/sdk';
import {encodeServerBlockDoc} from './collabPersist';

export const blockSeedFactory = {
  map: (entries: Array<[string, unknown]>) => new Y.Map(entries),
  array: (items: unknown[]) => { const array = new Y.Array(); array.push(items); return array; },
  text: (runs: Array<{t: string; a?: Record<string, unknown>}>) => {
    const text = new Y.Text(); let offset = 0;
    for (const run of runs) { text.insert(offset, run.t, run.a ?? {}); offset += run.t.length; }
    return text;
  },
};

/** Materialize only JSON block documents. Legacy EditorJS compatibility is explicit. */
export async function materializePageSeed(id: string, data: PageSnapshot, contentEpoch?: number): Promise<PageSnapshot> {
  const blockdoc = data.blockdoc as {update?: string; blocks?: SeedBlock[]} | undefined;
  if (!blockdoc || blockdoc.update || !blockdoc.blocks) return data;
  const plan = await jsonPageSeed(id, contentEpoch, blockdoc.blocks);
  const seed = new Y.Doc(); seed.clientID = plan.clientID;
  try {
    seed.getMap('_jsonSeed').set('hash', plan.hash);
    seed.getArray('blocks').push(plan.blocks.map(block => seedBlockTree(block, blockSeedFactory)));
    return {...data, editor: 'blocks', blockdoc: encodeServerBlockDoc(seed)};
  } finally { seed.destroy(); }
}
