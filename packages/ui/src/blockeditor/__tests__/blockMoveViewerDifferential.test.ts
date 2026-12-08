import * as Y from 'yjs';
import {expect,test} from 'vitest';
import {liveBlockIdentities,readIsland,type PageSnapshot} from '@book.dev/sdk';
import {runMoveFuzz} from './moveFuzz';
import {encodeSnapshot,type BlockJSON,type BlockDocSnapshot,type BlockMap} from '../model';
import {toHtml} from '@/export/toHtml';
import type * as Model from '../model';
test('R4 SDK projection equals the actual folded viewer over 300 fuzz documents including conflicts',async()=>{
  const path='../model.ts?c1-viewer';const viewer=await import(path) as typeof Model & {c1ViewerFolded?:boolean};
  expect(viewer.c1ViewerFolded, 'viewer specialization plugin must run').toBe(true);
  let conflicts=0;
  await runMoveFuzz(doc=>{
    const view=liveBlockIdentities(doc,{isArray:(x):x is Y.Array<unknown>=>x instanceof Y.Array,isMap:(x):x is Y.Map<unknown>=>x instanceof Y.Map});
    if(view.changed)conflicts++;
    const project=(b:BlockMap):BlockJSON=>{
      const result:BlockJSON={id:view.id(b),type:b.get('type') as BlockJSON['type']};
      const text=b.get('text');if(text instanceof Y.Text)result.text=text.toDelta().map((r:{insert:string;attributes?:Record<string,unknown>})=>({t:r.insert,...(r.attributes&&Object.keys(r.attributes).length?{a:r.attributes}:{})}));
      const props=b.get('props');if(props instanceof Y.Map&&props.size)result.props=Object.fromEntries(props.entries());
      const children=b.get('children');if(children instanceof Y.Array)result.children=(view.blocks(children) as BlockMap[]).map(project);
      return result;
    };
    const expected=(view.blocks(doc.getArray('blocks')) as BlockMap[]).map(project);
    const snapshot={editor:'blocks',blockdoc:encodeSnapshot(doc),editorjs:{blocks:[]},values:[],names:[]} as PageSnapshot;
    const island=readIsland<{data:{blockdoc:BlockDocSnapshot}}>(toHtml(snapshot,'test',''))!;
    const fresh=viewer.decodeSnapshot(island.data.blockdoc);try{expect(viewer.docToJSON(fresh)).toEqual(expected);}finally{fresh.destroy();}
  },300);
  expect(conflicts).toBeGreaterThan(0);
},60000);
