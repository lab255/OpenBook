import {afterAll,beforeAll,expect,test} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot,snapshotText,jsonPageSeed,type PageSnapshot} from '@book.dev/sdk';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {revisionDoc,racePageWrites,racePageOperations} from './pageRevisionScenarios';
import {encodeServerBlockDoc} from '../collabPersist';
export function registerRound2RevisionTests(provision:()=>Promise<{db:Db; actors:Db[]; destroy():Promise<void>}>) {
  let db:Db,store:PageStore,actors:Db[],destroy:()=>Promise<void>;
  beforeAll(async()=>{const fixture=await provision();db=fixture.db;actors=fixture.actors;destroy=fixture.destroy;store=new PageStore(db);await store.migrate();});
  afterAll(async()=>{await destroy?.();});
  const snap=(doc:Y.Doc):PageSnapshot=>({...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeServerBlockDoc(doc)});
  const copy=(doc:Y.Doc)=>{const peer=new Y.Doc();Y.applyUpdate(peer,Y.encodeStateAsUpdate(doc));return peer;};
  const text=(doc:Y.Doc)=>(doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text);

  test.each([0,1])('R2.1 old and new shared-history writers union without changing epoch, order=%s',async first=>{
    const base=revisionDoc(),old=copy(base),fresh=copy(base);
    try {
      const page=await store.upsertPage({data:snap(base)});text(old).insert(0,'OLD ');text(fresh).insert(0,'NEW ');
      const results=await racePageWrites(actors,[{...page,data:snap(old)},{...page,data:snap(fresh),expectedRev:page.rev}],first);
      expect(results.every(r=>r.status==='fulfilled')).toBe(true);
      const durable=(await new PageStore(db).getPage(page.id))!;
      expect(durable.contentEpoch).toBe(page.contentEpoch);expect(snapshotText(durable.data)).toContain('OLD');expect(snapshotText(durable.data)).toContain('NEW');
    }finally{base.destroy();old.destroy();fresh.destroy();}
  });

  test('R2.2 sixty old saves retain the exact foreign-replacement preimage through pruning and restore',async()=>{
    const base=revisionDoc(),foreign=revisionDoc();
    try {
      let page=await store.upsertPage({data:snap(base)});text(base).insert(0,'EXACT PREIMAGE ');
      page=await store.upsertPage({...page,data:snap(base),expectedRev:page.rev});
      const preimage=snapshotText(page.data);
      text(foreign).insert(0,'FOREIGN ');
      let saved=await store.upsertPage({...page,data:snap(foreign)});
      const epoch=saved.contentEpoch;
      for(let i=0;i<60;i++){text(foreign).insert(0,`${i} `);saved=await store.upsertPage({...saved,data:snap(foreign)});}
      expect(saved.contentEpoch).toBe(epoch);
      await store.prunePageVersions();
      const versions=await store.listPageVersions(page.id);
      expect(versions.length).toBeLessThanOrEqual(2);
      const bodies=await Promise.all(versions.map(v=>store.getPageVersion(page.id,v.id)));
      const exact=bodies.find(v=>v&&snapshotText(v.data)===preimage);expect(exact).toBeDefined();
      // Put the protected boundary below retention's rank cutoff. Follow-up
      // captures must not evict it during the replacing client's 45 s window.
      await db.query(`INSERT INTO page_versions (id,page_id,data,created_at)
      SELECT gen_random_uuid(), $1::uuid, $2::jsonb, now() + n * interval '1 millisecond'
      FROM generate_series(1,60) n`,[page.id,JSON.stringify(saved.data)]);
      await store.prunePageVersions();
      expect(await store.getPageVersion(page.id,exact!.id)).not.toBeNull();
      await store.upsertPage({...saved,data:exact!.data},undefined,{captureMode:'force'});
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe(preimage);
    }finally{base.destroy();foreign.destroy();}
  });

  test('R2.4 JSON update assigns create-equivalent unique ids, including duplicate and nested inputs',async()=>{
    const page=await store.upsertPage({data:{...emptyPageSnapshot(),blockdoc:{blocks:[{id:'a',type:'paragraph',text:'base'}]}}});
    const blocks=[{id:'a',type:'paragraph',text:'base'},{type:'paragraph',text:'one'},{id:'a',type:'togglelist',children:[{type:'paragraph',text:'nested'}]}];
    const plan=await jsonPageSeed(page.id,page.contentEpoch,blocks);
    await store.upsertPage({...page,data:{...emptyPageSnapshot(),blockdoc:{blocks}},expectedRev:page.rev});
    const durable=(await new PageStore(db).getPage(page.id))!;const doc=new Y.Doc();
    try {
      Y.applyUpdate(doc,Uint8Array.from(atob((durable.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
      const ids:unknown[]=[];const walk=(nodes:Y.Array<Y.Map<unknown>>)=>{for(const n of nodes.toArray()){ids.push(n.get('id'));const children=n.get('children');if(children instanceof Y.Array)walk(children);}};walk(doc.getArray('blocks'));
      expect(ids.every(id=>typeof id==='string'&&id.length>0)).toBe(true);expect(new Set(ids).size).toBe(ids.length);
      expect((durable.data.blockdoc as {blocks:{id:string}[]}).blocks.map(b=>b.id)).toEqual(plan.blocks.map(b=>b.id));
    }finally{doc.destroy();}
  });

  test('R2.7 mirror patch retains epoch, captures exact history, and unions stale captures on reload',async()=>{
    const base=revisionDoc(),replacement=revisionDoc();
    try {
      const page=await store.upsertPage({data:snap(base)});text(replacement).insert(0,'MIRROR ');
      const result=await store.importBookPage({...page,data:snap(replacement)},page.updatedAt);
      expect(result.action).toBe('updated');expect(result.page.rev).toBeGreaterThan(page.rev!);expect(result.page.contentEpoch).toBe(page.contentEpoch);
      expect((await store.upsertPage({...page,data:snap(base),expectedRev:page.rev})).contentEpoch).toBe(page.contentEpoch);
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toContain('MIRROR');
      const versions=await store.listPageVersions(page.id);expect(versions).toHaveLength(1);expect(snapshotText((await store.getPageVersion(page.id,versions[0].id))!.data)).toBe(snapshotText(page.data));
    }finally{base.destroy();replacement.destroy();}
  });

  test('R2.8 identical backup import retains revision, epoch and binary history',async()=>{
    const doc=revisionDoc();try{
      const page=await store.upsertPage({data:snap(doc)});
      await store.importBundle({mode:'overwrite',pages:[page],databases:[]});
      const durable=(await new PageStore(db).getPage(page.id))!;
      expect(durable.rev).toBe(page.rev);expect(durable.contentEpoch).toBe(page.contentEpoch);expect(durable.data).toEqual(page.data);
      const restored=await store.upsertPage({...durable},undefined,{captureMode:'force'});
      expect(restored.rev).toBe(page.rev);expect(restored.contentEpoch).toBe(page.contentEpoch);
    }finally{doc.destroy();}
  });

  test('R2.1 a shared-history pending relay frame is unioned rather than replacing the page',async()=>{
    const source=revisionDoc(),partial=new Y.Doc();
    try {
      const page=await store.upsertPage({data:snap(source)});
      const frames:Uint8Array[]=[];source.on('update',(frame:Uint8Array)=>frames.push(frame));
      text(source).insert(0,'first ');text(source).insert(0,'second ');
      // This peer received only the second incremental frame; its full snapshot
      // contains pending structs, not an integrated state vector.
      Y.applyUpdate(partial,frames[1]);
      const current=await store.upsertPage({...page,data:snap(source),expectedRev:page.rev});
      const saved=await store.upsertPage({...page,data:snap(partial)});
      expect(saved.contentEpoch).toBe(current.contentEpoch);
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe(snapshotText(current.data));
    }finally{source.destroy();partial.destroy();}
  });


  test('R2.1 mixed legacy/aware history fuzz unions shared captures and never doubles foreign replacements',async()=>{
    const count=process.env.OPENBOOK_VERIFY_LARGE ? 128 : 24;
    const captures:number[]=[];
    for(let seed=0;seed<count;seed++) {
      const base=revisionDoc(4),left=copy(base),right=copy(base),foreign=revisionDoc();
      try {
        const page=await store.upsertPage({data:snap(base)});
        text(left).insert(0,`left-${seed} `);text(right).insert(0,`right-${seed} `);
        if(seed%2)text(left).delete(text(left).length-1,1);
        if(seed%3)text(right).insert(text(right).length,' tail');
        let rng=seed+1;const random=()=>rng=(Math.imul(rng,1664525)+1013904223)>>>0;
        for(const peer of [left,right])for(let op=0;op<8;op++) {
          const blocks=peer.getArray<Y.Map<unknown>>('blocks'),index=random()%blocks.length;
          const value=blocks.get(index).get('text') as Y.Text;
          switch(random()%3) {
          case 0:value.insert(random()%(value.length+1),` edit-${op}`);break;
          case 1:if(value.length)value.delete(random()%value.length,1);break;
          case 2:if(blocks.length>1)blocks.delete(index,1);break;
          }
        }

        const outcomes=await racePageWrites(actors,[{...page,data:snap(left)},{...page,data:snap(right),expectedRev:page.rev}],seed%2);
        expect(outcomes.every(r=>r.status==='fulfilled')).toBe(true);
        const merged=(await new PageStore(db).getPage(page.id))!;
        expect(merged.contentEpoch).toBe(page.contentEpoch);
        const expected=copy(left);Y.applyUpdate(expected,Y.encodeStateAsUpdate(right));
        expect(snapshotText(merged.data)).toBe(snapshotText(snap(expected)));expected.destroy();
        await expect(store.upsertPage({...merged,data:snap(foreign),expectedRev:merged.rev})).rejects.toMatchObject({reason:'foreign-history'});
        const replaced=await store.upsertPage({...merged,data:snap(foreign)});
        expect(replaced.contentEpoch).toBeGreaterThan(merged.contentEpoch!);
        const loaded=(await new PageStore(db).getPage(page.id))!;
        expect(snapshotText(loaded.data)).toBe(snapshotText(snap(foreign)));
        expect((loaded.data.blockdoc as {blocks:unknown[]}).blocks).toHaveLength(1);
        const buckets=await db.query<{captures:number}>('SELECT count(*)::integer AS captures FROM page_versions WHERE page_id=$1 GROUP BY date_trunc(\'minute\',created_at)',[page.id]);
        captures.push(...buckets.map(row=>row.captures));
      }finally{base.destroy();left.destroy();right.destroy();foreign.destroy();}
    }
    expect(Math.max(...captures)).toBeLessThanOrEqual(3);
    process.stdout.write(JSON.stringify({probe:'mixed history captures per page per calendar minute',sessions:count,buckets:captures.length,max:Math.max(...captures),mean:captures.reduce((a,b)=>a+b,0)/captures.length})+'\n');
  },30_000);

  test('R2.4 tool round-trip of a legacy id-less JSON row assigns stable create-equivalent ids',async()=>{
    const data={...emptyPageSnapshot(),blockdoc:{blocks:[{type:'paragraph',text:'old'},{type:'paragraph',text:'other'}]}};
    const page=await store.upsertPage({data:emptyPageSnapshot()});
    await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify(data)]);
    const legacy=(await store.getPage(page.id))!;
    const saved=await store.upsertPage({...legacy,expectedRev:legacy.rev});
    const again=await store.upsertPage({...saved,data,expectedRev:saved.rev});
    const first=(saved.data.blockdoc as {blocks:{id:string}[]}).blocks.map(b=>b.id);
    expect(first.every(Boolean)).toBe(true);expect(new Set(first).size).toBe(first.length);
    expect((again.data.blockdoc as {blocks:{id:string}[]}).blocks.map(b=>b.id)).toEqual(first);
    expect((await new PageStore(db).getPage(page.id))!.data).toEqual(again.data);
  });

  test('KNOWN VIOLATION C5-METADATA-CAS a rename refuses an otherwise-current JSON content edit; reread preserves both',async()=>{
    const page=await store.upsertPage({name:'before',data:{...emptyPageSnapshot(),blockdoc:{blocks:[{id:'a',type:'paragraph',text:'base'}]}}});
    await store.renamePage(page.id,'after');
    const data={...emptyPageSnapshot(),blockdoc:{blocks:[{id:'a',type:'paragraph',text:'tool'}]}};
    await expect(store.upsertPage({...page,data,expectedRev:page.rev})).rejects.toMatchObject({reason:'stale-base'});
    const current=(await store.getPage(page.id))!;
    await store.upsertPage({...current,data,expectedRev:current.rev});
    const durable=(await new PageStore(db).getPage(page.id))!;
    expect(durable.name).toBe('after');expect(snapshotText(durable.data)).toContain('tool');
  });


  test.each([0,1])('R2.7 mirror replacement and live capture contend, first=%s',async first=>{
    const base=revisionDoc(),typed=copy(base),foreign=revisionDoc();
    try {
      text(typed).insert(0,'TYPING ');text(foreign).insert(0,'IMPORT ');
      const page=await store.upsertPage({data:snap(base)});
      const outcomes=await racePageOperations(actors,first,async(active,actor)=>actor===0
        ? (await active.importBookPage({...page,data:snap(foreign)},'9999')).page
        : active.upsertPage({...page,data:snap(typed),expectedRev:page.rev}));
      expect(outcomes[0].status).toBe('fulfilled');
      expect(outcomes[1].status).toBe('fulfilled');
      const persisted=(await new PageStore(db).getPage(page.id))!;
      expect(snapshotText(persisted.data)).toContain('IMPORT');
      const versions=await store.listPageVersions(page.id);
      const prior=await Promise.all(versions.map(v=>store.getPageVersion(page.id,v.id)));
      expect(prior.some(v=>v&&snapshotText(v.data)===(first===1?snapshotText(snap(typed)):snapshotText(snap(base))))).toBe(true);
    }finally{base.destroy();typed.destroy();foreign.destroy();}
  });

}
