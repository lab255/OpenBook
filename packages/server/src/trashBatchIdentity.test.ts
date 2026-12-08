import {afterEach, beforeEach, test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {forcedTrashRace, legacyBatchIdentity} from './testUtils/trashBatchIdentity';
let db: PgliteDb;
beforeEach(async () => {db = await PgliteDb.create('memory://'); await new PageStore(db).migrate();});
afterEach(async () => {await db.close();});
test('W4 legacy connected equal-stamp groups migrate once and reload independently', () => legacyBatchIdentity(db));
for (const childFirst of [false, true]) for (const database of [false, true]) {
  test(`W4 forced equal-stamp concurrent deletes childFirst=${childFirst} database=${database}`, () => forcedTrashRace(db, [db, db], childFirst, database));
}

test('W4 main/head differential: 24 seeds × 24 serial lifecycle operations with distinct clocks', async () => {
  const {expect} = await import('vitest');
  const {execFileSync} = await import('node:child_process');
  const {emptyPageSnapshot} = await import('@book.dev/sdk');
  const {moveMainRef} = await import('./testUtils/moveCycle');
  const predicate = 'WHERE p.deleted_at = (SELECT deleted_at FROM pages WHERE id = $2)';
  expect(execFileSync('git', ['show', `${moveMainRef}:packages/server/src/store.ts`], {encoding: 'utf8'})).toContain(predicate);
  const main = await PgliteDb.create('memory://');
  let tick = 0;
  const decorate = (inner: import('./dbCore').Db, baseline: boolean): import('./dbCore').Db => ({
    query: (sql, params) => {
      // Main's exact membership predicate; the extra stored UUID has no other
      // lifecycle effect. Serial executions make the added restore lock inert.
      if (baseline) sql = sql.replace(/WHERE p\.trash_batch_id =[\s\S]*?\n {4}\) SELECT id FROM subtree/, `${predicate}\n    ) SELECT id FROM subtree`);
      sql = sql.replace('deleted_at = now()', `deleted_at = '2001-01-01'::timestamptz + interval '${tick} seconds'`);
      return inner.query(sql, params);
    },
    begin: (fn, options) => inner.begin(tx => fn(decorate(tx, baseline)), options), close: () => inner.close(),
  });
  const stores = [new PageStore(decorate(main, true)), new PageStore(decorate(db, false))];
  try {
    await stores[0].migrate();
    const ids = Array.from({length: 6}, (_, i) => `20000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    for (let seed = 1; seed <= 24; seed++) {
      for (const inner of [main, db]) await inner.query('DELETE FROM pages');
      for (const store of stores) for (let i = 0; i < ids.length; i++) await store.upsertPage({id: ids[i], parentId: i % 3 ? ids[i - 1] : null, data: emptyPageSnapshot()});
      let random = seed;
      for (let step = 0; step < 24; step++) {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        const id = ids[random % ids.length], op = (random >>> 8) % 3;
        tick++;
        const outcome = async (store: PageStore) => {
          try {return Boolean(await (op === 0 ? store.deletePage(id) : op === 1 ? store.restorePage(id) : store.purgePage(id)));}
          catch (error) {return (error as {code?: string}).code ?? String(error);}
        };
        expect(await outcome(stores[1])).toEqual(await outcome(stores[0]));
        const rows = (inner: import('./dbCore').Db) => inner.query('SELECT id, parent_id, deleted_at FROM pages ORDER BY id');
        expect(await rows(db)).toEqual(await rows(main));
      }
      expect((await new PageStore(db).listPages()).map(p => p.id).sort()).toEqual((await new PageStore(main).listPages()).map(p => p.id).sort());
    }
  } finally {await main.close();}
}, 60000);

for (const database of [false, true]) test(`F2 rollback to extracted main and roll forward, database=${database}`, async () => {
  const {rollbackTrash} = await import('./testUtils/rollbackTrash');
  await rollbackTrash(db, database);
});
