import {expect} from 'vitest';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
export function assertDrivenPageScans(value: unknown): void {
  const visit=(value:unknown,recursive=false):void=>{
    if(!value||typeof value!=='object')return;
    const node=value as Record<string,unknown>;
    if((recursive || Number(node['Actual Loops']) > 1)&&node['Relation Name']==='pages'&&String(node['Node Type']).includes('Scan')){
      const condition=String(node['Index Cond']??node['Recheck Cond']??'');
      expect(condition,JSON.stringify(node)).toMatch(/(?:\bid\b|parent_id|database_id).*=/);
    }
    const plans=node.Plans as unknown[]|undefined;
    if(node['Node Type']==='Recursive Union'&&plans){visit(plans[0]);visit(plans[1],true);return;}
    for(const [key,child]of Object.entries(node))if(key!=='JIT')visit(child,recursive);
  };
  visit(value);
}
export async function seedSparse(db:Db,depth:number):Promise<{host:string;leaf:string;database:string}> {
  await db.query('INSERT INTO pages(id) SELECT gen_random_uuid() FROM generate_series(1,100000)');
  const [host]=await db.query<{id:string}>('INSERT INTO pages(id) VALUES(gen_random_uuid()) RETURNING id');
  const [database]=await db.query<{id:string}>('INSERT INTO databases(id,page_id) VALUES(gen_random_uuid(),$1) RETURNING id',[host.id]);
  await db.query('INSERT INTO pages(id,database_id,deleted_at) SELECT gen_random_uuid(),$1,now() FROM generate_series(1,10000)',[database.id]);
  // Deterministic UUID chain, inserted in one statement with deferred FK checks.
  await db.query(`INSERT INTO pages(id,parent_id) SELECT md5('sparse-'||i)::uuid,
  CASE WHEN i=1 THEN NULL ELSE md5('sparse-'||(i-1))::uuid END FROM generate_series(1,$1) i`,[depth]);
  const [leaf]=await db.query<{id:string}>('SELECT md5(\'sparse-\'||$1::text)::uuid AS id',[depth]);
  await db.query('UPDATE pages SET deleted_at=now() WHERE id=$1',[leaf.id]);
  await db.query('ANALYZE pages');await db.query('ANALYZE databases');
  return {host:host.id,leaf:leaf.id,database:database.id};
}
export async function sparsePlans(db:Db):Promise<void>{
  const store=new PageStore(db);
  let sql='';let params:unknown[]|undefined;
  // Capture the production ancestor query, then inspect it under both policies.
  await db.begin(async tx=>{
    await (store as unknown as {trashCycleGroups(tx:Db):Promise<unknown>}).trashCycleGroups({
      query:async <T=Record<string,unknown>>(text:string,args?:unknown[])=>{sql=text;params=args;return tx.query<T>(text,args);},
      begin:tx.begin.bind(tx),close:async()=>{},
    });
  });
  for(const setting of ['on','off'])await db.begin(async tx=>{
    await tx.query('SELECT set_config(\'enable_seqscan\',$1,true),set_config(\'jit\',\'off\',true)',[setting]);
    const plan=await tx.query(`EXPLAIN (ANALYZE,FORMAT JSON) ${sql}`,params);
    assertDrivenPageScans(plan);
    process.stdout.write(`SPARSE PLAN enable_seqscan=${setting}: every recursive pages scan has a driving-key index condition\n`);
  });
}

export async function sparseRetention(db:Db,depth:number):Promise<void>{
  const fixture=await seedSparse(db,depth);const store=new PageStore(db);
  await sparsePlans(db);
  for(const expired of [false,true]){
    const reference:number[]=[];const current:number[]=[];
    for(let trial=0;trial<3;trial++){
      if(expired)await db.query('UPDATE pages SET deleted_at=now()-interval \'40 days\' WHERE database_id=$1',[fixture.database]);
      await db.query('ANALYZE pages');
      let start=performance.now();
      const removed=await db.query('DELETE FROM pages WHERE deleted_at<=now()-interval \'30 days\' RETURNING id');
      reference.push(performance.now()-start);expect(removed.length).toBe(expired?10000:0);
      if(expired)await db.query('INSERT INTO pages(id,database_id,deleted_at) SELECT gen_random_uuid(),$1,now()-interval \'40 days\' FROM generate_series(1,10000)',[fixture.database]);
      await db.query('ANALYZE pages');
      start=performance.now();expect(await store.purgeExpired(30*86400000)).toBe(expired?10000:0);current.push(performance.now()-start);
      if(expired)await db.query('INSERT INTO pages(id,database_id,deleted_at) SELECT gen_random_uuid(),$1,now() FROM generate_series(1,10000)',[fixture.database]);
      expect(await new PageStore(db).getPage(fixture.host)).not.toBeNull();
      expect(await new PageStore(db).getPage(fixture.leaf)).toBeNull();
    }
    const main=Math.min(...reference),ms=Math.min(...current),bound=expired?main*5:main*10+10;
    process.stdout.write(`SPARSE RETENTION ${JSON.stringify({depth,pages:110001+depth,expired,main,current:ms,bound,samples:current})}\n`);
    expect(ms).toBeLessThan(bound);
  }
}

export async function retentionProbePlan(db: Db): Promise<void> {
  await db.query('INSERT INTO pages(id) SELECT gen_random_uuid() FROM generate_series(1,120000)');
  let captured = '';
  const wrap = (connection: Db): Db => ({
    close: async () => {}, begin: fn => connection.begin(tx => fn(wrap(tx))),
    query: async (sql, params) => {if (sql.includes('LIMIT 1') && sql.includes('deleted_at <= now()')) captured = sql; return connection.query(sql, params);},
  });
  expect(await new PageStore(wrap(db)).purgeExpired(30 * 86400000)).toBe(0);
  expect(captured).not.toBe('');
  const plan = await db.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${captured}`, [30 * 86400000]);
  expect(JSON.stringify(plan)).toContain('pages_deleted_at_idx');
  expect(JSON.stringify(plan)).not.toContain('Seq Scan');
  process.stdout.write('Retention admission without ANALYZE: pages_deleted_at_idx, no sequential scan\n');
}
