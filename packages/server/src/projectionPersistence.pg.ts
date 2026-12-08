import {afterEach,beforeEach,describe,expect,test} from 'vitest';
import {externalPgUrl,provisionPostgres,type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {projectionPersistence} from './testUtils/projectionPersistence';
const url=externalPgUrl();
test('projection Postgres configured when required',()=>{if(process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG==='1')expect(url).not.toBeNull();});
describe.skipIf(url===null)('projection checkpoint Postgres',()=>{
  let fixture:ProvisionedPostgresDb;
  beforeEach(async()=>{fixture=await provisionPostgres(url!,'ob_cwd11_');});
  afterEach(async()=>{await fixture?.destroy();});
  for(const reverse of [false,true])test(`concurrent ingest reverse=${reverse}`,()=>projectionPersistence(fixture.db,reverse));
});
