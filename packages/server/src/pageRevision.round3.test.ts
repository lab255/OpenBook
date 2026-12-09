import {expect,test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {registerRound3RevisionTests} from './testUtils/pageRevisionRound3';
registerRound3RevisionTests(async()=>{
  const db=await PgliteDb.create('memory://');await new PageStore(db).migrate();
  return {db,destroy:()=>db.close()};
});
test('R3.6d concurrent cold migration runners serialize their pending DDL',async()=>{
  const cold=await PgliteDb.create('memory://');
  try {
    const results=await Promise.allSettled([new PageStore(cold).migrate(),new PageStore(cold).migrate()]);
    expect(results.map(r=>r.status)).toEqual(['fulfilled','fulfilled']);
    const names=await cold.query<{name:string}>('SELECT name FROM _migrations');
    expect(new Set(names.map(n=>n.name)).size).toBe(names.length);
  }finally{await cold.close();}
});

