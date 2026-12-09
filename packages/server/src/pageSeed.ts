import {patchBlockJsonExtras} from './blockJsonExtras';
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
export async function materializePageSeed(id: string, data: PageSnapshot, contentEpoch?: number, heal = false): Promise<PageSnapshot> {
  const blockdoc = data.blockdoc as {update?: string; blocks?: SeedBlock[]} | undefined;
  if (!blockdoc || blockdoc.update) return data;
  // Preserve raw legacy input; only corrupt-binary healing discards unusable JSON.
  if (!Array.isArray(blockdoc.blocks)) return heal ? {...data, blockdoc:{...blockdoc, blocks:undefined}} : data;
  const plan = await jsonPageSeed(id, contentEpoch, blockdoc.blocks);
  const seed = new Y.Doc(); seed.clientID = plan.clientID;
  try {
    seed.getMap('_jsonSeed').set('hash', plan.hash);
    seed.getArray('blocks').push(plan.blocks.map(block => seedBlockTree(block, blockSeedFactory)));
    return {...data, editor: 'blocks', blockdoc: encodeServerBlockDoc(seed)};
  } finally { seed.destroy(); }
}

/** JSON patches use exactly the same deterministic identity normalization as creation. */
export async function normalizePageJsonIds(id:string, contentEpoch:number|undefined, data:PageSnapshot):Promise<PageSnapshot> {
  const blockdoc=data.blockdoc as {update?:string;blocks?:SeedBlock[]} | undefined;
  if (!Array.isArray(blockdoc?.blocks) || blockdoc.update) return data;
  const plan=await jsonPageSeed(id,contentEpoch,blockdoc.blocks);
  return {...data,blockdoc:{...blockdoc,blocks:plan.blocks}};
}

/** Import/restore JSON is authoritative, including when a stale binary island
 * accompanies it. Normalize accepted wire shapes through the existing codec. */
export async function canonicalImportContent(id:string, epoch:number|undefined, data:PageSnapshot):Promise<PageSnapshot> {
  const blockdoc=data.blockdoc as {blocks?:SeedBlock[]} | undefined;
  if(!Array.isArray(blockdoc?.blocks))return data;
  if (!blockdoc.blocks.length) {
    const empty = new Y.Doc();
    try { return {...data, editor:'blocks', blockdoc:encodeServerBlockDoc(empty)}; }
    finally { empty.destroy(); }
  }
  // Import identities follow structure, not the hash of changing text. Supplied
  // IDs win; reserve all of them before generating missing/duplicate identities.
  const reserved=new Set<string>(),used=new Set<string>();
  const reserve=(list:SeedBlock[])=>{for(const b of list){if(b.id)reserved.add(b.id);if(b.children)reserve(b.children);}};reserve(blockdoc.blocks);
  const normalize=(list:SeedBlock[],path:string):SeedBlock[]=>list.map((b,i)=>{
    let key=b.id;
    if(!key||used.has(key)){key=`import-${id}-${path}${i}`;let n=0;while(reserved.has(key)||used.has(key))key=`import-${id}-${path}${i}-${++n}`;}
    used.add(key);return {...b,id:key,...(b.children?{children:normalize(b.children,`${path}${i}-`)}:{})};
  });
  const blocks=normalize(blockdoc.blocks,'');
  const seeded=await materializePageSeed(id,{...data,editor:'blocks',blockdoc:{v:1,blocks}},epoch);
  const hasExtras=(list:SeedBlock[]):boolean=>list.some(b=>Object.keys(b).some(k=>!['id','type','text','props','children','_a','_c'].includes(k))||!!b.children&&hasExtras(b.children));
  if(!hasExtras(blocks))return seeded;
  const doc=new Y.Doc();
  try {
    Y.applyUpdate(doc,Uint8Array.from(atob((seeded.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
    patchBlockJsonExtras(doc,blocks as import('./collabPersist').ServerBlockJSON[]);
    return {...seeded,blockdoc:encodeServerBlockDoc(doc)};
  } finally {doc.destroy();}
}
