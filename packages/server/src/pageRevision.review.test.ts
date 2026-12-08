declare global { const __OB_SAFE_EXPORT_VIEWER__: boolean; }
import {afterAll, beforeAll, expect, test} from 'vitest';
import * as Y from 'yjs';
import {canonicalJson, emptyPageSnapshot, snapshotText} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {racePageWrites} from './testUtils/pageRevisionScenarios';
import {createDoc, createSeededDoc, encodeSnapshot, findBlock, blockText, makeTable, tableMoveRow} from '../../ui/src/blockeditor/model';
import {seedJsonPage, rememberSnapshotRevision} from '../../ui/src/blockeditor/jsonSeed';
import {constructCanvasProps, projectCanvas} from '../../ui/src/blockeditor/canvas/schema';
import {registerPropsConstructor, registerPropsProjection} from '../../ui/src/blockeditor/model';
let db:PgliteDb,store:PageStore;
beforeAll(async()=>{db=await PgliteDb.create('memory://');store=new PageStore(db);await store.migrate();});
afterAll(async()=>{await db.close();});
const snap=(doc:Y.Doc)=>({...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeSnapshot(doc)});
const clone=(doc:Y.Doc)=>{const d=new Y.Doc();Y.applyUpdate(d,Y.encodeStateAsUpdate(doc));return d;};
const json=(data:ReturnType<typeof snap>)=>({...data,blockdoc:{...data.blockdoc,update:undefined}});

test('R1 canvas union projects nested shape state to plain JSON and reloads',async()=>{
  registerPropsConstructor('canvas',constructCanvasProps);const unregister=registerPropsProjection('canvas',projectCanvas);
  try{for(const [pressureMode,pointArity] of [['constant',2],['variable',3]] as const){
    const doc=createDoc([{id:'canvas',type:'canvas',props:{shapes:{stroke:{id:'stroke',kind:'stroke',pressureMode,pointArity,points:[1,2,3,4,5,6]}}}}]);
    try{const page=await store.upsertPage({data:snap(doc)});const loaded=(await new PageStore(db).getPage(page.id))!;
      expect(canonicalJson((loaded.data.blockdoc as ReturnType<typeof encodeSnapshot>).blocks)).toBe(canonicalJson(snap(doc).blockdoc.blocks));
    }finally{doc.destroy();}
  }}finally{unregister();}
});
test('R2 moved table rows preserve client projection through union and reload',async()=>{
  const doc=createSeededDoc([makeTable(2,2)]);try{
    const before=snap(doc);const table=before.blockdoc.blocks[0];const page=await store.upsertPage({data:before});
    tableMoveRow(doc,table.id,table.children![1].id,0);
    const moved=snap(doc);await store.upsertPage({...page,data:moved,expectedRev:page.rev});
    expect(canonicalJson(((await new PageStore(db).getPage(page.id))!.data.blockdoc as ReturnType<typeof encodeSnapshot>).blocks)).toBe(canonicalJson(moved.blockdoc.blocks));
  }finally{doc.destroy();}
});
test.each([0,1])('R3 JSON deletion preserves concurrently typed later block (first=%s)',async first=>{
  const base=createDoc(['a','b','c','d'].map(id=>({id,type:'paragraph',text:id}))),peer=clone(base);
  try{const initial=snap(base),page=await store.upsertPage({data:initial});
  blockText(findBlock(peer,'d')!.block)!.insert(1,' typed');
  const deletion=json(initial);deletion.blockdoc.blocks=deletion.blockdoc.blocks.filter(b=>b.id!=='a');
  const results=await racePageWrites([db,db],[{...page,data:deletion,expectedRev:page.rev},{...page,data:snap(peer),expectedRev:page.rev}],first);
  if(results[0].status==='rejected') {const fresh=(await store.getPage(page.id))!;const data=json(fresh.data as ReturnType<typeof snap>);data.blockdoc.blocks=data.blockdoc.blocks.filter(b=>b.id!=='a');await store.upsertPage({...fresh,data,expectedRev:fresh.rev});}
  const loaded=(await new PageStore(db).getPage(page.id))!;expect(snapshotText(loaded.data)).toContain('d typed');expect((loaded.data.blockdoc as ReturnType<typeof encodeSnapshot>).blocks.map(b=>b.id)).not.toContain('a');
  }finally{base.destroy();peer.destroy();}
});
test('R4 JSON-only agent append and first seeded binary PUT both survive reload',async()=>{
  const base=createDoc([{id:'a',type:'paragraph',text:'base'}]);try{
    const page=await store.upsertPage({data:json(snap(base))});const peer=await seedJsonPage(page.id,page.data,page.contentEpoch);
    try{blockText(findBlock(peer,'a')!.block)!.insert(4,' typed');
      const agent=json(snap(base));agent.blockdoc.blocks.push({id:'agent',type:'paragraph',text:[{t:'agent append'}]});
      const results=await racePageWrites([db,db],[{...page,data:agent,expectedRev:page.rev},{...page,data:snap(peer),expectedRev:page.rev}],0);
      expect(results.every(r=>r.status==='fulfilled')).toBe(true);
      const loaded=(await new PageStore(db).getPage(page.id))!;expect(snapshotText(loaded.data)).toContain('agent append');expect(snapshotText(loaded.data)).toContain('base typed');
    }finally{peer.destroy();}}finally{base.destroy();}
});
test('R7 metadata-only revision does not change JSON seed identity',async()=>{
  const data={...emptyPageSnapshot(),blockdoc:{blocks:[{id:'a',type:'paragraph',text:[{t:'base'}]}]}};
  const later=structuredClone(data);rememberSnapshotRevision(data,1);rememberSnapshotRevision(later,2);
  const a=await seedJsonPage('same-page',data),b=await seedJsonPage('same-page',later);
  try{expect(Y.encodeStateAsUpdate(a)).toEqual(Y.encodeStateAsUpdate(b));}finally{a.destroy();b.destroy();}
});
test('R6 revision-less foreign binary replaces compatibly and retains recoverable history',async()=>{
  const a=createDoc([{id:'a',type:'paragraph',text:'first'}]),b=createDoc([{id:'b',type:'paragraph',text:'second'}]);try{
    const page=await store.upsertPage({data:snap(a)});await expect(store.upsertPage({...page,data:snap(b)})).resolves.toBeDefined();
    const replaced=(await new PageStore(db).getPage(page.id))!;
    expect(snapshotText(replaced.data)).toBe('second');
    const versions=await store.listPageVersions(page.id);
    const captured=await Promise.all(versions.map(v=>store.getPageVersion(page.id,v.id)));
    const previous=captured.find(v=>v && snapshotText(v.data)==='first');expect(previous).toBeDefined();
    await store.upsertPage({...replaced,data:previous!.data},undefined,{captureMode:'force'});
    expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('first');
  }finally{a.destroy();b.destroy();}
});
test('R10 identical restore does not fence editors with a new epoch',async()=>{
  const doc=createDoc([{id:'a',type:'paragraph',text:'base'}]);try{
    const page=await store.upsertPage({data:snap(doc)});const restored=await store.upsertPage(page,undefined,{captureMode:'force'});
    expect(restored.contentEpoch).toBe(page.contentEpoch);expect(restored.rev).toBe(page.rev);
  }finally{doc.destroy();}
});
test('R10 purge and reuse id never rolls revision backwards',async()=>{
  const page=await store.upsertPage({data:emptyPageSnapshot()});await store.upsertPage({...page,name:'updated'});await store.deletePage(page.id);const [trashed]=await db.query<{rev:number}>('SELECT rev FROM pages WHERE id=$1',[page.id]);await store.purgePage(page.id);
  const recreated=await store.upsertPage({id:page.id,data:emptyPageSnapshot()});expect(recreated.rev).toBeGreaterThan(trashed.rev);
});

test('R10 strict revision policy is a persisted instance setting, default off', async () => {
  const doc=createDoc([{id:'a',type:'paragraph',text:'base'}]);
  try {
    const page=await store.upsertPage({data:snap(doc)});
    await store.updateInstanceConfig({requireJsonRevision:true});
    await expect(new PageStore(db).upsertPage({...page,data:json(snap(doc))})).rejects.toMatchObject({reason:'revision-required'});
    await expect(new PageStore(db).upsertPage({...page,data:snap(doc)})).rejects.toMatchObject({reason:'revision-required'});
    expect((await new PageStore(db).getPage(page.id))!.rev).toBe(page.rev);
  } finally {await store.updateInstanceConfig({requireJsonRevision:false});doc.destroy();}
});

test('R10 coverage fast path retains pending relay frames until their missing prefix arrives',async()=>{
  const base=createDoc([{id:'a',type:'paragraph',text:'base'}]),peer=clone(base),partial=clone(base),prefix=clone(base);
  try{
    const start=Y.encodeStateVector(peer);blockText(findBlock(peer,'a')!.block)!.insert(4,' first');
    const first=Y.encodeStateAsUpdate(peer,start),middle=Y.encodeStateVector(peer);
  blockText(findBlock(peer,'a')!.block)!.insert(10,' second');const second=Y.encodeStateAsUpdate(peer,middle);
  Y.applyUpdate(partial,second);Y.applyUpdate(prefix,first);
  const page=await store.upsertPage({data:snap(base)});
  await store.upsertPage({...page,data:snap(partial),expectedRev:page.rev});
  await store.upsertPage({...page,data:snap(prefix),expectedRev:page.rev});
  const loaded=(await new PageStore(db).getPage(page.id))!;
  expect(snapshotText(loaded.data)).toBe('base first second');
  }finally{for(const doc of [base,peer,partial,prefix])doc.destroy();}
});

test('R3 keyed JSON race corpus preserves every unaffected typed block in both commit orders',async()=>{
  const {keyedJsonFuzz}=await import('./testUtils/pageRevisionReviewScenarios');
  await keyedJsonFuzz(db,process.env.OPENBOOK_VERIFY_LARGE?256:32);
},90_000);

test('R1/R2 canvas pressure and moved table union corpus matches client projection and reload',async()=>{
  const {projectionUnionFuzz}=await import('./testUtils/pageRevisionReviewScenarios');
  await projectionUnionFuzz(db,process.env.OPENBOOK_VERIFY_LARGE?100:12);
},90_000);

test('KNOWN VIOLATION C5-JSON-MOVE typing inside a moved subtree follows client moveBlock loss exactly',async()=>{
  const {movedSubtreeParity}=await import('./testUtils/pageRevisionReviewScenarios');
  await movedSubtreeParity(db);
});

test('R3 JSON text diff does not split a shared UTF-16 surrogate prefix',async()=>{
  const doc=createDoc([{id:'a',type:'paragraph',text:'😀'}]);
  try {
    const page=await store.upsertPage({data:snap(doc)}),data=json(snap(doc));data.blockdoc.blocks[0].text=[{t:'😃'}];
    await store.upsertPage({...page,data,expectedRev:page.rev});
    expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('😃');
  } finally {doc.destroy();}
});


test('R10 restoring identical projected content from a different history preserves the live epoch', async()=>{
  const a=createDoc([{id:'a',type:'paragraph',text:'same'}]),b=createDoc([{id:'a',type:'paragraph',text:'same'}]);
  try {
    const page=await store.upsertPage({data:snap(a)});
    const restored=await store.upsertPage({...page,data:snap(b)},undefined,{captureMode:'force'});
    expect(restored.contentEpoch).toBe(page.contentEpoch);
    const peer=clone(a);try {
   blockText(findBlock(peer,'a')!.block)!.insert(4,' typed');
   await store.upsertPage({...page,data:snap(peer),expectedRev:page.rev});
   expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('same typed');
    } finally {peer.destroy();}
  } finally {a.destroy();b.destroy();}
});


test('R4 pre-upgrade JSON rows merge tool append with first binary save, both orders and reload',async()=>{
  const {priorJsonSeedRace}=await import('./testUtils/pageRevisionReviewScenarios');await priorJsonSeedRace(db);
});


test.each([0,1])('KNOWN VIOLATION C5-SEED-CONFLICT unsaved typing on an explicitly foreign aware history needs recovery (first=%s)',async first=>{
  const a=createDoc([{id:'a',type:'paragraph',text:'base'}]),b=createDoc([{id:'a',type:'paragraph',text:'base'}]);
  try {
    const page=await store.upsertPage({data:snap(a)});
    blockText(findBlock(a,'a')!.block)!.insert(4,' author A');blockText(findBlock(b,'a')!.block)!.insert(4,' author B');
    const outcomes=await racePageWrites([db,db],[a,b].map(doc=>({...page,data:snap(doc),expectedRev:page.rev})),first);
    expect(outcomes[0].status).toBe('fulfilled');expect(outcomes[1]).toMatchObject({status:'rejected',reason:{reason:'foreign-history'}});
    expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('base author A');
    expect(blockText(findBlock(b,'a')!.block)!.toString()).toBe('base author B');
  } finally {a.destroy();b.destroy();}
});

test('R4 JSON string text remains accepted by HTTP creation, patch and reload',async()=>{
  const {createApp}=await import('./app');
  const data={...emptyPageSnapshot(),editor:'blocks',blockdoc:{blocks:[{id:'a',type:'paragraph',text:'plain string'},{id:'g',type:'group',children:[{id:'nested',type:'heading',text:'nested string'}]}]}};
  const response=await createApp(store).request('/api/pages',{method:'POST',headers:{'Content-Type':'application/json','X-OpenBook-Client':'1'},body:JSON.stringify({data})});
  expect(response.status).toBe(201);
  const page=await response.json();
  expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toContain('plain string');
  data.blockdoc.blocks[0].text='changed string';
  await store.upsertPage({...page,data,expectedRev:page.rev});
  expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toContain('changed string');
});

test('R6 trusted apply route retains history epoch while a peer capture is in flight',async()=>{
  const {localPrincipal}=await import('@book.dev/sdk');
  const base=createDoc([{id:'a',type:'paragraph',text:'base'}]),peer=clone(base);
  try {
    const page=await store.upsertPage({data:snap(base)});
    blockText(findBlock(base,'a')!.block)!.insert(4,' applied');
    blockText(findBlock(peer,'a')!.block)!.insert(0,'peer ');
    const applied=await store.applyPageUpdate(page.id,Y.encodeStateAsUpdate(base),localPrincipal());
    expect(applied).toMatchObject({contentEpoch:page.contentEpoch});
    await store.upsertPage({...page,data:snap(peer),expectedRev:page.rev});
    expect(snapshotText((await new PageStore(db).getPage(page.id))!.data)).toBe('peer base applied');
  } finally {base.destroy();peer.destroy();}
});

test('KNOWN VIOLATION C5-SEED-CONFLICT R4 legacy EditorJS tool and first binary capture, both forced orders and reload',async()=>{
  const {legacyJsonFirstBinaryRace}=await import('./testUtils/pageRevisionReviewScenarios');await legacyJsonFirstBinaryRace(db);
});
