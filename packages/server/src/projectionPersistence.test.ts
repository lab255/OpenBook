import {projectionUpgrade,canvasServerProcessing,concurrentProjectionUpgrade,projectionRefreshEffects} from './testUtils/projectionUpgrade';
import {afterAll,beforeAll,test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {projectionPersistence} from './testUtils/projectionPersistence';
let db:PgliteDb;
beforeAll(async()=>{db=await PgliteDb.create('memory://');await new PageStore(db).migrate();});
afterAll(async()=>{await db.close();});
for(const reverse of [false,true])test(`projection checkpoint PGlite concurrent ingest reverse=${reverse}`,()=>projectionPersistence(db,reverse));

for(const path of ['apply','checkpoint'] as const)for(const edit of ['none','paragraph','table'] as const)test(`upgrade ${path} ${edit}`,()=>projectionUpgrade(db,path,edit));
for(const kind of ['empty','constant','variable','shape'] as const)test(`canvas server processing ${kind}`,()=>canvasServerProcessing(db,kind));

for(const reverse of [false,true])test(`concurrent upgrade reverse=${reverse}`,()=>concurrentProjectionUpgrade(db,reverse));

test('projection refresh rewrites mirror once; existing route invalidation remains',()=>projectionRefreshEffects(db));
