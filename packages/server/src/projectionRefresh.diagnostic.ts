import {test,expect} from 'vitest';
import {performance} from 'node:perf_hooks';
import * as Y from 'yjs';
import type {PageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {createApp} from './app';
import {encodeServerBlockDoc} from './collabPersist';
import {refreshProjection} from './projectionRefresh';
import {refreshProjection as ungated} from './testUtils/ungatedProjectionRefresh';
import {largeProjectionPage} from './testUtils/projectionRefreshCorpus';

const median=(times:number[])=>times.sort((a,b)=>a-b)[Math.floor(times.length/2)];
test('informational interleaved 5000-block / 50x5 table: real snapshot PUT and durable apply',async()=>{
  const mainPath=new URL('./store.ts',import.meta.url).pathname+'?refresh-bench-main';
  const oldPath=new URL('./store.ts',import.meta.url).pathname+'?refresh-bench-21';
  const main=await import(mainPath),old=await import(oldPath);
  expect(main.projectionBenchmarkRevision).toBe(process.env.OPENBOOK_REFRESH_MAIN??'a99c1acb');
  expect(old.projectionBenchmarkRevision).toBe('21ccd2c5');
  const Main=main.PageStore as typeof PageStore,Old=old.PageStore as typeof PageStore;
  const db=await PgliteDb.create('memory://'),store=new PageStore(db),doc=largeProjectionPage();
  await store.migrate();
  const data={editor:'blocks',blockdoc:encodeServerBlockDoc(doc)} as unknown as PageSnapshot;
  const page=await store.upsertPage({name:'projection cost',data});
  const variants=[{revision:process.env.OPENBOOK_REFRESH_MAIN??'a99c1acb',app:createApp(new Main(db)),refresh:undefined},
    {revision:'21ccd2c5',app:createApp(new Old(db)),refresh:ungated},{revision:'head',app:createApp(store),refresh:refreshProjection}];
  const headers={'Content-Type':'application/json','X-OpenBook-Client':'1'};
  const samples=Number(process.env.OPENBOOK_REFRESH_BENCH_SAMPLES??30);
  const times=variants.map(()=>({refreshMs:[] as number[],putMs:[] as number[],applyMs:[] as number[]}));
  try {
    for(const route of ['refresh','put','apply'] as const)for(let i=0;i<samples+6;i++)for(let j=0;j<variants.length;j++) {
      const index=(i+j)%variants.length,variant=variants[index];let elapsed:number;
      if(route==='refresh') {
        if(!variant.refresh)continue;
        const start=performance.now();const result=variant.refresh(data);elapsed=performance.now()-start;
        expect(result).toBe(data);
      } else {
        const vector=Y.encodeStateVector(doc);
        (doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text).insert(0,'x');
        const body=route==='put'?JSON.stringify({name:page.name,data:{...data,blockdoc:encodeServerBlockDoc(doc)}}):JSON.stringify({clientId:doc.clientID,update:Buffer.from(Y.encodeStateAsUpdate(doc,vector)).toString('base64')});
        const start=performance.now();
        const res=await variant.app.request(`/api/pages/${page.id}${route==='apply'?'/updates/apply':''}`,{method:route==='put'?'PUT':'POST',headers,body});
        elapsed=performance.now()-start;expect(res.status).toBe(route==='put'?200:204);
      }
      if(i>=6)times[index][`${route}Ms`].push(elapsed);
    }
    const results=variants.map((variant,i)=>({revision:variant.revision,...Object.fromEntries(Object.entries(times[i]).map(([key,values])=>[key,values.length?median(values):null]))}));
    process.stdout.write(`PROJECTION_REFRESH_BENCH ${JSON.stringify({nodes:5000,rows:50,columns:5,samples,results})}\n`);
  } finally {doc.destroy();await db.close();}
});
