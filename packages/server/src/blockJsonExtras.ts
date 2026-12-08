import * as Y from 'yjs';
import type {ServerBlockJSON} from './collabPersist';

const known = new Set(['id','type','text','props','children','_a','_c']);
/** Preserve forward-compatible JSON fields separately from the editor codec.
 * The root travels in binary snapshots even on clients that cannot render them. */
export function patchBlockJsonExtras(doc:Y.Doc, blocks:ServerBlockJSON[]):void {
  const entries=new Map<string,Record<string,unknown>>();
  const walk=(list:ServerBlockJSON[])=>{for(const block of list){
    const fields=Object.entries(block).filter(([key])=>!known.has(key));
    if(fields.length)entries.set(block.id,Object.fromEntries(fields));
    if(block.children)walk(block.children);
  }};walk(blocks);
  if(!entries.size&&!doc.share.has('_blockJsonExtras'))return;
  const map=doc.getMap('_blockJsonExtras');
  for(const key of map.keys())if(!entries.has(key))map.delete(key);
  for(const [key,value] of entries)if(JSON.stringify(map.get(key))!==JSON.stringify(value))map.set(key,value);
}
export function projectBlockJsonExtras(doc:Y.Doc, blocks:ServerBlockJSON[]):ServerBlockJSON[]{
  if(!doc.share.has('_blockJsonExtras'))return blocks;
  const map=doc.getMap<Record<string,unknown>>('_blockJsonExtras');
  const walk=(list:ServerBlockJSON[]):ServerBlockJSON[]=>list.map(block=>({...map.get(block.id),...block,...(block.children?{children:walk(block.children)}:{})}));
  return walk(blocks);
}
