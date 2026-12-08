import {afterAll,beforeAll,test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {projectionPersistence} from './testUtils/projectionPersistence';
let db:PgliteDb;
beforeAll(async()=>{db=await PgliteDb.create('memory://');await new PageStore(db).migrate();});
afterAll(async()=>{await db.close();});
for(const reverse of [false,true])test(`projection checkpoint PGlite concurrent ingest reverse=${reverse}`,()=>projectionPersistence(db,reverse));
