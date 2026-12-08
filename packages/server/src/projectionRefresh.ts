import * as Y from 'yjs';
import {projectBlockDocument,projectTableChildren,type ProjectedDocumentBlock,type PageSnapshot} from '@book.dev/sdk';

// PageStore also ships in the browser; keep this comparison Node-free.
const canonical=(value:unknown)=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const equal=(a:unknown,b:unknown)=>canonical(a)===canonical(b);

/** The table projector shallow-copies rows/cells and changes only child order
 * and cell props (effective spans). Compare those fields without serializing
 * paragraph text or nested subtrees. Undefined fields serialize as absent. */
function sameFields(a:object|undefined,b:object|undefined,omit?:string):boolean {
  if(a===b)return true;
  if(!a||!b)return false;
  const aa=a as Record<string,unknown>,bb=b as Record<string,unknown>;
  const keys=(value:Record<string,unknown>)=>Object.keys(value).filter(k=>k!==omit&&value[k]!==undefined);
  const ak=keys(aa),bk=keys(bb);
  return ak.length===bk.length&&ak.every(k=>aa[k]===bb[k]);
}

/** Cheap JSON-only candidate gate, NOT authority to rewrite. Uses the same table
 * layout function as projection, covering spans, gaps, loose/deleted-column
 * cells and legacy tables as well as row/column order. Any uncertainty falls
 * through to the unchanged binary equality check. No cache or persisted marker. */
function needsProjectionCheck(blocks:unknown[]):boolean {
  let table=false,candidate=false;
  const visit=(nodes:unknown[]):void=>{
    for(const value of nodes) {
      if(!value||typeof value!=='object')continue;
      const block=value as ProjectedDocumentBlock;
      if(block.type==='table') {
        table=true;
        if(Array.isArray(block.children)) {
          const rendered=projectTableChildren(block),raw=block.children;
          if(raw.length!==rendered.length)candidate=true;
          else for(let r=0;r<raw.length&&!candidate;r++) {
            const a=raw[r],b=rendered[r];
            if(!sameFields(a,b,'children')){candidate=true;break;}
            if(a.children===b.children)continue;
            if(!a.children||!b.children||a.children.length!==b.children.length){candidate=true;break;}
            for(let c=0;c<a.children.length;c++) {
              const ac=a.children[c],bc=b.children[c];
              if(!sameFields(ac,bc,'props')||!sameFields(ac.props,bc.props)){candidate=true;break;}
            }
          }
        }
      } else if(block.type==='canvas') {
        // The old full check also fills missing JSON-only arity when a table
        // shares the page with an unregistered-codec canvas snapshot.
        const shapes=block.props?.shapes;
        if(shapes&&typeof shapes==='object'&&Object.values(shapes).some(shape=>shape&&typeof shape==='object'&&(shape as Record<string,unknown>).pointArity==null))candidate=true;
      }
      if(table&&candidate)return;
      if(Array.isArray(block.children))visit(block.children);
      if(table&&candidate)return;
    }
  };
  try {visit(blocks);return table&&candidate;} catch {return true;}
}

/** Recognize only the old physical-table projection of the SAME stored binary.
 * Do not repair arbitrary JSON/binary disagreement or invent an edit. Metadata
 * and binary bytes are retained; the caller commits this format refresh silently
 * before computing user changes. No Yjs writes or identity repair. */
export function refreshProjection(data:PageSnapshot):PageSnapshot {
  const blockdoc=data.blockdoc as {update?:string;blocks?:unknown;v?:number}|undefined;
  if(data.editor!=='blocks'||!blockdoc?.update||!Array.isArray(blockdoc.blocks))return data;
  if(!needsProjectionCheck(blockdoc.blocks))return data;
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
