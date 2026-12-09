import {afterAll,beforeAll,expect,test} from 'vitest';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {emptyPageSnapshot,snapshotText} from '@book.dev/sdk';
import * as Y from 'yjs';
import {encodeServerBlockDoc} from '../collabPersist';
export function registerRound4Tests(make:()=>Promise<{db:Db;destroy:()=>Promise<void>}>) {
  let db:Db,store:PageStore,fixture:Awaited<ReturnType<typeof make>>;
  beforeAll(async()=>{fixture=await make();db=fixture.db;store=new PageStore(db);});
  afterAll(async()=>fixture.destroy());
  const snap=(d:Y.Doc)=>({...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeServerBlockDoc(d)});
  const makeDoc=(text:string,id=179)=>{const d=new Y.Doc();d.clientID=id;const b=new Y.Map<unknown>();b.set('id','p');b.set('type','paragraph');b.set('text',new Y.Text(text));d.getArray('blocks').push([b]);return d;};
  test('KNOWN VIOLATION C5-BOUNDARY-WINDOW middle destructive preimages are overwritten, first/latest remain',async()=>{
    const doc=makeDoc('first');let p=await store.upsertPage({data:snap(doc)});doc.destroy();
    let slots:{id:string;created_at:unknown}[]=[];
    for(let n=1;n<=4;n++){
      const next=makeDoc(`state ${n}`,900+n);
      try{p=await store.upsertPage({...p,data:snap(next),replace:true,expectedRev:p.rev});}finally{next.destroy();}
      const rows=await db.query<{id:string;created_at:unknown}>('SELECT id,created_at FROM page_versions WHERE page_id=$1 ORDER BY created_at,id',[p.id]);
      if(n===2)slots=rows;if(n>2){expect(rows[0]).toEqual(slots[0]);expect(rows[1].id).not.toBe(slots[1].id);slots=rows;}
    }
    const versions=await store.listPageVersions(p.id);
    expect(versions).toHaveLength(2);
    const retained=await Promise.all(versions.map(v=>store.getPageVersion(p.id,v.id)));
    expect(retained.map(v=>snapshotText(v!.data)).sort()).toEqual(['first','state 3']);
    const latest=retained.find(v=>snapshotText(v!.data)==='state 3')!;
    await store.upsertPage({...p,data:latest.data},undefined,{restore:true});
    expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe('state 3');
  });
  test.each([false,true])('R6 corrupt binary heals deterministically and retains two offline-relay writers, reverse=%s',async reverse=>{
    const {materializePageSeed}=await import('../pageSeed');
    const original=makeDoc('base');const first=await store.upsertPage({data:snap(original)});original.destroy();
    const corrupt={...first.data,blockdoc:{...first.data.blockdoc as object,update:btoa('corrupt')}};
    await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[first.id,JSON.stringify(corrupt)]);
    const loaded=(await store.getPage(first.id))!,docs=[new Y.Doc(),new Y.Doc()];
    try{
      const seed=await materializePageSeed(loaded.id,{...loaded.data,blockdoc:{...loaded.data.blockdoc as object,update:undefined}},loaded.contentEpoch);
      for(const [i,doc] of docs.entries()){
        Y.applyUpdate(doc,Uint8Array.from(atob((seed.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
        (doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,`TAB${i} `);
      }
      const renamed=(await store.renamePage(loaded.id,'renamed'))!;
      await Promise.all((reverse?[1,0]:[0,1]).map(i=>store.upsertPage({...renamed,data:snap(docs[i]),expectedRev:renamed.rev})));
      const durable=(await new PageStore(db).getPage(loaded.id))!;
      expect(snapshotText(durable.data)).toContain('TAB0');expect(snapshotText(durable.data)).toContain('TAB1');
      expect(durable.contentEpoch).toBe(loaded.contentEpoch);
      expect((await store.listPageVersions(loaded.id)).length).toBeGreaterThan(0);
    }finally{docs.forEach(d=>d.destroy());}
  });
  test.each(['old','marker','apply'] as const)('KNOWN VIOLATION C5-ERASED-TYPING stale unfenced typing is acknowledged but erased; versions bounded: %s',async path=>{
    const doc=makeDoc('base');try{
      const page=await store.upsertPage({data:snap(doc)});
      const rollback=await db.query<{id:string}>('INSERT INTO page_versions(id,page_id,data,created_at) VALUES(gen_random_uuid(),$1,$2::jsonb,now()-interval \'1 hour\') RETURNING id',[page.id,JSON.stringify(page.data)]);
      await store.upsertPage({...page,data:{...page.data,blockdoc:{v:1,blocks:[{id:'replacement',type:'paragraph',text:[{t:'replacement'}]}]}},expectedRev:page.rev});
      const text=doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
      for(let n=0;n<60;n++){
        const vector=Y.encodeStateVector(doc);text.insert(text.length,` LOST${n}`);
        if(path==='apply')await store.applyPageUpdate(page.id,Y.encodeStateAsUpdate(doc,vector),(await import('@book.dev/sdk')).guestPrincipal());
        else await store.upsertPage({...page,data:snap(doc),revisionAware:path==='marker'});
      }
      expect((await store.listPageVersions(page.id)).length).toBe(2);
      expect((await db.query('SELECT id FROM page_versions WHERE page_id=$1 AND protected_until IS NOT NULL',[page.id])).length).toBe(0);
      process.stdout.write(JSON.stringify({probe:'stale erased burst',path,totalVersions:2,protected:0})+'\n');
      await db.query('UPDATE page_versions SET protected_until=now()-interval \'1 second\' WHERE page_id=$1',[page.id]);await store.prunePageVersions();
      expect(await store.getPageVersion(page.id,rollback[0].id)).not.toBeNull();
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('replacement');
    }finally{doc.destroy();}
  });
  test.each(['old','marker','apply'] as const)('R6 boundary captures are bounded for erase/retype loops: %s',async path=>{
    const doc=makeDoc('base');
    try {
      const page=await store.upsertPage({data:snap(doc)});
      const rollback=await db.query<{id:string}>('INSERT INTO page_versions(id,page_id,data,created_at) VALUES(gen_random_uuid(),$1,$2::jsonb,now()-interval \'1 hour\') RETURNING id',[page.id,JSON.stringify(page.data)]);
      for(let n=0;n<60;n++){
        const vector=Y.encodeStateVector(doc),blocks=doc.getArray<Y.Map<unknown>>('blocks');
        blocks.delete(0,blocks.length);
        const b=new Y.Map<unknown>();b.set('id',`p${n}`);b.set('type','paragraph');b.set('text',new Y.Text(`text ${n}`));blocks.push([b]);
        if(path==='apply')await store.applyPageUpdate(page.id,Y.encodeStateAsUpdate(doc,vector),(await import('@book.dev/sdk')).guestPrincipal());
        else await store.upsertPage({...page,data:snap(doc),revisionAware:path==='marker'});
      }
      expect((await store.listPageVersions(page.id)).length).toBe(3);
      process.stdout.write(JSON.stringify({probe:'erase retype burst',path,totalVersions:3,protected:2})+'\n');
      expect((await db.query('SELECT id FROM page_versions WHERE page_id=$1 AND protected_until IS NOT NULL',[page.id])).length).toBeLessThanOrEqual(2);
      await db.query('UPDATE page_versions SET protected_until=now()-interval \'1 second\' WHERE page_id=$1',[page.id]);await store.prunePageVersions();
      expect(await store.getPageVersion(page.id,rollback[0].id)).not.toBeNull();
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('text 59');
    }finally{doc.destroy();}
  });
  test('R6 explicit revision-aware replacement captures a preimage',async()=>{
    const doc=makeDoc('before'),replacement=makeDoc('after',921);
    try{let p=await store.upsertPage({data:snap(doc)});(doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'edit ');p=await store.upsertPage({...p,data:snap(doc),expectedRev:p.rev});await store.upsertPage({...p,data:snap(replacement),replace:true,expectedRev:p.rev});
      const versions=await store.listPageVersions(p.id);expect(versions).toHaveLength(2);
      expect(snapshotText((await store.getPageVersion(p.id,versions[0].id))!.data)).toBe('edit before');
    }finally{doc.destroy();replacement.destroy();}
  });
  test('R6 restore empty blocks projects exactly and becomes an identical no-op',async()=>{
    const doc=makeDoc('before');try{const p=await store.upsertPage({data:snap(doc)});
      const input={...p,data:{...p.data,blockdoc:{v:1,blocks:[]}}};
      const saved=await store.upsertPage(input,undefined,{restore:true});
      expect((saved.data.blockdoc as {blocks:unknown[]}).blocks).toEqual([]);
      const again=await store.upsertPage(input,undefined,{restore:true});expect(again.rev).toBe(saved.rev);
      expect(((await new PageStore(db).getPage(p.id))!.data.blockdoc as {blocks:unknown[]}).blocks).toEqual([]);
    }finally{doc.destroy();}
  });
  test.each(['mirror','backup'] as const)('N4 unknown block keys survive import and subsequent binary save: %s',async path=>{
    const {PageStore:MainStore}=await import('virtual:revision-main-store');
    for(const Store of [MainStore,PageStore]){
      const active=new Store(db),d=makeDoc('text');
      try{
        const p=await active.upsertPage({data:snap(d)}),data=JSON.parse(JSON.stringify(p.data));
        data.blockdoc.blocks[0].future={nested:['preserve',3]};
        if(path==='mirror')await active.importBookPage({...p,data},'9999');
        else await active.importBundle({mode:'overwrite',pages:[{...p,data}],databases:[]});
        const loaded=(await active.getPage(p.id))!;
        expect((loaded.data.blockdoc as {blocks:Record<string,unknown>[]}).blocks[0].future).toEqual({nested:['preserve',3]});
        if(Store===PageStore){
          const peer=new Y.Doc();Y.applyUpdate(peer,Uint8Array.from(atob((loaded.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
          (peer.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'edit ');
          await active.upsertPage({...loaded,data:snap(peer),expectedRev:loaded.rev});peer.destroy();
          expect(((await new PageStore(db).getPage(p.id))!.data.blockdoc as {blocks:Record<string,unknown>[]}).blocks[0].future).toEqual({nested:['preserve',3]});
        }
      }finally{d.destroy();}
    }
  });
  test('N4 an identical import of legacy JSON-only extra fields retains them on the next binary save',async()=>{
    const doc=makeDoc('base');
    try{
      const p=await store.upsertPage({data:snap(doc)}),data=JSON.parse(JSON.stringify(p.data));
      data.blockdoc.blocks[0].future={keep:true};
      await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[p.id,JSON.stringify(data)]);
      const legacy=(await store.getPage(p.id))!;
      const imported=(await store.importBookPage(legacy,'9999')).page;
      expect(imported.rev).toBe(legacy.rev);
      (doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'edit ');
      await store.upsertPage({...imported,data:snap(doc),expectedRev:imported.rev});
      const fresh=(await new PageStore(db).getPage(p.id))!;
      expect((fresh.data.blockdoc as {blocks:Record<string,unknown>[]}).blocks[0].future).toEqual({keep:true});
    }finally{doc.destroy();}
  });
  test('N4 id-less imports keep identities and other-block typing across content edits',async()=>{
    const p=await store.upsertPage({data:emptyPageSnapshot()});let ids:string[]|undefined,baseRev:number|undefined;
    const peer=new Y.Doc();
    try{
      for(let n=0;n<100;n++){
        await store.importBookPage({...p,data:{...emptyPageSnapshot(),editor:'blocks',blockdoc:{blocks:[{type:'paragraph',text:`edit ${n}`},{type:'paragraph',text:'keep'}]}}},'9999');
        const loaded=(await new PageStore(db).getPage(p.id))!;
        const next=(loaded.data.blockdoc as {blocks:{id:string}[]}).blocks.map(b=>b.id);
        if(ids)expect(next).toEqual(ids);else{
          ids=next;baseRev=loaded.rev;
          Y.applyUpdate(peer,Uint8Array.from(atob((loaded.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
          (peer.getArray<Y.Map<unknown>>('blocks').get(1).get('text') as Y.Text).insert(0,'UNSAVED ');
        }
        expect(snapshotText(loaded.data)).toContain(`edit ${n}`);
      }
      await store.upsertPage({...p,data:snap(peer),expectedRev:baseRev});
      const durable=(await new PageStore(db).getPage(p.id))!;
      expect(snapshotText(durable.data)).toContain('edit 99');expect(snapshotText(durable.data)).toContain('UNSAVED keep');
    }finally{peer.destroy();}
  });
  test.each(['old','marker','apply'] as const)('N1 120 backspaces coalesce and preserve the hour-old rollback point: %s',async path=>{
    const doc=makeDoc('x'.repeat(130));
    try {
      const page=await store.upsertPage({data:snap(doc)});
      const rollback=await db.query<{id:string}>('INSERT INTO page_versions(id,page_id,data,created_at) VALUES(gen_random_uuid(),$1,$2::jsonb,now()-interval \'1 hour\') RETURNING id',[page.id,JSON.stringify(page.data)]);
      const text=doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
      for(let n=0;n<120;n++){
        const vector=Y.encodeStateVector(doc);text.delete(text.length-1,1);
        if(path==='apply')await store.applyPageUpdate(page.id,Y.encodeStateAsUpdate(doc,vector),(await import('@book.dev/sdk')).guestPrincipal());
        else await store.upsertPage({...page,data:snap(doc),revisionAware:path==='marker'});
      }
      expect(await store.listPageVersions(page.id)).toHaveLength(2);
      await db.query('UPDATE page_versions SET protected_until=now()-interval \'1 second\' WHERE page_id=$1',[page.id]);
      await store.prunePageVersions();
      expect(await store.getPageVersion(page.id,rollback[0].id)).not.toBeNull();
      expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('x'.repeat(10));
    }finally{doc.destroy();}
  });
  test.each([false,true])('H1 surrogate-split old capture retains peer typing without epoch change, aware=%s',async aware=>{
    const local=makeDoc('x😀😁y'),peer=new Y.Doc();
    try{
      const p=await store.upsertPage({data:snap(local)});Y.applyUpdate(peer,Y.encodeStateAsUpdate(local));
      const t=peer.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;t.insert(t.length,' PEER');
      await store.upsertPage({...p,data:snap(peer),expectedRev:p.rev});
      (local.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).delete(2,2);
      const saved=await store.upsertPage({...p,data:snap(local),...(aware?{expectedRev:p.rev}:{})});
      expect(saved.contentEpoch).toBe(p.contentEpoch);
      expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toContain('PEER');
    }finally{local.destroy();peer.destroy();}
  });
  test('H1 JSON patch never splits astral text while preserving the current lineage',async()=>{
    const texts=['x😀😁y','x😁y','👩‍🚀 é','👨‍👩‍👧‍👦 😀','a𐐀𐐁b','a𐐁b'];
    for(const before of texts)for(const after of texts){
      const doc=makeDoc(before),p=await store.upsertPage({data:snap(doc)});doc.destroy();
      const data={...p.data,blockdoc:{v:1,blocks:[{id:'p',type:'paragraph',text:[{t:after}]}]}};
      const saved=await store.upsertPage({...p,data,expectedRev:p.rev});
      expect(saved.contentEpoch).toBe(p.contentEpoch);expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe(after);
    }
  });
  for(const change of ['move','retype','re-id','table-cell'] as const)test(`KNOWN VIOLATION C5-RESTORE-SUBTREE ${change} drops pending typing inside the touched subtree`,async()=>{
    const {create,encodeSnapshot,findBlock}=await import('@book.dev/ui/verification');
    const base=create(0),peer=new Y.Doc();
    try{
      const p=await store.upsertPage({data:{...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeSnapshot(base)}});
      Y.applyUpdate(peer,Uint8Array.from(atob((p.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
      const target=JSON.parse(JSON.stringify(p.data));
      if(change==='table-cell'){
        const table=findBlock(peer,'table')!.block;
        const cell=(table.get('children') as Y.Array<Y.Map<unknown>>).get(0).get('children') as Y.Array<Y.Map<unknown>>;
        (cell.get(0).get('text') as Y.Text).insert(0,'UNSAVED ');
        const json=target.blockdoc.blocks.find((b:{id:string})=>b.id==='table');json.children[1].children[0].text=[{t:'TOOL'}];
      }else{
        // Moving table before a keeps a as the LCS; table is the moved subtree.
        const table=findBlock(peer,'table')!.block;
        const cell=(table.get('children') as Y.Array<Y.Map<unknown>>).get(0).get('children') as Y.Array<Y.Map<unknown>>;
        (cell.get(0).get('text') as Y.Text).insert(0,'UNSAVED ');
        const json=target.blockdoc.blocks.find((b:{id:string})=>b.id==='table');
        if(change==='move')target.blockdoc.blocks=[json,...target.blockdoc.blocks.filter((b:{id:string})=>b.id!=='table')];
        if(change==='retype'){json.type='paragraph';json.text=[{t:'TOOL'}];delete json.children;delete json.props;}
        if(change==='re-id')json.id='new-table';
      }
      await store.upsertPage({...p,data:target},undefined,{restore:true});
      await store.upsertPage({...p,data:snap(peer),expectedRev:p.rev});
      const loaded=(await new PageStore(db).getPage(p.id))!;
      expect(JSON.stringify((loaded.data.blockdoc as {blocks:unknown[]}).blocks)).not.toContain('UNSAVED');
      const history=await store.listPageVersions(p.id);
      for(const version of history)expect(JSON.stringify((await store.getPageVersion(p.id,version.id))!.data)).not.toContain('UNSAVED');
    }finally{base.destroy();peer.destroy();}
  });
  test('restore cycles and all-new-id imports retain linear binary history (non-gating sizes)',async()=>{
    const {PageStore:MainStore}=await import('virtual:revision-main-store');
    const size=(data:ReturnType<typeof snap>)=>Buffer.from(data.blockdoc.update,'base64').length;
    for(const [variant,Store] of [['main',MainStore],['head',PageStore]] as const){
      const active=new Store(db),base=makeDoc('first'),other=makeDoc('other');
      try{
        const p=await active.upsertPage({data:snap(base)}),initial=size(p.data as ReturnType<typeof snap>);
        let current=p;
        for(let i=0;i<20;i++)for(const version of [other,base])current=await active.upsertPage({...current,data:snap(version)},undefined,{captureMode:'force',restore:true});
        const cycled=size(current.data as ReturnType<typeof snap>);
        for(let i=0;i<100;i++){
          const next=makeDoc('first');next.getArray<Y.Map<unknown>>('blocks').get(0).set('id',`id${String(i).padStart(3,'0')}`);
          current=(await active.importBookPage({...current,data:snap(next)},'9999')).page;next.destroy();
        }
        const imported=size(current.data as ReturnType<typeof snap>);
        if(variant==='head'){expect(cycled).toBeGreaterThan(initial);expect(imported).toBeGreaterThan(cycled);}
        else expect(cycled).toBe(initial);
        process.stdout.write(JSON.stringify({probe:'retained binary growth',variant,restoreCycles:20,newIdImports:100,initial,cycled,imported})+'\n');
      }finally{base.destroy();other.destroy();}
    }
  });
  test.each(['not base64!',btoa('not a Yjs update')])('H2 an unchanged corrupt-binary repair replaces the unreadable encoding: %s',async corrupt=>{
    const doc=makeDoc('unchanged'),p=await store.upsertPage({data:snap(doc)});doc.destroy();
    await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[p.id,JSON.stringify({...p.data,blockdoc:{...p.data.blockdoc as object,update:corrupt}})]);
    const current=(await store.getPage(p.id))!;
    const repaired=await store.upsertPage({...current,data:p.data,expectedRev:current.rev,replace:true});
    const fresh=(await new PageStore(db).getPage(p.id))!,reload=new Y.Doc();
    try{Y.applyUpdate(reload,Uint8Array.from(atob((fresh.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
      expect(snapshotText(snap(reload))).toBe('unchanged');expect(repaired.contentEpoch).toBe(current.contentEpoch); // deterministic repair retains the current lineage
    }finally{reload.destroy();}
  });
  test('N4 every pages column is classified by the revision triggers',async()=>{
    const validate=async(tx:Db)=>{
      const columns=await tx.query<{attname:string}>('SELECT attname FROM pg_attribute WHERE attrelid=\'pages\'::regclass AND attnum>0 AND NOT attisdropped');
      const [fn]=await tx.query<{body:string}>('SELECT prosrc AS body FROM pg_proc WHERE proname=\'bump_page_revision\'');
      const classified=new Set(['data','rev',...Array.from(fn.body.matchAll(/OLD\.([a-z_]+)/g),m=>m[1])]);
      expect(columns.map(c=>c.attname).filter(c=>!classified.has(c))).toEqual([]);
    };
    await validate(db);
    // Mutation probe: a future column without trigger classification is caught.
    await db.begin(async tx=>{
      await tx.query('ALTER TABLE pages ADD COLUMN future_metadata text');
      await expect(validate(tx)).rejects.toThrow();
      throw new Error('rollback column probe');
    }).catch(e=>expect(e.message).toBe('rollback column probe'));
  });
  test('M1 payload comparison is a column-list trigger, never invoked by metadata-only updates',async()=>{
    const triggers=await db.query<{name:string;columns:string}>(`SELECT t.tgname AS name, string_agg(a.attname,',') AS columns FROM pg_trigger t
      JOIN pg_class c ON t.tgrelid=c.oid LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=ANY(t.tgattr)
      WHERE c.relname='pages' AND NOT t.tgisinternal GROUP BY t.tgname`);
    expect(triggers.some(t=>t.name==='page_revision_content'&&t.columns==='data')).toBe(true);
    const p=await store.upsertPage({data:emptyPageSnapshot()});
    await db.begin(async tx=>{
      await tx.query('CREATE OR REPLACE FUNCTION bump_page_content_revision() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION \'payload touched\'; END; $$ LANGUAGE plpgsql');
      await tx.query('UPDATE pages SET deleted_at=now() WHERE id=$1',[p.id]);
      await tx.query('UPDATE pages SET deleted_at=NULL,position=position+1 WHERE id=$1',[p.id]);
      expect(Number((await tx.query<{rev:number|string}>('SELECT rev FROM pages WHERE id=$1',[p.id]))[0].rev)).toBe(Number(p.rev)+2);
      // Restore function through rollback, while keeping assertion failures real.
      throw new Error('rollback sentinel');
    }).catch(error=>{expect(error.message).toBe('rollback sentinel');});
  });
  for(const path of ['mirror','backup'] as const)for(const kind of ['string','empty attrs','empty props','missing editor','missing v','extra keys','missing ids'] as const)test(`M2 ${path} canonicalises ${kind} before patch/identity checks`,async()=>{
    const d=makeDoc('text'),p=await store.upsertPage({data:snap(d)});d.destroy();
    const input=JSON.parse(JSON.stringify(p.data));const b=input.blockdoc.blocks[0];
    if(kind==='string')b.text='text';
    if(kind==='empty attrs')b.text[0].a={};
    if(kind==='empty props')b.props={};
    if(kind==='missing editor')delete input.editor;
    if(kind==='missing v')delete input.blockdoc.v;
    if(kind==='extra keys'){b.unknown='ignored';input.blockdoc.extra='ignored';}
    if(kind==='missing ids')delete b.id;
    let current=p;
    for(let n=0;n<3;n++){
      const lastRev=current.rev;
      if(path==='mirror')current=(await store.importBookPage({...current,data:input},'9999')).page!;
      else{await store.importBundle({mode:'overwrite',pages:[{...current,data:input}],databases:[]});current=(await store.getPage(p.id))!;}
      if(n>0)expect(current.rev).toBe(lastRev);
      expect(current.contentEpoch).toBe(p.contentEpoch);
      if(kind!=='missing ids'&&kind!=='extra keys')expect(current.rev).toBe(p.rev);
      if(kind==='extra keys')expect((current.data.blockdoc as {blocks:Record<string,unknown>[]}).blocks[0].unknown).toBe('ignored');
      const blocks=(current.data.blockdoc as {blocks:{id:string}[]}).blocks;
      expect(blocks.every(b=>!!b.id)).toBe(true);expect(new Set(blocks.map(b=>b.id)).size).toBe(blocks.length);
      expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe('text');
    }
  });
  test('M2 duplicate import identities are repaired in the binary and stable across retries',async()=>{
    const d=makeDoc('text'),p=await store.upsertPage({data:snap(d)});d.destroy();
    const input=JSON.parse(JSON.stringify(p.data));input.blockdoc.blocks.push({...input.blockdoc.blocks[0]});
    let firstRev:number|undefined;
    for(let i=0;i<3;i++){
      const saved=(await store.importBookPage({...p,data:input},'9999')).page!;
      if(i)expect(saved.rev).toBe(firstRev);else firstRev=saved.rev;
      expect(saved.contentEpoch).toBe(p.contentEpoch);
      const reload=new Y.Doc();Y.applyUpdate(reload,Uint8Array.from(atob((saved.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
      const ids=reload.getArray<Y.Map<unknown>>('blocks').toArray().map(b=>b.get('id'));
      expect(ids.every(id=>typeof id==='string'&&id.length>0)).toBe(true);expect(new Set(ids).size).toBe(2);reload.destroy();
    }
  });
  test('M2 reordered physical table JSON with its binary island is an identical import',async()=>{
    const {create,operations,encodeSnapshot}=await import('@book.dev/ui/verification');
    const table=create(0);operations.rowMove(table);
    try{
      const p=await store.upsertPage({data:{...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeSnapshot(table)}});
      const input=JSON.parse(JSON.stringify(p.data));input.blockdoc.blocks.find((b:{type:string})=>b.type==='table').children.reverse();
      const mirrored=(await store.importBookPage({...p,data:input},'9999')).page!;
      expect(mirrored.rev).toBe(p.rev);expect(mirrored.contentEpoch).toBe(p.contentEpoch);
      await store.importBundle({mode:'overwrite',pages:[{...p,data:input}],databases:[]});
      expect((await new PageStore(db).getPage(p.id))!.rev).toBe(p.rev);
    }finally{table.destroy();}
  });
  test('M5c a genuinely new peer client is not a retired lineage and does not force a version',async()=>{
    const retired=makeDoc('retired',51),replacement=makeDoc('replacement',52),peer=new Y.Doc();
    try{
      const p=await store.upsertPage({data:snap(retired)});
      const replaced=await store.upsertPage({...p,data:snap(replacement)},undefined,{captureMode:'force'});
      Y.applyUpdate(peer,Uint8Array.from(atob((replaced.data.blockdoc as {update:string}).update),c=>c.charCodeAt(0)));
      peer.clientID=53;(peer.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'PEER ');
      await store.upsertPage({...replaced,data:snap(peer),expectedRev:replaced.rev});
      const versions=await store.listPageVersions(p.id);expect(versions).toHaveLength(1);
      expect(snapshotText((await store.getPageVersion(p.id,versions[0].id))!.data)).toBe('retired');
      expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe('PEER replacement');
    }finally{retired.destroy();replacement.destroy();peer.destroy();}
  });
  test('KNOWN VIOLATION C5-ERASED-COLLISION retained-prefix client-id collision on an unfenced writer gets ordinary coalescing',async()=>{
    const stored=makeDoc('retained'),foreign=makeDoc('foreign!');
    (foreign.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).delete(0,8);
    try{
      const p=await store.upsertPage({data:snap(stored)});
      await store.upsertPage({...p,data:snap(foreign)});
      expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe('');
      expect(await db.query('SELECT id FROM page_versions WHERE page_id=$1 AND protected_until IS NOT NULL',[p.id])).toHaveLength(0);
    }finally{stored.destroy();foreign.destroy();}
  });
  test.each([false,true].flatMap(revisionAware=>[false,true].map(prefix=>({revisionAware,prefix}))))('M4 entirely erased capture is protected; retained-prefix collision coalesces, marker=$revisionAware prefix=$prefix',async ({revisionAware,prefix})=>{
    const stored=makeDoc('retained'),unrelated=makeDoc('foreign!');if(prefix)(unrelated.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).delete(0,8);else unrelated.getArray('blocks').delete(0,1);
    try{
      const p=await store.upsertPage({data:snap(stored)});
      const empty=await store.upsertPage({...p,data:snap(unrelated),revisionAware});
      expect(snapshotText(empty.data)).toBe('');
      const versions=await db.query<{data:typeof p.data;protected_until:unknown}>('SELECT data,protected_until FROM page_versions WHERE page_id=$1',[p.id]);
      const boundary=versions.find(v=>v.protected_until&&snapshotText(v.data)==='retained');
      if(prefix) { expect(boundary).toBeUndefined(); return; }
      expect(boundary).toBeDefined();
      await store.upsertPage({...empty,data:boundary!.data},undefined,{restore:true});
      expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe('retained');
    }finally{stored.destroy();unrelated.destroy();}
  });
}
