import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {forcedTrashRace, legacyBatchIdentity} from './testUtils/trashBatchIdentity';
const url = externalPgUrl();
test('W4 PostgreSQL required in CI', () => {if (process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1') expect(url).not.toBeNull();});
describe.skipIf(!url)('W4 batch identity on Postgres', () => {
  let f: ProvisionedPostgresDb;
  beforeEach(async () => {f = await provisionPostgres(url!, 'ob_cwd11_');});
  afterEach(async () => {await f?.destroy();});
  for (const database of [false, true]) test(`F2 rollback to extracted main and roll forward, database=${database}`, async () => {
    const {rollbackTrash} = await import('./testUtils/rollbackTrash');
    await rollbackTrash(f.db, database);
  });
  test('legacy connected equal-stamp groups migrate once and reload independently', () => legacyBatchIdentity(f.db));
  for (const childFirst of [false, true]) for (const database of [false, true]) {
    test(`forced equal-stamp concurrent deletes childFirst=${childFirst} database=${database}`, async () => forcedTrashRace(f.db, await f.participants(2), childFirst, database, true));
  }
});
