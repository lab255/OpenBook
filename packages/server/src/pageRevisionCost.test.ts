import {test} from 'vitest';
import {PgliteDb} from './db';
import {revisionCostComparison} from './testUtils/revisionCostComparison';
test('non-gating main/head cost breakdown for one 5000-block stale save',async()=>{
  await revisionCostComparison('PGlite',async()=>{const db=await PgliteDb.create('memory://');return {db,destroy:()=>db.close()};});
},120_000);
