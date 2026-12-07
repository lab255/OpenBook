import {assertDrivenPageScans, retentionProbePlan, sparseRetention} from './testUtils/trashSparse';
import {expect,test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {dependencyTransaction, dependentChildren} from './pageDependencies';
for(const depth of [200,2000])test(`110k-page sparse retention, depth ${depth}`,async()=>{
  const db=await PgliteDb.create('memory://');
  try{await new PageStore(db).migrate();await sparseRetention(db,depth);}finally{await db.close();}
},120000);
test('nested dependency transactions inherit the planner policy',async()=>{
  const db=await PgliteDb.create('memory://');
  try{await new PageStore(db).migrate();await dependencyTransaction(db,tx=>tx.begin(async nested=>{
    await nested.query(`WITH a AS (SELECT id FROM pages) SELECT p.id FROM a ${dependentChildren('a')}`);
    expect(await nested.query('SHOW enable_seqscan')).toEqual([{enable_seqscan:'off'}]);
  }));}finally{await db.close();}
});

test('plan guard rejects full index scans as well as sequential scans inside recursion', () => {
  for (const type of ['Seq Scan', 'Index Scan']) {
    const scan = {'Node Type': type, 'Relation Name': 'pages', 'Actual Loops': 200};
    expect(() => assertDrivenPageScans({'Node Type': 'Recursive Union', Plans: [{}, scan]})).toThrow();
    expect(() => assertDrivenPageScans({'Node Type': 'Nested Loop', Plans: [{}, scan]})).toThrow();
  }
});

test('retention admission uses deleted-at index without ANALYZE', async () => {
  const db = await PgliteDb.create('memory://');
  try {
    await new PageStore(db).migrate();
    await retentionProbePlan(db);
  } finally {await db.close();}
});
