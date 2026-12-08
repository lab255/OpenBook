import {test} from 'vitest';
import {PgliteDb} from './db';
import {verifyBulkRevisionWatermarks} from './testUtils/revisionWatermarks';

test('bulk page updates avoid auxiliary writes; purge/reuse remains monotonic',async()=>{
  const db=await PgliteDb.create('memory://');
  try {await verifyBulkRevisionWatermarks(db);} finally {await db.close();}
});
