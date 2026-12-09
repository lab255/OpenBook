import {expect,test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';

/** Actual pinned main and current store/migrations, identical dependent rows.
 * Non-gating timings; trashScale's independent fixed ceilings remain unchanged. */
test('revision bulk restore/migration cost against extracted main (2k/10k/30k)',async()=>{
  const {PageStore:MainStore}=await import('virtual:revision-main-store');
  for(const size of [2000,10000,30000])for(const [variant,Store] of [['main',MainStore],['head',PageStore]] as const) {
    const db=await PgliteDb.create('memory://'),store=new Store(db);
    try {
      await store.migrate();
      await db.query('INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1,3000)');
      await db.query(`WITH hosts AS (INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1,150) RETURNING id)
        INSERT INTO databases (id,page_id) SELECT gen_random_uuid(),id FROM hosts`);
      await db.query('INSERT INTO pages (id,database_id) SELECT gen_random_uuid(),id FROM databases CROSS JOIN generate_series(1,2)');
      const [{id:host}]=await db.query<{id:string}>('INSERT INTO pages (id) VALUES (gen_random_uuid()) RETURNING id');
      const [{id:database}]=await db.query<{id:string}>('INSERT INTO databases (id,page_id) VALUES (gen_random_uuid(),$1) RETURNING id',[host]);
      await db.query('INSERT INTO pages (id,database_id) SELECT gen_random_uuid(),$1 FROM generate_series(1,$2)',[database,size]);
      for(const operation of ['restore','migration'] as const) {
        const samples:number[]=[];
        for(let run=0;run<4;run++) {
          await db.query('UPDATE pages SET deleted_at=NULL WHERE id=$1 OR database_id=$2',[host,database]);
          await db.query(`UPDATE pages SET deleted_at=now() WHERE id=$1${operation==='restore'?' OR database_id=$2':''}`,operation==='restore'?[host,database]:[host]);
          if(operation==='migration')await db.query('DELETE FROM _migrations WHERE name=\'0031_trash_dependency_batches\'');
          await db.query('ANALYZE pages');await db.query('ANALYZE databases');
          const at=performance.now();
          if(operation==='restore')await store.restorePage(host);else await store.migrate();
          const elapsed=performance.now()-at;if(run>0)samples.push(elapsed);
          const [{live}]=await db.query<{live:number}>('SELECT count(*)::int AS live FROM pages WHERE database_id=$1 AND deleted_at IS NULL',[database]);
          expect(live).toBe(operation==='restore'?size:0);
        }
        process.stdout.write(JSON.stringify({probe:'revision bulk scale (non-gating)',variant,size,operation,warmups:1,samples,meanMs:samples.reduce((a,b)=>a+b,0)/samples.length})+'\n');
      }
    } finally {await db.close();}
  }
},240000);

test('metadata payload cost: 2,000 pages with 20 KB and 200 KB on full main/head',async()=>{
  const {revisionPayloadCost}=await import('./testUtils/revisionPayloadCost');
  await revisionPayloadCost(async()=>{const db=await PgliteDb.create('memory://');return {db,destroy:()=>db.close()};},'PGlite');
},240000);
