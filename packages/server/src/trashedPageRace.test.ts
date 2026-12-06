import {afterAll, beforeAll, test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {trashRaceWriters, trashWriteRace} from './testUtils/trashedPageRace';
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
