import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {drainActions, drainRace, failureRace, type RaceFixture} from './testUtils/mirrorDrain';

async function fixture(run: (f: RaceFixture) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'mirror-drain-'));
  let db = await PgliteDb.create(join(dir, 'db'));
  let store = new PageStore(db);
  await store.migrate();
  try {
    await run({store, writer: new PageStore(db), dir: join(dir, 'book'), reload: async () => {
      await store.close();
      db = await PgliteDb.create(join(dir, 'db'));
      store = new PageStore(db);
      return store;
    }});
  } finally {
    await store.close();
    await rm(dir, {recursive: true, force: true});
  }
}
for (const writerFirst of [false, true]) {
  for (const action of drainActions) {
    test(`M3-drain ${action}, three re-enqueues, writerFirst=${writerFirst}, persisted boot`, () =>
      fixture(f => drainRace(f, {writerFirst, action})), 60_000);
  }
  for (const shutdown of [false, true]) {
    test(`M3-drain failed write retained, shutdown=${shutdown}, writerFirst=${writerFirst}`, () =>
      fixture(f => failureRace(f, {writerFirst, shutdown})), 60_000);
  }
  test(`M3 differential: main loses only the in-flight order, writerFirst=${writerFirst}`, () =>
    fixture(f => drainRace(f, {writerFirst, action: 'write', legacy: true})), 60_000);
}
