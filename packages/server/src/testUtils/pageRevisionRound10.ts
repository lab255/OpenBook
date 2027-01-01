import {beforeAll,afterAll,test,expect} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot,snapshotText,guestPrincipal,type PageSnapshot} from '@book.dev/sdk';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
import {encodeServerBlockDoc} from '../collabPersist';

export function registerRound10Tests(make:()=>Promise<{db:Db;destroy:()=>Promise<void>}>) {
  let db:Db,fixture:Awaited<ReturnType<typeof make>>;
  beforeAll(async()=>{fixture=await make();db=fixture.db;await new PageStore(db).migrate();});
  afterAll(async()=>fixture.destroy());
  const shapes=[{name:'object',blocks:{a:1}},{name:'string',blocks:'str'},{name:'number',blocks:5},{name:'null',blocks:null}];
  test.each(shapes)('R10-N3 creation preserves non-array $name blocks as main',async({blocks})=>{
    const {PageStore:MainStore}=await import('virtual:revision-main-store');
    const data:PageSnapshot={...emptyPageSnapshot(),editor:'blocks',blockdoc:{v:1,blocks}};
    for(const Store of [MainStore,PageStore]){
      const page=await new Store(db).upsertPage({data});
      expect((page.data.blockdoc as {blocks:unknown}).blocks).toEqual(blocks);
      expect(((await new Store(db).getPage(page.id))!.data.blockdoc as {blocks:unknown}).blocks).toEqual(blocks);
    }
  });
  const writers=['binary-rev','binary-old','binary-marker','replace','http-replace','serverDoc','apply','http-apply','json','json-nonarray','http-json-nonarray','mirror'] as const;
  test.each(shapes.flatMap(shape=>[false,true].flatMap(binary=>writers.map(writer=>({...shape,binary,writer})))))('R10-N4 non-corrupt $name blocks binary=$binary via $writer matches main acceptance',async({blocks,binary,writer})=>{
    const {PageStore:MainStore}=await import('virtual:revision-main-store');
    const {createApp}=await import('../app');
    for(const [variant,Store] of [['main',MainStore],['head',PageStore]] as const){
      const store=new Store(db),doc=new Y.Doc();doc.clientID=31;
      // The app asks for the store on behalf of whoever it is. The earlier one doesn't know devices.
      if(!('as' in store))Object.assign(store,{as:()=>store});
      const node=new Y.Map<unknown>();node.set('id','p');node.set('type','paragraph');node.set('text',new Y.Text('base'));doc.getArray('blocks').push([node]);
      const snapshot=()=>({...emptyPageSnapshot(),editor:'blocks' as const,blockdoc:encodeServerBlockDoc(doc)});
      let page=await store.upsertPage({data:snapshot()});
      const prior={...page.data,blockdoc:{v:1,blocks,...(binary?{update:encodeServerBlockDoc(doc).update}:{})}};
      await db.query('UPDATE pages SET data=$2::jsonb WHERE id=$1',[page.id,JSON.stringify(prior)]);page=(await store.getPage(page.id))!;
      (node.get('text') as Y.Text).insert(0,'TYPING ');
      const data=snapshot(),update=Y.encodeStateAsUpdate(doc);doc.destroy();
      const malformed={...data,blockdoc:{v:1,blocks}};
      let stale=false;
      if(writer==='serverDoc')await store.saveServerDoc(page.id,data.blockdoc,new Map(),page.rev);
      else if(writer==='apply'){const result=await store.applyPageUpdate(page.id,update,guestPrincipal());stale=result==='stale';expect(stale).toBe(!binary);}
      else if(writer==='http-apply'){
        const response=await createApp(store).request(`/api/pages/${page.id}/updates/apply`,{method:'POST',headers:{'Content-Type':'application/json','X-OpenBook-Client':'1'},body:JSON.stringify({update:Buffer.from(update).toString('base64'),clientId:31})});
        expect(response.status,variant).toBe(binary?204:409);stale=!binary;
      } else if(writer==='http-replace'||writer==='http-json-nonarray'){
        const response=await createApp(store).request(`/api/pages/${page.id}`,{method:'PUT',headers:{'Content-Type':'application/json','X-OpenBook-Client':'1'},body:JSON.stringify({data:writer==='http-replace'?data:malformed,expectedRev:page.rev,replace:writer==='http-replace'})});
        expect(response.status,variant).toBe(200);
      } else if(writer==='mirror')await store.importBookPage({...page,data},'9999');
      else await store.upsertPage({...page,data:writer==='json-nonarray'?malformed:writer==='json'?{...data,blockdoc:{...data.blockdoc,update:undefined}}:data,
        expectedRev:writer==='binary-old'||writer==='binary-marker'?undefined:page.rev,revisionAware:writer==='binary-marker',replace:writer==='replace'});
      const durable=(await new Store(db).getPage(page.id))!;
      if(stale||writer.includes('nonarray'))expect((durable.data.blockdoc as {blocks:unknown}).blocks,variant).toEqual(blocks);
      else {
        expect(snapshotText(durable.data),variant).toContain('TYPING');
        const encoded=(durable.data.blockdoc as {update?:string}).update;
        if(encoded){const reload=new Y.Doc();try{Y.applyUpdate(reload,Buffer.from(encoded,'base64'));expect(snapshotText({...durable.data,blockdoc:encodeServerBlockDoc(reload)}),variant).toContain('TYPING');}finally{reload.destroy();}}
      }
    }
  });
}
