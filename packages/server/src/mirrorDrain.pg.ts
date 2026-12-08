import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, test} from 'vitest';
import {externalPgUrl, provisionPostgres} from './ledgerFixtureSeed';
import {PageStore} from './store';
import {drainActions, drainRace, failureRace, joinBudgetRace, type RaceFixture} from './testUtils/mirrorDrain';

const url = externalPgUrl();
test('mirror drain races require Postgres in CI', () => {
  if (process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1') expect(url).not.toBeNull();
});
async function fixture(run: (f: RaceFixture) => Promise<void>) {
  const pg = await provisionPostgres(url!, 'ob_cwd11_');
  const dir = await mkdtemp(join(tmpdir(), 'mirror-drain-pg-'));
  try {
    const [writerDb] = await pg.participants(1);
    await run({store: new PageStore(pg.db), writer: new PageStore(writerDb), dir,
      reload: async () => {
        const [fresh] = await pg.participants(1);
        return new PageStore(fresh);
      }});
  } finally {
    await pg.destroy();
    await rm(dir, {recursive: true, force: true});
  }
}
describe.skipIf(url === null)('M3-drain with independent Postgres sessions', () => {
  for (const explicitFirst of [false, true]) {
    test(`D1 explicit flush exposes backed-off budget failure, explicitFirst=${explicitFirst}`, () =>
      fixture(f => joinBudgetRace(f, {explicitFirst})), 120_000);
  }

  for (const writerFirst of [false, true]) {
    for (const action of drainActions) {
      test(`${action}, writerFirst=${writerFirst}, fresh connection and file boot`, () =>
        fixture(f => drainRace(f, {writerFirst, action})), 120_000);
    }
    test(`F3 final shutdown retry succeeds before boot, writerFirst=${writerFirst}`, () =>
      fixture(f => failureRace(f, {writerFirst, shutdown: true, recoverOnClose: true})), 120_000);
    for (const shutdown of [false, true]) {
      test(`failed write, shutdown=${shutdown}, writerFirst=${writerFirst}`, () =>
        fixture(f => failureRace(f, {writerFirst, shutdown})), 120_000);
    }
  }
});
