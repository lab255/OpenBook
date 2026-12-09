import {registerRound8Tests} from './pageRevisionRound8';
import {beforeAll,afterAll,test,expect} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot,snapshotText,guestPrincipal} from '@book.dev/sdk';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
import {encodeServerBlockDoc} from '../collabPersist';
export function registerRound7Tests(make:()=>Promise<{db:Db;destroy:()=>Promise<void>}>) {
  registerRound8Tests(make);
  let db:Db,store:PageStore,fixture:Awaited<ReturnType<typeof make>>;
  beforeAll(async()=>{fixture=await make();db=fixture.db;store=new PageStore(db);await store.migrate();});
  afterAll(async()=>fixture.destroy());
  const doc=(text:string,id=821)=>{const d=new Y.Doc();d.clientID=id;const b=new Y.Map<unknown>();b.set('id','p');b.set('type','paragraph');b.set('text',new Y.Text(text));d.getArray('blocks').push([b]);return d;};
  const snap=(d:Y.Doc)=>({...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeServerBlockDoc(d)});
  const text=(d:Y.Doc)=>d.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
  const versions=async(id:string)=>Promise.all((await store.listPageVersions(id)).map(v=>store.getPageVersion(id,v.id)));
  test('F1 values-only save:0:1 then save:0:0 coalesces one ordinary version, as main',async()=>{
    const {PageStore:MainStore}=await import('virtual:revision-main-store');
    for(const [variant,Store] of [['main',MainStore],['head',PageStore]] as const){
      const active=new Store(db),base=await active.upsertPage({data:{...emptyPageSnapshot(),values:[['value',0]]}});
      for(const n of [1,0])await active.upsertPage({...base,data:{...base.data,values:[['value',n]]}});
      const rows=await db.query<{data:{values:unknown};protected_until:unknown}>('SELECT data,protected_until FROM page_versions WHERE page_id=$1 ORDER BY created_at',[base.id]);
      process.stdout.write(JSON.stringify({probe:'F1 exact graph trace',variant,sequence:['save:0:1','save:0:0'],rows})+'\n');
      expect(rows).toHaveLength(1);expect(rows[0].protected_until).toBeNull();expect(rows[0].data.values).toEqual([['value',0]]);
    }
  });
  test('F2 restore preimage survives stale automatic captures and additive mirror import',async()=>{
    const stale=doc('old');try{
      let p=await store.upsertPage({data:snap(stale)});
      p=await store.upsertPage({...p,data:{...p.data,blockdoc:{v:1,blocks:[{id:'new',type:'paragraph',text:[{t:'new'}]}]}},expectedRev:p.rev});
      for(let n=0;n<5;n++){text(stale).insert(0,'lost ');await store.upsertPage({...p,data:snap(stale)});}
      const current=new Y.Doc();Y.applyUpdate(current,Buffer.from(((await store.getPage(p.id))!.data.blockdoc as {update:string}).update,'base64'));
      (current.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'VALUABLE ');
      p=await store.upsertPage({...p,data:snap(current),expectedRev:p.rev});current.destroy();
      await store.upsertPage({...p,data:{...p.data,blockdoc:{v:1,blocks:[{id:'new',type:'paragraph',text:[{t:'restored'}]}]}}},undefined,{restore:true});
      text(stale).insert(0,'lost again ');await store.upsertPage({...p,data:snap(stale)});
      expect((await versions(p.id)).some(v=>snapshotText(v!.data).includes('VALUABLE'))).toBe(true);
      const latest=(await store.getPage(p.id))!;const data=JSON.parse(JSON.stringify(latest.data));data.blockdoc.blocks.push({id:'append',type:'paragraph',text:[{t:'append'}]});
      await store.importBookPage({...latest,data},'9999');
      expect((await versions(p.id)).some(v=>snapshotText(v!.data).includes('VALUABLE'))).toBe(true);
    }finally{stale.destroy();}
  });
  test('F2 a deliberate replacement preimage survives later automatic stale captures',async()=>{
    const stale=doc('old');try{
      let p=await store.upsertPage({data:snap(stale)});
      text(stale).insert(0,'edit ');p=await store.upsertPage({...p,data:snap(stale),expectedRev:p.rev});
      const replacement=doc('DELIBERATE',929);p=await store.upsertPage({...p,data:snap(replacement),expectedRev:p.rev,replace:true});replacement.destroy();
      const next=doc('SECOND',930);p=await store.upsertPage({...p,data:snap(next),expectedRev:p.rev,replace:true});next.destroy();
      const before=(await versions(p.id)).map(v=>JSON.stringify(v!.data));
      for(let n=0;n<5;n++){text(stale).insert(0,'stale ');await store.upsertPage({...p,data:snap(stale)});}
      const after=(await versions(p.id)).map(v=>JSON.stringify(v!.data));expect(before.every(v=>after.includes(v))).toBe(true);
    }finally{stale.destroy();}
  });
  test('F4 a previewed rolling version id never changes its content',async()=>{
    const first=doc('state 0');let p=await store.upsertPage({data:snap(first)});first.destroy();
    for(let n=1;n<=2;n++){const d=doc(`state ${n}`,1000+n);p=await store.upsertPage({...p,data:snap(d),replace:true,expectedRev:p.rev});d.destroy();}
    const preview=(await versions(p.id)).find(v=>snapshotText(v!.data)==='state 1')!;
    const d=doc('state 3',1003);await store.upsertPage({...p,data:snap(d),replace:true,expectedRev:p.rev});d.destroy();
    const now=await store.getPageVersion(p.id,preview.id);
    expect(now===null || JSON.stringify(now.data)===JSON.stringify(preview.data)).toBe(true);
    const {createApp}=await import('../app');const app=createApp(store);
    const response=await app.request(`/api/pages/${p.id}/versions/${preview.id}/restore`,{method:'POST',headers:{'X-OpenBook-Client':'1'}});
    expect(response.status).toBe(404);expect(await response.text()).toContain('version no longer exists');
  });
  test('F2 every restore has an immutable preimage; an append import cannot roll it',async()=>{
    const d=doc('base');let p=await store.upsertPage({data:snap(d)});d.destroy();
    const target=(value:string)=>({...p.data,blockdoc:{v:1,blocks:[{id:'p',type:'paragraph',text:[{t:value}]}]}});
    p=await store.upsertPage({...p,data:target('restored')},undefined,{restore:true});
    p=await store.upsertPage({...p,data:target('TYPED'),expectedRev:p.rev});
    p=await store.upsertPage({...p,data:target('restored again')},undefined,{restore:true});
    const held=(await versions(p.id)).find(v=>snapshotText(v!.data)==='TYPED')!;expect(held).toBeDefined();
    const data=JSON.parse(JSON.stringify(p.data));data.blockdoc.blocks.push({id:'append',type:'paragraph',text:[{t:'append'}]});
    await store.importBookPage({...p,data},'9999');
    expect((await store.getPageVersion(p.id,held.id))!.data).toEqual(held.data);
    await store.restorePageVersion(p.id,held.id);expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe('TYPED');
  });
  test('F7 corrupt repair with typing retains epoch and captures healing despite an ordinary version',async()=>{
    const {materializePageSeed}=await import('../pageSeed');const d=doc('base');let p=await store.upsertPage({data:snap(d)});
    text(d).insert(0,'before ');p=await store.upsertPage({...p,data:snap(d),expectedRev:p.rev});d.destroy();
    const data=JSON.parse(JSON.stringify(p.data));data.blockdoc.update=btoa('corrupt');
    await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[p.id,JSON.stringify(data)]);p=(await store.getPage(p.id))!;
    const seeded=await materializePageSeed(p.id,{...data,blockdoc:{...data.blockdoc,update:undefined}},p.contentEpoch),local=new Y.Doc();
    try{Y.applyUpdate(local,Buffer.from((seeded.blockdoc as {update:string}).update,'base64'));text(local).insert(0,'TYPING ');
      const saved=await store.upsertPage({...p,data:snap(local),replace:true,expectedRev:p.rev});expect(saved.contentEpoch).toBe(p.contentEpoch);
      expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe('TYPING before base');
      const captures=await db.query<{data:typeof data;capture_class:number}>('SELECT data,capture_class FROM page_versions WHERE page_id=$1',[p.id]);
      expect(captures.some(v=>v.capture_class===1 && v.data.blockdoc.update===btoa('corrupt'))).toBe(true);
    }finally{local.destroy();}
  });
  test('F7 first slot remains first when its timestamp is ahead of transaction now',async()=>{
    const d=doc('initial');let p=await store.upsertPage({data:snap(d)});d.destroy();
    const replace=async(n:number)=>{const next=doc(`state${n}`,9000+n);try{p=await store.upsertPage({...p,data:snap(next),replace:true,expectedRev:p.rev});}finally{next.destroy();}};
    await replace(1);const first=(await versions(p.id))[0]!;
    await db.query('UPDATE page_versions SET created_at=now()+interval \'1 second\' WHERE id=$1',[first.id]);
    await replace(2);await replace(3);
    const kept=await store.getPageVersion(p.id,first.id);expect(kept).not.toBeNull();expect(kept!.data).toEqual(first.data);
  });
  test.each(['text','props','children'] as const)('F2 containment detects removed per-id content: %s',async kind=>{
    const {destroysPageContent}=await import('../pageContent');
    const before={...emptyPageSnapshot(),blockdoc:{blocks:[{id:'p',type:'paragraph',text:[{t:'kept'}],props:{color:'red'},children:[{id:'a',type:'paragraph'},{id:'b',type:'paragraph'}]}]}};
    const after=JSON.parse(JSON.stringify(before));
    if(kind==='text')after.blockdoc.blocks[0].text=[];
    if(kind==='props')after.blockdoc.blocks[0].props={};
    if(kind==='children')after.blockdoc.blocks[0].children.reverse();
    expect(destroysPageContent(before,after)).toBe(true);
  });
  test('F3 expired automatic history is pruned before ordinary rollback history',async()=>{
    const d=doc('rollback'),p=await store.upsertPage({data:snap(d)});d.destroy();
    const rollback=(await db.query<{id:string}>('INSERT INTO page_versions(id,page_id,data,created_at) VALUES(gen_random_uuid(),$1,$2::jsonb,now()-interval \'1 hour\') RETURNING id',[p.id,JSON.stringify(p.data)]))[0].id;
    await db.query('INSERT INTO page_versions(id,page_id,data,created_at,protected_until,capture_class) SELECT gen_random_uuid(),$1,$2::jsonb,now()-interval \'1 minute\',now()-interval \'1 second\',1 FROM generate_series(1,60)',[p.id,JSON.stringify(p.data)]);
    await store.prunePageVersions();expect(await store.getPageVersion(p.id,rollback)).not.toBeNull();
  });
  const floodBound=process.env.OPENBOOK_VERIFY_LARGE ? 2600 : 1300;
  test.each(['retype-old','retype-marker','retype-apply','stale-old','stale-marker'] as const)('F3 rollback retention matches main through the clocked-save bound: %s',async mode=>{
    const {PageStore:MainStore}=await import('virtual:revision-main-store');
    const survived:number[]=[];
    for(const [variant,Store] of [['main',MainStore],['head',PageStore]] as const){
      const active=new Store(db),local=doc('base');let p=await active.upsertPage({data:snap(local)});
      const rollback=(await db.query<{id:string}>('INSERT INTO page_versions(id,page_id,data,created_at) VALUES(gen_random_uuid(),$1,$2::jsonb,now()-interval \'1 hour\') RETURNING id',[p.id,JSON.stringify(p.data)]))[0].id;
      if(mode.startsWith('stale'))p=await active.upsertPage({...p,data:{...p.data,blockdoc:{v:1,blocks:[{id:'other',type:'paragraph',text:[{t:'other'}]}]}}});
      let retainedThrough=floodBound;
      try{for(let n=1;n<=floodBound;n++){
        await db.query('UPDATE page_versions SET created_at=created_at-interval \'1 second\',protected_until=protected_until-interval \'1 second\' WHERE page_id=$1',[p.id]);
        const vector=Y.encodeStateVector(local);
        if(mode.startsWith('stale'))text(local).insert(0,'x');
        else{const blocks=local.getArray<Y.Map<unknown>>('blocks');blocks.delete(0,blocks.length);const b=new Y.Map<unknown>();b.set('id',`p${n}`);b.set('type','paragraph');b.set('text',new Y.Text(`text${n}`));blocks.push([b]);}
        if(mode.endsWith('apply'))await active.applyPageUpdate(p.id,Y.encodeStateAsUpdate(local,vector),guestPrincipal());
        else await active.upsertPage({...p,data:snap(local),revisionAware:mode.endsWith('marker')});
        if(n%10===0){await active.prunePageVersions();if(!await active.getPageVersion(p.id,rollback)){retainedThrough=n-1;break;}}
      }
      const count=(await active.listPageVersions(p.id,1000)).length;
      process.stdout.write(JSON.stringify({probe:'F3 retention',variant,mode,retainedThrough,count})+'\n');survived.push(retainedThrough);
      }finally{local.destroy();}
    }
    if(floodBound===1300)expect(survived[0]).toBe(1300);expect(survived[1]).toBeGreaterThanOrEqual(survived[0]);
  },180_000);
  test.each(['runs','string','missing'] as const)('F5 apply delta heals corrupt binary from %s JSON',async shape=>{
    const {materializePageSeed}=await import('../pageSeed');const d=doc('base');let p=await store.upsertPage({data:snap(d)});d.destroy();
    const data=JSON.parse(JSON.stringify(p.data));data.blockdoc.update=btoa('corrupt');if(shape==='string')data.blockdoc.blocks[0].text='base';if(shape==='missing')delete data.blockdoc.blocks[0].text;
    await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[p.id,JSON.stringify(data)]);p=(await store.getPage(p.id))!;
    const seed=await materializePageSeed(p.id,{...data,blockdoc:{...data.blockdoc,update:undefined}},p.contentEpoch),local=new Y.Doc();
    try{Y.applyUpdate(local,Buffer.from((seed.blockdoc as {update:string}).update,'base64'));const sv=Y.encodeStateVector(local);text(local).insert(0,'TYPING ');
      await store.applyPageUpdate(p.id,Y.encodeStateAsUpdate(local,sv),guestPrincipal());
      expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toContain('TYPING');
    }finally{local.destroy();}
  });
}
