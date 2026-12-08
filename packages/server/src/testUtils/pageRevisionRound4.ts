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
      expect(snapshotText(snap(reload))).toBe('unchanged');expect(repaired.contentEpoch).toBeGreaterThan(current.contentEpoch!);
    }finally{reload.destroy();}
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
      if(kind!=='missing ids')expect(current.rev).toBe(p.rev);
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
  test.each([false,true].flatMap(revisionAware=>[false,true].map(prefix=>({revisionAware,prefix}))))('M4 erased-only deletion captures exact protected preimage, marker=$revisionAware prefix=$prefix',async ({revisionAware,prefix})=>{
    const stored=makeDoc('retained'),unrelated=makeDoc('foreign!');if(prefix)(unrelated.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).delete(0,8);else unrelated.getArray('blocks').delete(0,1);
    try{
      const p=await store.upsertPage({data:snap(stored)});
      const empty=await store.upsertPage({...p,data:snap(unrelated),revisionAware});
      expect(snapshotText(empty.data)).toBe('');
      const versions=await db.query<{data:typeof p.data;protected_until:unknown}>('SELECT data,protected_until FROM page_versions WHERE page_id=$1',[p.id]);
      const boundary=versions.find(v=>v.protected_until&&snapshotText(v.data)==='retained');
      expect(boundary).toBeDefined();
      await store.upsertPage({...empty,data:boundary!.data},undefined,{restore:true});
      expect(snapshotText((await new PageStore(db).getPage(p.id))!.data)).toBe('retained');
    }finally{stored.destroy();unrelated.destroy();}
  });
}
