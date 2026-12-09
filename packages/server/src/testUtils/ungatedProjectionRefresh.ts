// Frozen oracle from 21ccd2c5:packages/server/src/projectionRefresh.ts.
import * as Y from 'yjs';
import {projectBlockDocument,type PageSnapshot} from '@book.dev/sdk';

// PageStore also ships in the browser; keep this comparison Node-free.
const canonical=(value:unknown)=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const equal=(a:unknown,b:unknown)=>canonical(a)===canonical(b);

/** Recognize only the old physical-table projection of the SAME stored binary.
 * Do not repair arbitrary JSON/binary disagreement or invent an edit. Metadata
 * and binary bytes are retained; the caller commits this format refresh silently
 * before computing user changes. No Yjs writes or identity repair. */
export function refreshProjection(data:PageSnapshot):PageSnapshot {
  const blockdoc=data.blockdoc as {update?:string;blocks?:unknown;v?:number}|undefined;
  if(data.editor!=='blocks'||!blockdoc?.update||!Array.isArray(blockdoc.blocks))return data;
  const hasTable=(blocks:unknown[]):boolean=>blocks.some(b=>b&&typeof b==='object'&&('type' in b&&b.type==='table'||'children' in b&&Array.isArray(b.children)&&hasTable(b.children)));
  if(!hasTable(blockdoc.blocks))return data;
  const doc=new Y.Doc();
  try {
    Y.applyUpdate(doc,Buffer.from(blockdoc.update,'base64'));
    if(doc.store.pendingStructs||doc.store.pendingDs)return data;
    const types={isMap:(v:unknown):v is Y.Map<unknown>=>v instanceof Y.Map,isArray:(v:unknown):v is Y.Array<unknown>=>v instanceof Y.Array,isText:(v:unknown):v is Y.Text=>v instanceof Y.Text};
    const legacy=projectBlockDocument(doc,types,{physicalTableChildren:true,projectProps:(_type,props)=>props.toJSON()});
    if(!equal(blockdoc.blocks,legacy))return data;
    const blocks=projectBlockDocument(doc,types);
    if(equal(blockdoc.blocks,blocks))return data;
    return {...data,blockdoc:{...blockdoc,blocks}};
  } catch {return data;} finally {doc.destroy();}
}
