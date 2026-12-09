import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {BLOCK_TYPE_CATALOGUE, emptyPageSnapshot, type PageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';

type Block = Record<string, unknown>;
const snapshot = (blocks: Block[]): PageSnapshot => ({...emptyPageSnapshot(), editor:'blocks', blockdoc:{v:1,blocks}});

/** Public JSON input families, not arbitrary malformed JSON. The oracle is main's
 * actual store, loaded from git by revisionCostPlugin; no replacement imitation. */
function shapeCorpus(rounds: number): {label:string; data:PageSnapshot}[] {
  const cases: {label:string;data:PageSnapshot}[]=[];
  let random=0x51a9;
  const next=()=>{random^=random<<13;random^=random>>>17;random^=random<<5;return random>>>0;};
  for(let round=0;round<rounds;round++) {
    const token=`shape-${next()}`;
    const texts: {name:string;value?:unknown}[]=[
      {name:'missing'}, {name:'empty-string',value:''}, {name:'string',value:token},
      {name:'unicode-string',value:`😀 漢字\n${token}`}, {name:'empty-runs',value:[]},
      {name:'rich-runs',value:[{t:token,a:{b:true,i:true}},{t:' link',a:{a:'https://example.com',c:'#123456'}},{t:' tail'}]},
      {name:'nullable-text',value:null},
    ];
    for(const entry of BLOCK_TYPE_CATALOGUE) for(const text of texts) {
      const block:Block={id:'item',type:entry.type};
      if('value' in text)block.text=text.value;
      if(entry.nature==='container')block.children=[{id:'nested',type:'paragraph',text:token}];
      if(entry.type==='table') {
        block.props={'col:a':'a','col:b':'b',header:true};
        block.children=[{id:'row',type:'row',props:{ord:'a'},children:[{id:'cell-a',type:'cell',props:{col:'a'},text:text.value},{id:'cell-b',type:'cell',props:{col:'b'},text:token}]}];
      }
      if(entry.type==='canvas')block.props={shapes:{}};
      cases.push({label:`${round}/${entry.type}/${text.name}`,data:snapshot([block])});
    }
    for(const pressureMode of [undefined,'constant','variable'])for(const pointArity of [2,3]) {
      const points=Array.from({length:pointArity*3},(_,i)=>i%pointArity===2?next()%256:next()%1000);
      cases.push({label:`${round}/canvas/${pressureMode}/${pointArity}`,data:snapshot([{id:'item',type:'canvas',props:{shapes:{stroke:{kind:'stroke',pressureMode,pointArity,points},rect:{kind:'rect',x:1,y:2,w:3,h:4}}}}])});
    }
    for(const legacyType of ['paragraph','header','list','checklist','quote','code','delimiter','table','image','embed','subpage','database'])for(const field of [undefined,'','legacy <b>HTML</b>',token]) {
      cases.push({label:`${round}/editorjs/${legacyType}/${field}`,data:{...emptyPageSnapshot(),editorjs:{blocks:[{id:'legacy',type:legacyType,data:field===undefined?{}:{text:field,items:[field],code:field,level:2}},{type:'table',data:{withHeadings:true,content:[['A','B'],['one','two']]}}]}}});
    }
    cases.push(
      {label:`${round}/generated-ids`,data:snapshot([{type:'paragraph',text:token},{type:'togglelist',children:[{type:'paragraph',text:[{t:token}]}]}])},
      {label:`${round}/duplicate-ids`,data:snapshot([{id:'same',type:'paragraph',text:token},{id:'same',type:'togglelist',children:[{id:'same',type:'paragraph',text:token}]}])},
      {label:`${round}/empty-ids`,data:snapshot([{id:'',type:'paragraph',text:token},{type:'paragraph',text:token}])},
      {label:`${round}/empty-blockdoc`,data:snapshot([])},
      {label:`${round}/plugin-props`,data:snapshot([{id:'item',type:'example.plugin/custom',props:{text:token,enabled:true,options:['a','b'],nested:{value:next()}}}])},
      {label:`${round}/legacy-empty`,data:emptyPageSnapshot()},
    );
  }
  return cases;
}

test('JSON shape acceptance matches extracted main on create and update for every catalogue type',async()=>{
  const {PageStore:MainStore}=await import('virtual:revision-main-store');
  const dbs=[await PgliteDb.create('memory://'),await PgliteDb.create('memory://')];
  const stores=[new MainStore(dbs[0]),new PageStore(dbs[1])];
  const cases=shapeCorpus(process.env.OPENBOOK_VERIFY_LARGE?8:1);
  let mainAccepted=0,headAccepted=0;
  try {
    await Promise.all(stores.map(store=>store.migrate()));
    for(const item of cases)for(const mode of ['create','legacy-update','revision-update'] as const) {
      const outcomes=[];
      for(const store of stores) {
        try {
          const base=mode!=='create'?await store.upsertPage({data:snapshot([{id:'item',type:'paragraph',text:[{t:'prior'}]}])}):undefined;
          const saved=await store.upsertPage({id:base?.id,data:structuredClone(item.data),expectedRev:mode==='revision-update'?base?.rev:undefined});
          if (store === stores[1] && (saved.data.blockdoc as {update?:string}|undefined)?.update) {
            const doc=new Y.Doc();
            try {
              Y.applyUpdate(doc,Uint8Array.from(atob((saved.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
              const ids:unknown[]=[];const walk=(nodes:Y.Array<Y.Map<unknown>>)=>{for(const n of nodes.toArray()){ids.push(n.get('id'));const children=n.get('children');if(children instanceof Y.Array)walk(children);}};walk(doc.getArray('blocks'));
              expect(ids.every(id=>typeof id==='string'&&id.length>0),item.label).toBe(true);
              expect(new Set(ids).size,item.label).toBe(ids.length);
            }finally{doc.destroy();}
          }
          expect(await store.getPage(saved.id)).not.toBeNull(); // persisted reload, not only request resolution
          outcomes.push({accepted:true,error:''});
        } catch(error) {outcomes.push({accepted:false,error:String(error)});}
      }
      mainAccepted+=Number(outcomes[0].accepted);headAccepted+=Number(outcomes[1].accepted);
      if(outcomes[0].accepted)expect(outcomes[1],`${item.label} ${mode}`).toEqual({accepted:true,error:''});
    }
    expect(mainAccepted).toBe(cases.length*3);
    expect(headAccepted).toBe(mainAccepted);
    process.stdout.write(JSON.stringify({probe:'JSON shape acceptance vs extracted main',catalogueTypes:BLOCK_TYPE_CATALOGUE.length,shapes:cases.length,paths:3,mainAccepted,headAccepted,regressions:0})+'\n');
  } finally {await Promise.all(dbs.map(db=>db.close()));}
},240_000);

// Actual pre-revision replacement path: the late first binary capture erases
// the tool's EditorJS append. The upgraded path fences it (review scenarios).
test('main control: legacy tool append is overwritten by a stale first binary capture',async()=>{
  const {PageStore:MainStore}=await import('virtual:revision-main-store');
  const {appendTextToSnapshot}=await import('@book.dev/sdk');
  const {createSeededDoc,encodeSnapshot}=await import('../../ui/src/blockeditor/model');
  const db=await PgliteDb.create('memory://'),store=new MainStore(db);
  const doc=createSeededDoc([{id:'a',type:'paragraph',text:'base local typing'}],'legacy-control');
  try {
    await store.migrate();
    const data={...emptyPageSnapshot(),editorjs:{blocks:[{id:'a',type:'paragraph',data:{text:'base'}}]}};
    const page=await store.upsertPage({data});
    await store.upsertPage({...page,data:appendTextToSnapshot(data,'agent append')});
    await store.upsertPage({...page,data:{...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeSnapshot(doc)}});
    const durable=(await store.getPage(page.id))!;
    expect(JSON.stringify(durable.data)).toContain('base local typing');
    expect(JSON.stringify(durable.data)).not.toContain('agent append');
  } finally {doc.destroy();await db.close();}
});
