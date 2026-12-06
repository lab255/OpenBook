import {expect, test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {dominatedCycles} from './testUtils/trashDominated';
import {dependencyTransaction, dependentChildren} from './pageDependencies';
for(const kind of ['parent','database'] as const) for(const size of [3000,10000]) test(`dominated ${kind}, ${size}, three delete cycles`,async()=>{
  const db=await PgliteDb.create('memory://');
  try {await new PageStore(db).migrate();await dominatedCycles(db,kind,size);} finally {await db.close();}
},120000);
test('planner policy restores after success, rollback and inside caller-owned transactions',async()=>{
  const db=await PgliteDb.create('memory://');
  try {
    await new PageStore(db).migrate();
    const sql=`WITH a AS (SELECT id FROM pages) SELECT p.id FROM a ${dependentChildren('a')}`;
    const before=await db.query('SHOW enable_seqscan');
    await db.begin(async outer=>{await dependencyTransaction(outer,tx=>tx.query(sql));expect(await outer.query('SHOW enable_seqscan')).toEqual(before);});
    await db.begin(async outer => {
      await outer.query('SET LOCAL jit = on');
      await dependencyTransaction(outer, async tx => {
        await tx.query(sql);
        expect(await tx.query('SHOW jit')).toEqual([{jit: 'off'}]);
      });
      expect(await outer.query('SHOW jit')).toEqual([{jit: 'on'}]);
    });
    await expect(dependencyTransaction(db,async tx=>{await tx.query(sql);throw new Error('rollback');})).rejects.toThrow('rollback');
    expect(await db.query('SHOW enable_seqscan')).toEqual(before);
  }finally{await db.close();}
});
for(const size of [3000,10000]) test(`retention of ${size} individual rows of a live host, three cycles`,async()=>{
  const db=await PgliteDb.create('memory://');
  try {
    const store=new PageStore(db);await store.migrate();
    const [host]=await db.query<{id:string}>('INSERT INTO pages(id) VALUES(gen_random_uuid()) RETURNING id');
    const [d]=await db.query<{id:string}>('INSERT INTO databases(id,page_id) VALUES(gen_random_uuid(),$1) RETURNING id',[host.id]);
    for(let cycle=1;cycle<=3;cycle++){
      const seed=()=>db.query('INSERT INTO pages(id,database_id,deleted_at) SELECT gen_random_uuid(),$1,now()-interval \'40 days\' FROM generate_series(1,$2)',[d.id,size]);
      await seed();if(cycle===1){await db.query('ANALYZE pages');await db.query('ANALYZE databases');}
      let start=performance.now();await db.query('DELETE FROM pages WHERE deleted_at IS NOT NULL');const main=performance.now()-start;
      await seed();start=performance.now();expect(await store.purgeExpired(30*86400000)).toBe(size);const ms=performance.now()-start;
      process.stdout.write(`ROW RETENTION ${JSON.stringify({size,cycle,main,ms})}\n`);
      expect(ms).toBeLessThan(main*5);
      expect(await store.getPage(host.id)).not.toBeNull();
    }
  }finally{await db.close();}
},120000);
