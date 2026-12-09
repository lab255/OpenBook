import {expect} from 'vitest';
import type {Db} from '../dbCore';
import {PageStore} from '../store';

/** Independent fresh databases, actual archived main tree, identical large data. */
export async function revisionPayloadCost(make:()=>Promise<{db:Db;destroy:()=>Promise<void>}>,backend:string) {
  const {PageStore:MainStore}=await import('virtual:revision-main-store');
  for(const bytes of [20_000,200_000])for(const [variant,Store] of [['main',MainStore],['head',PageStore]] as const){
    const fixture=await make(),db=fixture.db;
    try{
      await db.query('DROP SCHEMA public CASCADE');await db.query('CREATE SCHEMA public');
      const store=new Store(db);await store.migrate();
      const [{id:host}]=await db.query<{id:string}>('INSERT INTO pages (id) VALUES (gen_random_uuid()) RETURNING id');
      const [{id:database}]=await db.query<{id:string}>('INSERT INTO databases (id,page_id) VALUES (gen_random_uuid(),$1) RETURNING id',[host]);
      const data=JSON.stringify({editorjs:{blocks:[{type:'paragraph',data:{text:'payload '.repeat(Math.ceil(bytes/8)).slice(0,bytes)}}]},values:[],names:[]});
      await db.query('INSERT INTO pages (id,database_id,data) SELECT gen_random_uuid(),$1,$2::jsonb FROM generate_series(1,2000)',[database,data]);
      const samples:{trash:number;restore:number}[]=[];
      for(let n=0;n<4;n++){
        const at=performance.now();await store.deletePage(host);const trashed=performance.now();await store.restorePage(host);const restored=performance.now();
        if(n)samples.push({trash:trashed-at,restore:restored-trashed});
      }
      expect((await db.query<{count:number}>('SELECT count(*)::int AS count FROM pages WHERE database_id=$1 AND deleted_at IS NULL',[database]))[0].count).toBe(2000);
      process.stdout.write(JSON.stringify({probe:'revision realistic payload metadata',backend,variant,rows:2000,payloadBytes:bytes,warmups:1,samples,meanMs:{trash:samples.reduce((n,s)=>n+s.trash,0)/3,restore:samples.reduce((n,s)=>n+s.restore,0)/3}})+'\n');
    }finally{await fixture.destroy();}
  }
}
