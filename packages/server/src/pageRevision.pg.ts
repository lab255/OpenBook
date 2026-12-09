import {registerRound7Tests} from './testUtils/pageRevisionRound7';
import {registerRound4Tests} from './testUtils/pageRevisionRound4';
import {registerRestoreLineageTests} from './testUtils/pageRestoreLineage';
import {registerRound3RevisionTests} from './testUtils/pageRevisionRound3';
import {registerRound2RevisionTests} from './testUtils/pageRevisionRound2';
import {keyedJsonFuzz, projectionUnionFuzz, movedSubtreeParity, priorJsonSeedRace, legacyJsonFirstBinaryRace} from './testUtils/pageRevisionReviewScenarios';
import {describe, expect, test} from 'vitest';
import {externalPgUrl, provisionPostgres} from './ledgerFixtureSeed';
import {jsonCasRace, mirrorCheckpointRace, revisionCost, revisionFuzz} from './testUtils/pageRevisionScenarios';
import {PageStore} from './store';
import {emptyPageSnapshot} from '@book.dev/sdk';
const url = externalPgUrl();
test('page revision PG is configured when required', () => {
  if (process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1') expect(url).not.toBeNull();
});
test.skipIf(!url)('Postgres revisions serialize concurrent commits, union deletes, and measure large-page cost', async () => {
  const fixture = await provisionPostgres(url!, 'ob_cwd11_');
  try {
    const store = new PageStore(fixture.db);
    const page = await store.upsertPage({name: 'concurrent', data: emptyPageSnapshot()});
    const participants = await fixture.participants(4);
    const writes = await Promise.all(participants.map((db, i) => new PageStore(db).upsertPage({...page, name: `writer${i}`})));
    expect(writes.map(p => p.rev).sort()).toEqual([2, 3, 4, 5]);
    expect((await store.getPage(page.id))?.rev).toBe(5);
    await legacyJsonFirstBinaryRace(fixture.db, participants.slice(0,2));
    await priorJsonSeedRace(fixture.db, participants.slice(0,2));
    await mirrorCheckpointRace(fixture.db, participants.slice(0, 2));
    await jsonCasRace(fixture.db, participants.slice(0, 2));
    await revisionFuzz(fixture.db, process.env.OPENBOOK_VERIFY_LARGE ? 300 : 30, participants.slice(0, 2));
    await keyedJsonFuzz(fixture.db, process.env.OPENBOOK_VERIFY_LARGE ? 256 : 32, participants.slice(0, 2));
    await projectionUnionFuzz(fixture.db, process.env.OPENBOOK_VERIFY_LARGE ? 100 : 12, participants.slice(0, 2));
    await movedSubtreeParity(fixture.db);
    await revisionCost(fixture.db);
  } finally { await fixture.destroy(); }
}, 90_000);

test.skipIf(!url)('Postgres bulk revision writes and set-based purge watermarks',async()=>{
  const fixture=await provisionPostgres(url!, 'ob_cwd11_');
  try {const {verifyBulkRevisionWatermarks}=await import('./testUtils/revisionWatermarks');await verifyBulkRevisionWatermarks(fixture.db);}
  finally {await fixture.destroy();}
});

// The same mixed-version, history, identity and import reload cases run on
// real Postgres with independent connections as well as embedded PGlite.
describe.skipIf(!url)('round-two revision compatibility',()=>{
  registerRound2RevisionTests(async()=>{
    const fixture=await provisionPostgres(url!,'ob_cwd11_');
    return {...fixture,actors:await fixture.participants(2)};
  });
});

describe.skipIf(!url)('round-three history identity and replacement reloads',()=>{
  registerRound3RevisionTests(()=>provisionPostgres(url!,'ob_cwd11_'));
});


test.skipIf(!url)('Postgres concurrent cold migration runners serialize ledger and DDL',async()=>{
  const fixture=await provisionPostgres(url!,'ob_cwd11_');
  try {
    // This isolated scratch database is intentionally returned to a cold boot.
    await fixture.db.query('DROP SCHEMA public CASCADE');await fixture.db.query('CREATE SCHEMA public');
    const actors=await fixture.participants(2);
    const results=await Promise.allSettled(actors.map(db=>new PageStore(db).migrate()));
    expect(results.map(r=>r.status)).toEqual(['fulfilled','fulfilled']);
    const ledger=await fixture.db.query<{name:string}>('SELECT name FROM _migrations');
    expect(new Set(ledger.map(row=>row.name)).size).toBe(ledger.length);
  }finally{await fixture.destroy();}
});

describe.skipIf(!url)('restore/import edits the current lineage',()=>{
  registerRestoreLineageTests(async()=>{
    const fixture=await provisionPostgres(url!,'ob_cwd11_');
    return {...fixture,actors:await fixture.participants(2)};
  });
});

describe.skipIf(!url)('round-four Unicode, imports and metadata boundaries',()=>{
  registerRound4Tests(()=>provisionPostgres(url!,'ob_cwd11_'));
});
test.skipIf(!url)('Postgres realistic payload metadata cost against full main',async()=>{
  const {revisionPayloadCost}=await import('./testUtils/revisionPayloadCost');
  await revisionPayloadCost(()=>provisionPostgres(url!,'ob_cwd11_'),'Postgres');
},240000);

describe.skipIf(!url)('round-seven history and corruption',()=>{
  registerRound7Tests(()=>provisionPostgres(url!,'ob_cwd11_'));
});
