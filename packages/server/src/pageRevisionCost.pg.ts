import {test} from 'vitest';
import {externalPgUrl, provisionPostgres} from './ledgerFixtureSeed';
import {revisionCostComparison} from './testUtils/revisionCostComparison';
const url=externalPgUrl();
test.skipIf(!url)('non-gating Postgres main/head cost breakdown for 50/200/1000/5000-block stale saves',async()=>{
  await revisionCostComparison('Postgres',async()=>{
    const fixture=await provisionPostgres(url!,'ob_cwd11_');
    // Each comparison owns a fresh scratch database. Let its selected version
    // migrate from empty so main does not pay for head's revision trigger.
    await fixture.db.query('DROP SCHEMA public CASCADE');await fixture.db.query('CREATE SCHEMA public');
    return fixture;
  });
},120_000);
