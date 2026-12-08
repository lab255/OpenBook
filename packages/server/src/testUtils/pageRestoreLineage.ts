import {afterAll,beforeAll,expect,test} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot,snapshotText} from '@book.dev/sdk';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {LocalDataClient} from '../localClient';
import {createApp} from '../app';
import {IdentityService} from '../instanceConfig';
import {encodeServerBlockDoc} from '../collabPersist';
import {patchPageContent,samePageContent} from '../pageContent';
import {racePageOperations} from './pageRevisionScenarios';
export function registerRestoreLineageTests(make:()=>Promise<{db:Db;actors:Db[];destroy:()=>Promise<void>}>) {
  let db:Db,store:PageStore,actors:Db[],fixture:Awaited<ReturnType<typeof make>>;
  beforeAll(async()=>{fixture=await make();db=fixture.db;actors=fixture.actors;store=new PageStore(db);});
  afterAll(async()=>fixture.destroy());
  function doc(text:string,id='p') {
    const d=new Y.Doc(),b=new Y.Map<unknown>();b.set('id',id);b.set('type','paragraph');b.set('text',new Y.Text(text));d.getArray('blocks').push([b]);return d;
  }
  const snap=(d:Y.Doc)=>({...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeServerBlockDoc(d)});
  const update=(data:ReturnType<typeof snap>)=>Uint8Array.from(atob(data.blockdoc.update),c=>c.charCodeAt(0));
  for(const path of ['store','http','local','mirror','backup'] as const)for(const independent of [false,true])test(`restore edits lineage: ${path}, independent version=${independent}`,async()=>{
    const original=doc('original'),live=independent?doc('current','other'):new Y.Doc(),old=new Y.Doc();
    try {
      const first=await store.upsertPage({data:snap(original)});
      if(!independent){Y.applyUpdate(live,Y.encodeStateAsUpdate(original));(live.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(8,' later');}
      const current=await store.upsertPage({...first,data:snap(live)},undefined,independent?{captureMode:'force'}:undefined);
      Y.applyUpdate(old,update(current.data as ReturnType<typeof snap>));
      const version=(await store.listPageVersions(first.id))[0],target=(await store.getPageVersion(first.id,version.id))!;
      let restored;
      if(path==='store')restored=await store.upsertPage({...current,data:target.data},undefined,{captureMode:'force',restore:true});
      else if(path==='http'){
        const response=await createApp(store,undefined,undefined,{identity:new IdentityService(store)}).request(`/api/pages/${first.id}/versions/${version.id}/restore`,{method:'POST',headers:{'X-OpenBook-Client':'1'}});
        expect(response.status,await response.clone().text()).toBe(200);restored=await response.json();
      }else if(path==='local')restored=await new LocalDataClient(store).restoreVersion(first.id,version.id);
      else if(path==='mirror')restored=(await store.importBookPage({...current,data:target.data},current.updatedAt)).page;
      else {await store.importBundle({mode:'overwrite',pages:[{...current,data:target.data}],databases:[]});restored=await store.getPage(first.id);}
      expect(restored!.contentEpoch).toBe(current.contentEpoch);
      expect(samePageContent(restored!.data,target.data)).toBe(true);
      // Explicit version restore forces the exact preimage; imports retain their
      // ordinary boundary/coalescing policy.
      if(path==='store'||path==='http'||path==='local') {
        const versions=await store.listPageVersions(first.id);
        const preimages=await Promise.all(versions.map(v=>store.getPageVersion(first.id,v.id)));
        expect(preimages.some(v=>v && samePageContent(v.data,current.data))).toBe(true);
      }
      Y.applyUpdate(old,update(restored!.data as ReturnType<typeof snap>));
      await store.upsertPage({...current,data:snap(old)}); // pre-upgrade tab repair/flush
      const reload=(await new PageStore(db).getPage(first.id))!;
      expect(snapshotText(reload.data)).toBe('original');
      expect((reload.data.blockdoc as {blocks:unknown[]}).blocks).toHaveLength(1);
      expect(reload.contentEpoch).toBe(current.contentEpoch);
    }finally{original.destroy();live.destroy();old.destroy();}
  });

  for(const first of [0,1])test(`restore and pending typing contend, first=${first}`,async()=>{
    const base=doc('before','a'),peer=new Y.Doc();
    for(const [id,text] of [['d','keep'],['x','delete me']]){const b=new Y.Map<unknown>();b.set('id',id);b.set('type','paragraph');b.set('text',new Y.Text(text));base.getArray('blocks').push([b]);}
    try {
      const page=await store.upsertPage({data:snap(base)});Y.applyUpdate(peer,Y.encodeStateAsUpdate(base));
      for(const n of [1,2])(peer.getArray<Y.Map<unknown>>('blocks').get(n).get('text') as Y.Text).insert(0,'TYPING ');
      const target=snap(base);target.blockdoc.blocks=target.blockdoc.blocks.filter(b=>b.id!=='x').map(b=>b.id==='a'?{...b,text:[{t:'restored'}]}:b);
      const results=await racePageOperations(actors,first,async(active,actor)=>actor===0?
        active.upsertPage({...page,data:target},undefined,{restore:true}):active.upsertPage({...page,data:snap(peer),expectedRev:page.rev}));
      expect(results.every(r=>r.status==='fulfilled')).toBe(true);
      const durable=(await new PageStore(db).getPage(page.id))!;
      const blocks=(durable.data.blockdoc as {blocks:Array<{id:string;text?:{t:string}[]}>}).blocks;
      expect(blocks.map(b=>b.id)).toEqual(['a','d']);expect(blocks[0].text).toEqual([{t:'restored'}]);
      expect(blocks[1].text).toEqual([{t:first===0?'TYPING keep':'keep'}]);
      expect(durable.contentEpoch).toBe(page.contentEpoch);
    }finally{base.destroy();peer.destroy();}
  });

  test('restore canonicalises extra metadata, keeps identical revisions, and falls back without binary',async()=>{
    const base=doc('base'),target=doc('restored');
    try {
      const page=await store.upsertPage({data:snap(base)});
      const same=await store.upsertPage(page,undefined,{restore:true});
      expect(same.rev).toBe(page.rev);expect(same.contentEpoch).toBe(page.contentEpoch);
      const malformed={...snap(target),blockdoc:{...encodeServerBlockDoc(target),futureMetadata:'cannot project'}};
      expect(patchPageContent(page,malformed)).toBeNull();
      const normalized=await store.upsertPage({...page,data:malformed},undefined,{restore:true});
      expect(normalized.contentEpoch).toBe(page.contentEpoch);
      expect(snapshotText(normalized.data)).toBe('restored');
      const legacy=await store.upsertPage({...normalized,data:emptyPageSnapshot()});
      const restored=await store.upsertPage({...legacy,data:snap(target)},undefined,{restore:true});
      expect(restored.contentEpoch).toBeGreaterThan(legacy.contentEpoch!);
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('restored');
    }finally{base.destroy();target.destroy();}
  });

  test('restore table/canvas round-trip corpus preserves exact projection on current lineage',async()=>{
    const {create,operations,tableMergeCells,encodeSnapshot,seed,projectCanvas,registerPropsProjection}=await import('@book.dev/ui/verification');
    const count=process.env.OPENBOOK_VERIFY_LARGE?100:24;
    for(let i=0;i<count;i++) {
      const table=create(0);
      for(let n=0;n<i%5;n++)operations.row(table);
      if(i%2)operations.rowMove(table);
      if(i%3)operations.column(table);
      if(i%4===0)tableMergeCells(table,'table',{top:0,left:0,bottom:0,right:1});
      const unregister=registerPropsProjection('canvas',projectCanvas);
      const canvas=new Y.Doc();Y.applyUpdate(canvas,seed(i%2?'constant':'variable'));
      try {
        for(const version of [table,canvas]) {
          const target={...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeSnapshot(version)};
          const base=doc('current'),page=await store.upsertPage({data:snap(base)});base.destroy();
          const restored=await store.upsertPage({...page,data:target},undefined,{restore:true});
          expect(restored.contentEpoch).toBe(page.contentEpoch);
          expect(samePageContent((await new PageStore(db).getPage(page.id))!.data,target)).toBe(true);
        }
      }finally{table.destroy();canvas.destroy();unregister();}
    }
  });
}
