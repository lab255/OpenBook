import {importTrashRace} from './testUtils/trashImportRace';
import {afterAll, beforeAll, test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {trashRaceWriters, trashWriteRace, boundaryRaceWriters, boundaryTrashRace, purgeRestoreRace, bulkPurgeTrashRace} from './testUtils/trashedPageRace';
let db: PgliteDb;
beforeAll(async () => { db = await PgliteDb.create('memory://'); await new PageStore(db).migrate(); });
afterAll(async () => { await db.close(); });
for (const kind of trashRaceWriters) {
  for (const trashFirst of [true, false]) {
    test(`A11 PGlite concurrent trash/${kind}, trash launched first=${trashFirst}`, async () => {
      await trashWriteRace(db, db, kind, trashFirst);
    });
  }
}

for (const kind of boundaryRaceWriters) {
  for (const trashFirst of [true, false]) {
    test(`R1-R3 PGlite ${kind}, trash first=${trashFirst}`, () => boundaryTrashRace(db, db, kind, trashFirst));
  }
}

for (const purgeFirst of [true, false]) {
  test(`W1 purge/restore concurrent, purge first=${purgeFirst}`, () => purgeRestoreRace(db, db, purgeFirst));
}

for (const purgeFirst of [true, false]) {
  test(`Z3 whole-root purge/restore concurrent, purge first=${purgeFirst}`, () => purgeRestoreRace(db, db, purgeFirst, true));
}

for (const first of [true, false]) {
  for (const restoreRoot of [true, false]) {
    test(`bulk purge/restore root=${restoreRoot}, purge first=${first}`, async () => {

      await purgeRestoreRace(db, db, first, restoreRoot, true);
    });
  }
  test(`bulk purge/trash, trash first=${first}`, async () => {

    await bulkPurgeTrashRace(db, db, first);
  });
}

for(const kind of ['page','database'] as const)for(const first of [true,false])test(`import ${kind}/trash concurrent, trash first=${first}`,()=>importTrashRace(db,db,kind,first));
