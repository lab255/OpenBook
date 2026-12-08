import * as Y from 'yjs';
import {emptyPageSnapshot, snapshotText} from '@book.dev/sdk';
import {expect} from 'vitest';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
import {encodeServerBlockDoc} from '../collabPersist';
import {revisionDoc} from './pageRevisionScenarios';

type Meter = Record<'decode'|'history'|'merge'|'encode'|'projection'|'sql', number>;
const globalMeter = globalThis as typeof globalThis & {__revisionCost?: Meter};
function timedDb(db: Db): Db {
  return {
    close: () => db.close(),
    async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      const start = performance.now();
      try {return await db.query<T>(sql, params);} finally {if (globalMeter.__revisionCost) globalMeter.__revisionCost.sql += performance.now() - start;}
    },
    async begin<T>(fn: (tx: Db) => Promise<T>, options?: import('../dbCore').TransactionOptions): Promise<T> {
      const start = performance.now(); let body = 0;
      try {return await db.begin(async tx => {const at = performance.now(); try {return await fn(timedDb(tx));} finally {body += performance.now() - at;}}, options);}
      finally {if (globalMeter.__revisionCost) globalMeter.__revisionCost.sql += performance.now() - start - body;}
    },
  };
}

/** Non-gating, one whole stale save per sample. Main actually overwrites the edit. */
export async function revisionCostComparison(backend: string, provision: () => Promise<{db: Db; destroy(): Promise<void>}>) {
  const {PageStore: MainStore} = await import('virtual:revision-main-store');
  const {PageStore: ReviewedStore} = await import('virtual:revision-reviewed-store');
  for (const blocks of [50, 200, 1000, 5000]) for (const [variant, Store] of [['main', MainStore], ['reviewed-f57ee2ac', ReviewedStore], ['head', PageStore]] as const) {
    const fixture = await provision(), store = new Store(timedDb(fixture.db));
    await store.migrate();
    const doc = revisionDoc(blocks, 10_000_001);
    const historyPairs = blocks === 5000 ? 1000 : 25;
    const snap = () => ({...emptyPageSnapshot(), editor: 'blocks', blockdoc: encodeServerBlockDoc(doc)});
    const stale = snap(), text = doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
    for (let i = 0; i < historyPairs; i++) {text.insert(0, `history-${i}`);text.delete(0, 1);}
    const latest = snap(), rows: Array<Meter & {total: number; other: number}> = [];
    try {
      for (let i = 0; i < 9; i++) {
        const page = await store.upsertPage({data: stale});
        await store.upsertPage({...page, data: latest, expectedRev: page.rev});
        const meter: Meter = {decode: 0, history: 0, merge: 0, encode: 0, projection: 0, sql: 0}; globalMeter.__revisionCost = meter;
        const start = performance.now();
        let saved;
        try {saved = await store.upsertPage({...page, data: stale, expectedRev: page.rev});}
        finally {globalMeter.__revisionCost = undefined;}
        const total = performance.now() - start;
        if (i >= 2) rows.push({...meter, total, other: total - Object.values(meter).reduce((a, b) => a + b, 0)});
        expect(snapshotText(saved.data)).toBe(snapshotText(variant === 'main' ? stale : latest));
      }
      const means = Object.fromEntries(Object.keys(rows[0]).map(key => [key, rows.reduce((sum, row) => sum + row[key as keyof typeof row], 0) / rows.length]));
      process.stdout.write(JSON.stringify({probe: 'revision cost breakdown (non-gating)', backend, variant, blocks, historyEdits: historyPairs * 2, warmups: 2, samples: rows.length, meanMs: means}) + '\n');
    } finally {globalMeter.__revisionCost = undefined;doc.destroy();await fixture.destroy();}
  }
  // Version restore now patches the live lineage. Measure that actual entry
  // point against main too; ordinary-save timings above remain separate.
  for(const [variant,Store] of [['main',MainStore],['head',PageStore]] as const) {
    const fixture=await provision(),store=new Store(timedDb(fixture.db));await store.migrate();
    const doc=revisionDoc(5000,10_000_001),stale={...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeServerBlockDoc(doc)};
    const text=doc.getArray<Y.Map<unknown>>('blocks').get(0).get('text') as Y.Text;
    for(let i=0;i<1000;i++){text.insert(0,`history-${i}`);text.delete(0,1);}
    const latest={...emptyPageSnapshot(),editor:'blocks',blockdoc:encodeServerBlockDoc(doc)};
    const rows:Array<Meter & {total:number;other:number}>=[];let restoredBytes=0;
    try {
      for(let i=0;i<9;i++) {
        const page=await store.upsertPage({data:stale});await store.upsertPage({...page,data:latest,expectedRev:page.rev});
        const meter:Meter={decode:0,history:0,merge:0,encode:0,projection:0,sql:0};globalMeter.__revisionCost=meter;
        const start=performance.now();let restored;
        try{restored=await store.upsertPage({...page,data:stale},undefined,{captureMode:'force',restore:true});}
        finally{globalMeter.__revisionCost=undefined;}
        const total=performance.now()-start;
        if(i>=2)rows.push({...meter,total,other:total-Object.values(meter).reduce((a,b)=>a+b,0)});
        expect(snapshotText(restored.data)).toBe(snapshotText(stale));
        restoredBytes=Buffer.from((restored.data.blockdoc as {update:string}).update,'base64').length;
      }
      const meanMs=Object.fromEntries(Object.keys(rows[0]).map(key=>[key,rows.reduce((sum,row)=>sum+row[key as keyof typeof row],0)/rows.length]));
      process.stdout.write(JSON.stringify({probe:'revision restore cost (non-gating)',backend,variant,blocks:5000,warmups:2,samples:rows.length,meanMs,
        versionBytes:Buffer.from(stale.blockdoc.update,'base64').length,currentBytes:Buffer.from(latest.blockdoc.update,'base64').length,restoredBytes})+'\n');
    }finally{globalMeter.__revisionCost=undefined;doc.destroy();await fixture.destroy();}
  }

}
