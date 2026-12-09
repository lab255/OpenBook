import {afterAll,beforeAll,expect,test} from 'vitest';
import * as Y from 'yjs';
import {guestPrincipal,emptyPageSnapshot,snapshotText} from '@book.dev/sdk';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {ServerAuthoritativePersister,encodeServerBlockDoc} from '../collabPersist';
export function registerRound3RevisionTests(make:()=>Promise<{db:Db;destroy:()=>Promise<void>}>) {
  let db:Db,store:PageStore,fixture:Awaited<ReturnType<typeof make>>;
  beforeAll(async()=>{fixture=await make();db=fixture.db;store=new PageStore(db);});
  afterAll(async()=>fixture.destroy());
  const snap=(doc:Y.Doc)=>({...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeServerBlockDoc(doc)});
  function seeded(text:string,id:number) {
    const doc=new Y.Doc();doc.clientID=id;
    const block=new Y.Map<unknown>();block.set('id','p');block.set('type','paragraph');block.set('text',new Y.Text(text));doc.getArray('blocks').push([block]);
    doc.clientID=id+100000;return doc;
  }

  test.each([1,713117,0x87654321])('R3.2 colliding seed client %s with different content is foreign, never unioned',async id=>{
    const old=seeded('original content',id),fresh=seeded('tool rewrote this page',id);
    try {
      const page=await store.upsertPage({data:snap(fresh)});
      (old.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(16,' A-TYPING');
      await expect(store.upsertPage({...page,data:snap(old),expectedRev:page.rev})).rejects.toMatchObject({reason:'foreign-history'});
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('tool rewrote this page');
      const replaced=await store.upsertPage({...page,data:snap(old)});
      expect(replaced.contentEpoch).toBeGreaterThan(page.contentEpoch!);
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('original content A-TYPING');
    }finally{old.destroy();fresh.destroy();}
  });

  test('R3.5 repeated mirror saves coalesce the boundary preimage',async()=>{
    const first=seeded('preimage',1),page=await store.upsertPage({data:snap(first)});first.destroy();
    for(let i=0;i<60;i++) {
      const doc=seeded(`disk ${i}`,i+30);
      try{await store.importBookPage({...page,data:snap(doc)},'9999');}finally{doc.destroy();}
    }
    const versions=await store.listPageVersions(page.id);
    expect(versions).toHaveLength(2);
    const preimages=await Promise.all(versions.map(v=>store.getPageVersion(page.id,v.id)));
    expect(preimages.map(v=>snapshotText(v!.data)).sort()).toEqual(['disk 58','preimage']);
    expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('disk 59');
  });

  test('R3.6a identical ten-page backup import changes no revisions or epochs',async()=>{
    const pages=[];
    for(let i=0;i<10;i++)pages.push(await store.upsertPage({name:`unchanged-${i%2}`,data:emptyPageSnapshot()}));
    // Export order deliberately differs from creation/name order.
    await store.importBundle({mode:'overwrite',pages:[...pages].reverse(),databases:[]});
    const loaded=await Promise.all(pages.map(p=>new PageStore(db).getPage(p.id)));
    expect(loaded.map(p=>p!.rev)).toEqual(pages.map(p=>p.rev));
    expect(loaded.map(p=>p!.contentEpoch)).toEqual(pages.map(p=>p.contentEpoch));
  });


  test('R3.3 retired-lineage reintroduction captures the clean replacement preimage',async()=>{
    const old=seeded('retired',91),restored=seeded('restored',92);
    try {
      const page=await store.upsertPage({data:snap(old)});
      const replacement=await store.upsertPage({...page,data:snap(restored)},undefined,{captureMode:'force'});
      const update=(replacement.data.blockdoc as {update:string}).update;
      Y.applyUpdate(old,Uint8Array.from(atob(update),c=>c.charCodeAt(0)));
      const doubled=await store.upsertPage({...replacement,data:snap(old)});
      expect((doubled.data.blockdoc as {blocks:unknown[]}).blocks).toHaveLength(2);
      const versions=await db.query<{data:typeof page.data;protected_until:unknown}>('SELECT data,protected_until FROM page_versions WHERE page_id=$1',[page.id]);
      const clean=versions.find(v=>snapshotText(v.data)==='restored');
      expect(clean).toBeDefined();expect(clean!.protected_until).not.toBeNull();
      await store.upsertPage({...doubled,data:clean!.data},undefined,{captureMode:'force'});
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('restored');
    }finally{old.destroy();restored.destroy();}
  });

  test('R6 main parity retired-lineage reintroduction lacks the clean replacement preimage',async()=>{
    const {PageStore:MainStore}=await import('virtual:revision-main-store');const store=new MainStore(db);
    const old=seeded('retired',91),restored=seeded('restored',92);
    try {
      const page=await store.upsertPage({data:snap(old)});
      const replacement=await store.upsertPage({...page,data:snap(restored)},undefined,{captureMode:'force'});
      const update=(replacement.data.blockdoc as {update:string}).update;
      Y.applyUpdate(old,Uint8Array.from(atob(update),c=>c.charCodeAt(0)));
      const doubled=await store.upsertPage({...replacement,data:snap(old)});
      expect((doubled.data.blockdoc as {blocks:unknown[]}).blocks).toHaveLength(2);
      const versions=await db.query<{data:typeof page.data;protected_until:unknown}>('SELECT data,protected_until FROM page_versions WHERE page_id=$1',[page.id]);
      const clean=versions.find(v=>snapshotText(v.data)==='restored');
      expect(clean).toBeUndefined();
      expect(versions).toHaveLength(1);
      console.log(JSON.stringify({probe:'R6 R3.3 preimage',variant:'main',recoverable:!!clean,versions:versions.length}));
    }finally{old.destroy();restored.destroy();}
  });

  test('R3.2 fully deleted GC history still recognizes its legitimate stale capture',async()=>{
    const original=seeded('one block',1),deleted=new Y.Doc();
    try {
      const page=await store.upsertPage({data:snap(original)});
      Y.applyUpdate(deleted,Y.encodeStateAsUpdate(original));deleted.getArray('blocks').delete(0,1);
      const empty=await store.upsertPage({...page,data:snap(deleted),expectedRev:page.rev});
      const structs=Y.decodeUpdate(Uint8Array.from(atob((empty.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0))).structs;
      expect(structs.every(item=>item instanceof Y.GC || item instanceof Y.Item && item.content instanceof Y.ContentDeleted)).toBe(true);
      const stale=await store.upsertPage({...page,data:snap(original),expectedRev:page.rev});
      expect((stale.data.blockdoc as {blocks:unknown[]}).blocks).toHaveLength(0);
      expect((await new PageStore(db).getPage(page.id))!.contentEpoch).toBe(page.contentEpoch);
    }finally{original.destroy();deleted.destroy();}
  });

  test.each([false,true])('R3.2 erased-only additions that destroy nothing coalesce without a protected boundary (marker=%s)',async(revisionAware)=>{
    const original=seeded('one block',1),deleted=new Y.Doc();
    try {
      const page=await store.upsertPage({data:snap(original)});
      Y.applyUpdate(deleted,Y.encodeStateAsUpdate(original));deleted.getArray('blocks').delete(0,1);
      const empty=await store.upsertPage({...page,data:snap(deleted),expectedRev:page.rev});
      (original.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(9,' later');
      const legacy=await store.upsertPage({...page,data:snap(original),revisionAware});
      expect(legacy.contentEpoch).toBe(empty.contentEpoch);
      expect((legacy.data.blockdoc as {blocks:unknown[]}).blocks).toHaveLength(0);
      const versions=await db.query<{data:typeof page.data;protected_until:unknown}>('SELECT data,protected_until FROM page_versions WHERE page_id=$1',[page.id]);
      const preimage=versions.find(v=>(v.data.blockdoc as {blocks:unknown[]}).blocks.length===0);
      expect(preimage).toBeUndefined();
      await store.upsertPage({...legacy,data:empty.data},undefined,{captureMode:'force'});
      expect(((await new PageStore(db).getPage(page.id))!.data.blockdoc as {blocks:unknown[]}).blocks).toHaveLength(0);
    }finally{original.destroy();deleted.destroy();}
  });


  test('R3 cached checkpoint is fenced by its loaded revision even with erased overlapping history',async()=>{
    const old=seeded('old',1),replacement=seeded('replacement',2);
    try {
      const page=await store.upsertPage({data:snap(old)});
      const next=await store.upsertPage({...page,data:snap(replacement)},undefined,{captureMode:'force'});
      // A cached checkpoint cannot smuggle a pre-replacement history through its marker.
      await expect(store.saveServerDoc(page.id,encodeServerBlockDoc(old),new Map(),page.rev)).rejects.toMatchObject({reason:'stale-base'});
      const loaded=(await new PageStore(db).getPage(page.id))!;
      expect(loaded.rev).toBe(next.rev);expect(snapshotText(loaded.data)).toBe('replacement');
    }finally{old.destroy();replacement.destroy();}
  });

  test('KNOWN VIOLATION C5-ERASED-COLLISION unrelated client-id collision with erased payload cannot be distinguished',async()=>{
    const old=seeded('old',1),unrelated=seeded('new',1);
    try {
      const page=await store.upsertPage({data:snap(old)});
      old.getArray('blocks').delete(0,1);
      const empty=await store.upsertPage({...page,data:snap(old),expectedRev:page.rev});
      const block=new Y.Map<unknown>();block.set('id','new');block.set('type','paragraph');block.set('text',new Y.Text('unrelated addition'));
      unrelated.getArray('blocks').push([block]);
      const accepted=await store.upsertPage({...empty,data:snap(unrelated)});
      expect(accepted.contentEpoch).toBe(empty.contentEpoch);
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('unrelated addition');
      const versions=await db.query<{data:typeof page.data;protected_until:unknown}>('SELECT data,protected_until FROM page_versions WHERE page_id=$1',[page.id]);
      const boundary=versions.find(v=>(v.data.blockdoc as {blocks:unknown[]}).blocks.length===0);
      expect(boundary).toBeUndefined(); // empty preimage lost no content; no protected capture
      // Identical ambiguous structure cannot override an explicit stale epoch.
      const replaced=await store.upsertPage({...accepted,data:snap(seeded('new epoch',99))},undefined,{captureMode:'force'});
      await expect(store.upsertPage({...empty,data:snap(unrelated),expectedRev:empty.rev})).rejects.toMatchObject({reason:'stale-base'});
      expect((await store.getPage(page.id))!.rev).toBe(replaced.rev);
    }finally{old.destroy();unrelated.destroy();}
  });


  test.each(['main','head'] as const)('KNOWN VIOLATION C5-APPLY-FOREIGN %s accepts unrelated full history like a concurrent empty-base delta',async variant=>{
    const Store=variant==='main'?(await import('virtual:revision-main-store')).PageStore:PageStore;
    const writer=new Store(db),stored=seeded('stored',312),foreign=seeded('foreign',313);
    try {
      const page=await writer.upsertPage({data:snap(stored)});
      const full=Y.encodeStateAsUpdate(foreign),emptyVector=Y.encodeStateVector(new Y.Doc());
      // A client that read an empty page emits exactly the same bytes for its first
      // independent insertion; there is no base revision in this endpoint's body.
      expect(Y.encodeStateAsUpdate(foreign,emptyVector)).toEqual(full);
      const result=await writer.applyPageUpdate(page.id,full,guestPrincipal());
      expect(result).not.toBe('stale');expect(result).not.toBeNull();
      const loaded=(await new Store(db).getPage(page.id))!;
      expect((loaded.data.blockdoc as {blocks:unknown[]}).blocks).toHaveLength(2);
      expect(snapshotText(loaded.data)).toContain('stored');expect(snapshotText(loaded.data)).toContain('foreign');
      process.stdout.write(JSON.stringify({probe:'C5-APPLY-FOREIGN',variant,result:'accepted',blocks:2})+'\n');
    }finally{stored.destroy();foreign.destroy();}
  });


  test('R3.2 shared stale captures tolerate heavy deletion, GC and inserts',async()=>{
    const count=process.env.OPENBOOK_VERIFY_LARGE?300:30;
    for(let seed=1;seed<=count;seed++) {
      const live=seeded('abcdefghij'.repeat(8),seed+1000),peer=new Y.Doc();
      try {
        let page=await store.upsertPage({data:snap(live)});
        Y.applyUpdate(peer,Y.encodeStateAsUpdate(live));
        for(let step=0;step<8;step++) {
          const text=live.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
          if(text.length)text.delete((seed+step)%text.length,Math.min(3,text.length-(seed+step)%text.length));
          text.insert(text.length,`-${step}`);
          if(step===4){live.getArray('blocks').delete(0,1);const b=new Y.Map<unknown>();b.set('id','p');b.set('type','paragraph');b.set('text',new Y.Text('new'));live.getArray('blocks').push([b]);}
          page=await store.upsertPage({...page,data:snap(live),expectedRev:page.rev});
          const stale=await store.upsertPage({...page,data:snap(peer),expectedRev:page.rev});
          expect(stale.contentEpoch).toBe(page.contentEpoch);
          expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe(snapshotText(snap(live)));
          if(step%3===2)Y.applyUpdate(peer,Y.encodeStateAsUpdate(live));
        }
      }finally{live.destroy();peer.destroy();}
    }
    process.stdout.write(JSON.stringify({probe:'R3 shared deletion/GC',sessions:count,saves:count*16,foreign:0})+'\n');
  });

  test('R3.2 purged and recreated id refuses the pre-purge colliding seed',async()=>{
    const old=seeded('old',1),fresh=seeded('new',1);
    try {
      const page=await store.upsertPage({data:snap(old)});
      await store.deletePage(page.id);await store.purgePage(page.id);
      const recreated=await store.upsertPage({id:page.id,data:snap(fresh)});
      await expect(store.upsertPage({...recreated,data:snap(old),expectedRev:recreated.rev})).rejects.toMatchObject({reason:'foreign-history'});
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('new');
    }finally{old.destroy();fresh.destroy();}
  });

  test('R3.6b boundary retention is 45 seconds then ordinary keep-50',async()=>{
    const old=seeded('old',71),fresh=seeded('new',72);
    try {
      const page=await store.upsertPage({data:snap(old)});
      const replacement=await store.upsertPage({...page,data:snap(fresh)});
      const boundary=(await store.listPageVersions(page.id))[0];
      await db.query(`INSERT INTO page_versions(id,page_id,data,created_at)
      SELECT gen_random_uuid(),$1::uuid,$2::jsonb,now()+n*interval '1 millisecond' FROM generate_series(1,60)n`,[page.id,JSON.stringify(replacement.data)]);
      await store.prunePageVersions();expect(await store.getPageVersion(page.id,boundary.id)).not.toBeNull();
      await db.query('UPDATE page_versions SET created_at=now()-interval \'46 seconds\',protected_until=now()-interval \'1 second\' WHERE id=$1',[boundary.id]);
      await store.prunePageVersions();expect(await store.getPageVersion(page.id,boundary.id)).toBeNull();
    }finally{old.destroy();fresh.destroy();}
  });


  test('R3 replacement between cache load and checkpoint fences and evicts the stale cache',async()=>{
    const old=seeded('cached',81),replacement=seeded('replacement',82);
    const page=await store.upsertPage({data:snap(old)});
    const accepted:number[]=[];
    const persister=new ServerAuthoritativePersister({
      debounceMs:60_000,
      loadBase:async id=>{const p=(await store.getPage(id))!;return {update:Uint8Array.from(atob((p.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)),rev:p.rev!};},
      saveDoc:(id,body,authors,rev)=>store.saveServerDoc(id,body,authors,rev),
      onPersisted:p=>accepted.push(p.rev!),
    });
    try {
      (old.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'only in cache ');
      await persister.ingest(page.id,Y.encodeStateAsUpdate(old),'writer');
      const replaced=await store.upsertPage({...page,data:snap(replacement)},undefined,{captureMode:'force'});
      await persister.flushAll();
      expect(accepted).toEqual([]);expect(persister.size()).toBe(0);
      expect((await new PageStore(db).getPage(page.id))!.rev).toBe(replaced.rev);
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('replacement');
    }finally{persister.forget(page.id);await persister.close();old.destroy();replacement.destroy();}
  });

  test('R3.2 deterministic random uint32 collisions never union contradictory retained seeds',async()=>{
    let random=0x391a3;const count=process.env.OPENBOOK_VERIFY_LARGE?300:30;
    for(let i=0;i<count;i++) {
      random=(Math.imul(random,1664525)+1013904223)>>>0;
      const old=seeded(`old-${i}`,random),fresh=seeded(`new-${i}`,random);
      try {
        const page=await store.upsertPage({data:snap(fresh)});
        await expect(store.upsertPage({...page,data:snap(old),expectedRev:page.rev})).rejects.toMatchObject({reason:'foreign-history'});
        expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe(`new-${i}`);
      }finally{old.destroy();fresh.destroy();}
    }
  });
  test('R3 strict mode refuses old tabs reintroducing restored or random-seed history',async()=>{
    const old=seeded('old',101),fresh=seeded('fresh',102);
    try {
      const page=await store.upsertPage({data:snap(old)});
      const replacement=await store.upsertPage({...page,data:snap(fresh)},undefined,{captureMode:'force'});
      Y.applyUpdate(old,Uint8Array.from(atob((replacement.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
      const strict=new PageStore(db,undefined,false,true);
      await expect(strict.upsertPage({...replacement,data:snap(old)})).rejects.toMatchObject({reason:'revision-required'});
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('fresh');
    }finally{old.destroy();fresh.destroy();}
  });

}
