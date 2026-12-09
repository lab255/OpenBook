import {registerRound9Tests} from './pageRevisionRound9';
import {beforeAll,afterAll,test,expect,vi} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot,snapshotText,guestPrincipal} from '@book.dev/sdk';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
import {encodeServerBlockDoc} from '../collabPersist';
import * as content from '../pageContent';
export function registerRound8Tests(make:()=>Promise<{db:Db;destroy:()=>Promise<void>}>) {
  registerRound9Tests(make);
  let db:Db,store:PageStore,fixture:Awaited<ReturnType<typeof make>>;
  beforeAll(async()=>{fixture=await make();db=fixture.db;store=new PageStore(db);await store.migrate();});
  afterAll(async()=>fixture.destroy());
  const doc=(value:string,id=31)=>{const d=new Y.Doc();d.clientID=id;const b=new Y.Map<unknown>();b.set('id','p');b.set('type','paragraph');b.set('text',new Y.Text(value));d.getArray('blocks').push([b]);return d;};
  const snap=(d:Y.Doc)=>({...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeServerBlockDoc(d)});
  const text=(d:Y.Doc)=>d.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
  test.each((['legacy-editorjs','erased-binary'] as const).flatMap(kind=>[false,true].map(newerRestore=>({kind,newerRestore}))))('R8-1 newest expired automatic preimage survives mature-page prune: $kind newerRestore=$newerRestore',async ({kind,newerRestore})=>{
    const {PageStore:MainStore}=await import('virtual:revision-main-store');
    for(const [variant,Store] of [['main',MainStore],['head',PageStore]] as const){
      const active=new Store(db),live=doc('base');let p=await active.upsertPage({data:snap(live)});
      try {
        await db.query('INSERT INTO page_versions(id,page_id,data,created_at) SELECT gen_random_uuid(),$1,$2::jsonb,now()-(n*interval \'12 hours\') FROM generate_series(1,55) n',[p.id,JSON.stringify(p.data)]);
        text(live).insert(0,'VALUABLE ');p=await active.upsertPage({...p,data:snap(live),expectedRev:p.rev});
        await db.query('UPDATE page_versions SET created_at=created_at-interval \'120 seconds\' WHERE page_id=$1',[p.id]);
        if(kind==='legacy-editorjs')await active.upsertPage({id:p.id,data:{...emptyPageSnapshot(),editorjs:{blocks:[{id:'e',type:'paragraph',data:{text:'legacy'}}]}}});
        else {const erased=new Y.Doc();try{Y.applyUpdate(erased,Y.encodeStateAsUpdate(live));erased.getArray('blocks').delete(0,1);await active.upsertPage({...p,data:snap(erased),expectedRev:undefined});}finally{erased.destroy();}}
        if(newerRestore){
          const after=(await active.getPage(p.id))!;
          // A later immutable restore capture is not a second automatic slot.
          await db.query('INSERT INTO page_versions(id,page_id,data,created_at,capture_class) VALUES(gen_random_uuid(),$1,$2::jsonb,now()+interval \'1 microsecond\',3)',[p.id,JSON.stringify(after.data)]);
        }
        await db.query('UPDATE page_versions SET created_at=created_at-interval \'90 seconds\',protected_until=protected_until-interval \'90 seconds\' WHERE page_id=$1',[p.id]);
        const current=(await active.getPage(p.id))!;
        await active.upsertPage({...current,data:{...current.data,values:[['later',1]]},expectedRev:current.rev});
        await active.prunePageVersions();
        const history=await Promise.all((await active.listPageVersions(p.id,1000)).map(v=>active.getPageVersion(p.id,v.id)));
        const kept=history.find(v=>v&&snapshotText(v.data)==='VALUABLE base');
        expect(kept,`${variant} keeps the newest preimage of its window`).toBeDefined();
        await active.upsertPage({...current,data:kept!.data},undefined,{captureMode:'force'});
        expect(snapshotText((await new Store(db).getPage(p.id))!.data)).toBe('VALUABLE base');
      }finally{live.destroy();}
    }
  });
  test.each((['present','empty','missing'] as const).flatMap(shape=>[false,true].map(route=>({shape,route}))))('R8-2 corrupt binary heals $shape route=$route',async ({shape,route})=>{
    const {createApp}=await import('../app');

    const live=doc('base');let p=await store.upsertPage({data:snap(live)});live.destroy();
    const data=JSON.parse(JSON.stringify(p.data));data.blockdoc.update=btoa('corrupt!');
    if(shape==='empty')data.blockdoc.blocks=[];if(shape==='missing')delete data.blockdoc.blocks;
    await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[p.id,JSON.stringify(data)]);p=(await store.getPage(p.id))!;
    const incoming=doc('TYPING',90),update=Y.encodeStateAsUpdate(incoming);incoming.destroy();
    if(route){const response=await createApp(store).request(`/api/pages/${p.id}/updates/apply`,{method:'POST',headers:{'Content-Type':'application/json','X-OpenBook-Client':'1'},body:JSON.stringify({update:Buffer.from(update).toString('base64'),clientId:90})});expect(response.status).toBe(204);}
    else expect(await store.applyPageUpdate(p.id,update,guestPrincipal())).not.toBe('stale');
    const durable=(await new PageStore(db).getPage(p.id))!,reload=new Y.Doc();
    try{Y.applyUpdate(reload,Buffer.from((durable.data.blockdoc as {update:string}).update,'base64'));expect(snapshotText(snap(reload))).toContain('TYPING');if(shape==='present')expect(snapshotText(snap(reload))).toContain('base');}finally{reload.destroy();}
  });
  test.each([false,true])('R8-3/R8-4 restore containment and immutable preimage (measure=%s)',async measure=>{
    const first=doc('q0',1);let p=await store.upsertPage({data:snap(first)});first.destroy();
    for(const n of [2,3]){const d=doc(`R${n}`,n);try{p=await store.upsertPage({...p,data:snap(d),expectedRev:p.rev,replace:true});}finally{d.destroy();}}
    const live=new Y.Doc();Y.applyUpdate(live,Buffer.from((p.data.blockdoc as {update:string}).update,'base64'));text(live).insert(0,'TYPED ');p=await store.upsertPage({...p,data:snap(live),expectedRev:p.rev});live.destroy();
    const typed=snapshotText(p.data),versions=await store.listPageVersions(p.id);
    const spy=vi.spyOn(content,'destroysPageContent');
    try{await store.restorePageVersion(p.id,versions.at(-1)!.id);if(measure)expect(spy).not.toHaveBeenCalled();}finally{spy.mockRestore();}
    const history=await Promise.all((await store.listPageVersions(p.id)).map(v=>store.getPageVersion(p.id,v.id)));
    const held=history.find(v=>v&&snapshotText(v.data)===typed);expect(held).toBeDefined();
    await store.restorePageVersion(p.id,held!.id);expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe(typed);
  });
  test.each(['mirror','old'] as const)('KNOWN VIOLATION C5-BOUNDARY-PRIORITY automatic %s cannot replace two deliberate slots, as main',async writer=>{
    const {PageStore:MainStore}=await import('virtual:revision-main-store');
    for(const Store of [MainStore,PageStore]){
      const active=new Store(db),first=doc('q0',1);let p=await active.upsertPage({data:snap(first)});first.destroy();
      for(const n of [2,3]){const d=doc(`R${n}`,n);try{p=await active.upsertPage({...p,data:snap(d),expectedRev:p.rev,replace:true});}finally{d.destroy();}}
      const live=new Y.Doc();Y.applyUpdate(live,Buffer.from((p.data.blockdoc as {update:string}).update,'base64'));text(live).insert(0,'TYPED ');p=await active.upsertPage({...p,data:snap(live),expectedRev:p.rev});live.destroy();
      const d=doc('AUTO',80);try{if(writer==='old')await active.upsertPage({...p,data:snap(d),expectedRev:undefined});else await active.importBookPage({...p,data:{...p.data,blockdoc:{v:1,blocks:encodeServerBlockDoc(d).blocks}}},'9999');}finally{d.destroy();}
      const history=await Promise.all((await active.listPageVersions(p.id)).map(v=>active.getPageVersion(p.id,v.id)));
      expect(history.some(v=>v&&snapshotText(v.data).includes('TYPED'))).toBe(false);
      expect(snapshotText((await new Store(db).getPage(p.id))!.data)).toBe('AUTO');
    }
  });
}
