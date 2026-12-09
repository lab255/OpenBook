import {expect,vi} from 'vitest';
import * as Y from 'yjs';
import {localPrincipal,type PageSnapshot} from '@book.dev/sdk';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {createApp} from '../app';
import {docToBlocksJSON,encodeServerBlockDoc,ServerAuthoritativePersister} from '../collabPersist';
import * as current from '../collabPersist';
import * as main from './mainCollabPersist';

export function upgradeDoc():Y.Doc {
  const doc=new Y.Doc();doc.clientID=1;
  const rows=new Y.Array<Y.Map<unknown>>();
  for(const [id,ord] of [['header','z'],['body','a']]) {
    const cell=new Y.Map<unknown>([['id',`${id}-cell`],['type','cell'],['text',new Y.Text(id)],['props',new Y.Map([['col','c0']])]]);
    const children=new Y.Array<Y.Map<unknown>>();children.push([cell]);
    rows.push([new Y.Map<unknown>([['id',id],['type','row'],['props',new Y.Map([['ord',ord]])],['children',children]])]);
  }
  doc.getArray('blocks').push([new Y.Map<unknown>([['id','table'],['type','table'],['props',new Y.Map([['col:c0','a']])],['children',rows]]),new Y.Map<unknown>([['id','p'],['type','paragraph'],['text',new Y.Text('before')]])]);
  return doc;
}

export async function projectionUpgrade(db:Db, path:'apply'|'checkpoint',edit:'none'|'paragraph'|'table'):Promise<void> {
  const store=new PageStore(db),doc=upgradeDoc();
  // Legitimate snapshot actually emitted by main, not a fabricated canvas state.
  const data={editor:'blocks',blockdoc:main.encodeServerBlockDoc(doc)} as unknown as PageSnapshot;
  const page=await store.upsertPage({name:'upgrade',data});
  // Fix the clock/verified author for deterministic assertions (no wall-clock gate).
  const oldTime='2000-01-01T00:00:00.000Z';
  await db.query('UPDATE pages SET updated_at=$2, data=data || $3::jsonb WHERE id=$1',[page.id,oldTime,JSON.stringify({mtimes:[['table',oldTime],['p',oldTime]],authors:[['table','original'],['p','original']],blockdoc:data.blockdoc})]);
  const before=(await store.getPage(page.id))!;
  expect((before.data.blockdoc as ReturnType<typeof encodeServerBlockDoc>).blocks[0].children![0].id).toBe('header');
  const vector=Y.encodeStateVector(doc);
  if(edit==='paragraph')(doc.getArray<Y.Map<unknown>>('blocks').get(1).get('text') as Y.Text).insert(0,'new ');
  if(edit==='table')(((doc.getArray<Y.Map<unknown>>('blocks').get(0).get('children') as Y.Array<Y.Map<unknown>>).get(0).get('children') as Y.Array<Y.Map<unknown>>).get(0).get('text') as Y.Text).insert(0,'new ');
  if(path==='apply') {
    const response=await createApp(store).request(`/api/pages/${page.id}/updates/apply`,{method:'POST',headers:{'Content-Type':'application/json','X-OpenBook-Client':'1'},body:JSON.stringify({update:Buffer.from(Y.encodeStateAsUpdate(doc,vector)).toString('base64'),clientId:1})});
    expect(response.status).toBe(204);
  } else await store.saveServerDoc(page.id,encodeServerBlockDoc(doc),new Map([[edit==='table'?'table':'p','editor']]));
  const after=(await store.getPage(page.id))!;
  const mtimes=new Map(after.data.mtimes),authors=new Map(after.data.authors);
  expect(mtimes.get('table')).toEqual(edit==='table'?expect.not.stringContaining('2000-'):oldTime);
  expect(authors.get('table')).toBe(edit==='table'?(path==='checkpoint'?'editor':undefined): 'original');
  expect(mtimes.get('p')).toEqual(edit==='paragraph'?expect.not.stringContaining('2000-'):oldTime);
  const versions=await db.query<{count:number}>('SELECT count(*)::int AS count FROM page_versions WHERE page_id=$1',[page.id]);
  expect(versions[0].count).toBe(edit==='none'?0:1);
  if(edit==='none')expect(after.updatedAt).toBe(before.updatedAt);
  else expect(after.updatedAt).not.toBe(before.updatedAt);
  const saved=after.data.blockdoc as ReturnType<typeof encodeServerBlockDoc>;
  expect(saved.blocks[0].children!.map(row=>row.id)).toEqual(['body','header']);
  const fresh=new Y.Doc();Y.applyUpdate(fresh,Buffer.from(saved.update,'base64'));expect(docToBlocksJSON(fresh)).toEqual(saved.blocks);fresh.destroy();doc.destroy();
}

export async function canvasServerProcessing(db:Db,kind:'empty'|'constant'|'variable'|'shape'):Promise<void> {
  const store=new PageStore(db),base=new Y.Doc();
  const shapes=new Y.Map<unknown>();
  if(kind!=='empty')shapes.set('s',new Y.Map<unknown>(kind==='shape'?[['kind','rect'],['x',1],['y',2],['w',3],['h',4]]:[['kind','stroke'],['pressureMode',kind],['points',Y.Array.from(kind==='variable'?[1,2,128]:[1,2])]]));
  base.getArray('blocks').push([new Y.Map<unknown>([['id','canvas'],['type','canvas'],['props',new Y.Map([['shapes',shapes]])]])]);
  const encoded=encodeServerBlockDoc(base),page=await store.upsertPage({name:`canvas-${kind}`,data:{editor:'blocks',blockdoc:encoded} as unknown as PageSnapshot});
  const old=new main.ServerAuthoritativePersister({loadBase:async()=>Buffer.from(encoded.update,'base64'),saveDoc:async()=>null});
  try {
    await expect(old.ingest(page.id,Y.encodeStateAsUpdate(base),'author')).rejects.toThrow(/Maximum call stack size exceeded/);
    // With opt-in persistence and a retained canonical canvas, the snapshot
    // write commits before main's merge finalizer fails as well.
    let wrote=false;
    await expect(old.withSnapshotWriteFence(page.id,async()=>{
      await store.upsertPage({id:page.id,name:page.name,data:page.data});wrote=true;
    },{intent:'merge',snapshotUpdate:Buffer.from(encoded.update,'base64'),subject:'author'})).rejects.toThrow(/Maximum call stack size exceeded/);
    expect(wrote).toBe(true);
  } finally {await old.close();}
  // Run the real route with main's extracted projection/encode implementation.
  const mutant=vi.spyOn(current,'encodeServerBlockDoc').mockImplementation(main.encodeServerBlockDoc);
  const errors=vi.spyOn(console,'error').mockImplementation(()=>{});
  const changed=new Y.Doc();Y.applyUpdate(changed,Y.encodeStateAsUpdate(base));
  (changed.getArray<Y.Map<unknown>>('blocks').get(0).get('props') as Y.Map<unknown>).set('width',313);
  try {
    // Send an actual change: Card R can skip encoding an already-covered capture.
    // The old projector must still fail when the write requires projection.
    const oldResponse=await createApp(store).request(`/api/pages/${page.id}/updates/apply`,{method:'POST',headers:{'Content-Type':'application/json','X-OpenBook-Client':'1'},body:JSON.stringify({update:Buffer.from(Y.encodeStateAsUpdate(changed)).toString('base64'),clientId:changed.clientID})});
    expect(oldResponse.status).toBe(500);
    expect(errors.mock.calls.flat().some(error=>error instanceof RangeError&&error.message.includes('Maximum call stack'))).toBe(true);
  } finally {mutant.mockRestore();errors.mockRestore();changed.destroy();}
  const persister=new ServerAuthoritativePersister({loadBase:async()=>Buffer.from(encoded.update,'base64'),saveDoc:(id,b,authors)=>store.saveServerDoc(id,b,authors),debounceMs:60_000});
  const peer=new Y.Doc();Y.applyUpdate(peer,Y.encodeStateAsUpdate(base));
  (peer.getArray<Y.Map<unknown>>('blocks').get(0).get('props') as Y.Map<unknown>).set('width',500);
  try {await persister.ingest(page.id,Y.encodeStateAsUpdate(peer),'author');await persister.flushAll();} finally {await persister.close();}
  const response=await createApp(store).request(`/api/pages/${page.id}/updates/apply`,{method:'POST',headers:{'Content-Type':'application/json','X-OpenBook-Client':'1'},body:JSON.stringify({update:Buffer.from(Y.encodeStateAsUpdate(peer)).toString('base64'),clientId:peer.clientID})});
  expect(response.status).toBe(204);
  const saved=(await store.getPage(page.id))!.data.blockdoc as ReturnType<typeof encodeServerBlockDoc>;
  const fresh=new Y.Doc();Y.applyUpdate(fresh,Buffer.from(saved.update,'base64'));expect(docToBlocksJSON(fresh)).toEqual(saved.blocks);
  fresh.destroy();peer.destroy();base.destroy();
}

/** Both operations are in flight; hold the first row lock until the other
 * transaction has been dispatched. Exercise both serialization orders on PG
 * and the PGlite mutex, then reload only durable bytes. */
export async function concurrentProjectionUpgrade(db:Db,reverse:boolean):Promise<void> {
  const seed=new PageStore(db),doc=upgradeDoc();
  const page=await seed.upsertPage({name:'concurrent upgrade',data:{editor:'blocks',blockdoc:main.encodeServerBlockDoc(doc)} as unknown as PageSnapshot});
  await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify({...page.data,blockdoc:main.encodeServerBlockDoc(doc)})]);
  const before=(await seed.getPage(page.id))!;
  const vector=Y.encodeStateVector(doc),noop=Y.encodeStateAsUpdate(doc,vector);
  (doc.getArray<Y.Map<unknown>>('blocks').get(1).get('text') as Y.Text).insert(0,'concurrent ');
  const edit=Y.encodeStateAsUpdate(doc,vector);
  let locked!:()=>void,release!:()=>void,dispatched!:()=>void;
  const atLock=new Promise<void>(r=>locked=r),gate=new Promise<void>(r=>release=r),second=new Promise<void>(r=>dispatched=r);
  let begins=0,held=false;
  const controlled:Db={query:(sql,args)=>{if(held)dispatched();return db.query(sql,args);},close:async()=>{},begin:(fn,opts)=>{
    if(++begins===2)dispatched();
    return db.begin(tx=>fn({query:async <T>(sql:string,args?:unknown[])=>{
      const rows=await tx.query<T>(sql,args);
      if(!held&&sql.includes('FOR UPDATE')){held=true;locked();await gate;}
      return rows;
    },begin:(nested,options)=>tx.begin(nested,options),close:async()=>{}}),opts);
  }};
  const store=new PageStore(controlled),author=localPrincipal();
  const order=reverse?[edit,noop]:[noop,edit];
  const first=store.applyPageUpdate(page.id,order[0],author);
  await atLock;
  const other=store.applyPageUpdate(page.id,order[1],author);
  await second;release();await Promise.all([first,other]);
  const after=(await seed.getPage(page.id))!;
  expect(new Map(after.data.mtimes).get('table')).toBe(new Map(before.data.mtimes).get('table'));
  expect(new Map(after.data.authors).get('table')).toBe(new Map(before.data.authors).get('table'));
  expect((await db.query<{count:number}>('SELECT count(*)::int AS count FROM page_versions WHERE page_id=$1',[page.id]))[0].count).toBe(1);
  const saved=after.data.blockdoc as ReturnType<typeof encodeServerBlockDoc>,fresh=new Y.Doc();
  Y.applyUpdate(fresh,Buffer.from(saved.update,'base64'));expect(docToBlocksJSON(fresh)).toEqual(saved.blocks);
  expect(saved.blocks[1].text![0].t).toBe('concurrent before');
  fresh.destroy();doc.destroy();
}

export async function projectionRefreshEffects(db:Db):Promise<void> {
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {BookMirror}=await import('../mirror');
  const {PageHub}=await import('../hub');
  const store=new PageStore(db),doc=upgradeDoc(),data={editor:'blocks',blockdoc:main.encodeServerBlockDoc(doc)} as unknown as PageSnapshot;
  const page=await store.upsertPage({name:'mirror upgrade',data});
  await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify({...page.data,blockdoc:data.blockdoc})]);
  const dir=await mkdtemp(join(tmpdir(),'ob-projection-'));
  const mirror=await BookMirror.create({store,dir,watch:false,writeDebounceMs:60_000});
  const writes=vi.spyOn(mirror as unknown as {atomicWrite(path:string,content:string):Promise<void>},'atomicWrite');
  const invalidated=vi.fn(),hub=new PageHub();
  const unsub=hub.subscribeLive(event=>{if(event.type==='page')mirror.enqueueWrite(event.page.id);});
  const app=createApp(store,{invalidateIndex:invalidated} as unknown as import('../ai/service').AiService,hub);
  const apply=()=>app.request(`/api/pages/${page.id}/updates/apply`,{method:'POST',headers:{'Content-Type':'application/json','X-OpenBook-Client':'1'},body:JSON.stringify({update:Buffer.from(Y.encodeStateAsUpdate(doc,Y.encodeStateVector(doc))).toString('base64'),clientId:doc.clientID})});
  try {
    expect((await apply()).status).toBe(204);await mirror.flush();
    expect(writes.mock.calls.filter(([path])=>path.endsWith('.html'))).toHaveLength(1);
    expect(invalidated).toHaveBeenCalledTimes(1);
    writes.mockClear();
    expect((await apply()).status).toBe(204);await mirror.flush();
    expect(writes.mock.calls.filter(([path])=>path.endsWith('.html'))).toHaveLength(0);
    // Standing W2-PUBLISH contract: every route call invalidates, including a
    // genuine no-op. The silent store refresh itself emits no notification.
    expect(invalidated).toHaveBeenCalledTimes(2);
  } finally {unsub();writes.mockRestore();await mirror.close();await rm(dir,{recursive:true,force:true});doc.destroy();}
}
