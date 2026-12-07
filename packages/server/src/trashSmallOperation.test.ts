import {smallOperation,smallOperations} from './testUtils/trashSmall';
import {expect, test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
for(const shape of ['empty trash','many databases'] as const) test(`${shape}: small operation avoids a workspace-wide walk`,async()=>{
  const db=await PgliteDb.create('memory://');
  try {
    const store=new PageStore(db);await store.migrate();
    if(shape==='empty trash') await db.query('INSERT INTO pages(id) SELECT gen_random_uuid() FROM generate_series(1,100000)');
    else await db.query('WITH hosts AS (INSERT INTO pages(id) SELECT gen_random_uuid() FROM generate_series(1,20000) RETURNING id) INSERT INTO databases(id,page_id) SELECT gen_random_uuid(),id FROM hosts');
    await db.query('ANALYZE pages');await db.query('ANALYZE databases');
    const samples:number[]=[];
    for(let trial=0;trial<3;trial++){
      const [page]=await db.query<{id:string}>('INSERT INTO pages(id) VALUES(gen_random_uuid()) RETURNING id');
      const start=performance.now();
      if(shape==='empty trash')expect(await store.listTrash()).toEqual([]);
      else expect(await store.deletePage(page.id)).toBe(true);
      samples.push(performance.now()-start);
      await db.query('DELETE FROM pages WHERE id=$1',[page.id]);
    }
    const ms=Math.min(...samples);
    process.stdout.write(`SMALL ${shape}: ${ms.toFixed(2)}ms (minimum of three)\n`);
    // Loaded measurements: 7.34ms empty (CI), 19.15ms many databases (local).
    // Keep at least 1.5x headroom instead of relying on a quiet rerun.
    expect(ms).toBeLessThan(shape === 'empty trash' ? 15 : 40);
  }finally{await db.close();}
},30000);
for(const operation of smallOperations) test(`100k live pages: ${operation} only visits its closure`,async()=>{
  const db=await PgliteDb.create('memory://');
  try{await new PageStore(db).migrate();await smallOperation(db,operation);}finally{await db.close();}
},60000);
