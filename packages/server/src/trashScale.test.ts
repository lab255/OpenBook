import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {createApp} from './app';
import {CLIENT_HEADER} from '@book.dev/sdk';
import {runMigrations} from './migrations';
import {checkTrashPlan} from './testUtils/trashPlan';
const operations = ['trash', 'list', 'restore', 'purge', 'sweep', 'migration'] as const;
type Operation = typeof operations[number];

for (const [size, smallDatabases] of [[10000, 0], [2000, 150], [10000, 150], [30000, 150]] as const) {
  describe(`${size} rows, ${smallDatabases} small databases, 3000 plain pages`, () => {
    let db: PgliteDb;
    let store: PageStore;
    let host: string | undefined;
    let database: string;
    beforeAll(async () => {
      db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate();
      await db.query('INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1, 3000)');
      if (smallDatabases) {
        await db.query(`WITH hosts AS (INSERT INTO pages (id) SELECT gen_random_uuid() FROM generate_series(1, $1) RETURNING id)
          INSERT INTO databases (id, page_id) SELECT gen_random_uuid(), id FROM hosts`, [smallDatabases]);
        await db.query('INSERT INTO pages (id, database_id) SELECT gen_random_uuid(), d.id FROM databases d CROSS JOIN generate_series(1, 2)');
      }
    });
    afterAll(async () => {await db.close();});
    async function seed(operation: Operation, main: boolean) {
      if (host) await db.query('DELETE FROM pages WHERE id = $1', [host]);
      [{id: host}] = await db.query<{id: string}>('INSERT INTO pages (id) VALUES (gen_random_uuid()) RETURNING id');
      [{id: database}] = await db.query<{id: string}>(`INSERT INTO databases (id, page_id, schema) VALUES (gen_random_uuid(), $1,
        '{"properties":[],"views":[],"autoExpiry":{"enabled":true,"days":1,"basis":"created"}}') RETURNING id`, [host]);
      await db.query(`INSERT INTO pages (id, database_id, created_at)
        SELECT gen_random_uuid(), $1, '2000-01-01'::timestamptz FROM generate_series(1, $2)`, [database, size]);
      if (['list', 'restore', 'purge'].includes(operation)) {
        await db.query(`UPDATE pages SET deleted_at = now() WHERE id = $1${main ? '' : ' OR database_id = $2'}`, main ? [host] : [host, database]);
      }
      if (operation === 'migration') {
        await db.query('UPDATE pages SET deleted_at = now() WHERE id = $1', [host]);
        await db.query('DELETE FROM _migrations WHERE name = \'0031_trash_dependency_batches\'');
      }
      await db.query('ANALYZE pages'); await db.query('ANALYZE databases');
    }
    // Main's operation SQL on main-shaped trash (database rows were not stamped).
    // These are comparison measurements, never inputs to the fixed ceilings.
    async function mainSql(operation: Operation) {
      if (operation === 'trash') await db.query(`WITH RECURSIVE subtree AS (
        SELECT id FROM pages WHERE id = $1 UNION ALL SELECT p.id FROM pages p JOIN subtree s ON p.parent_id = s.id
      ) UPDATE pages SET deleted_at = now() WHERE id IN (SELECT id FROM subtree) AND deleted_at IS NULL RETURNING id`, [host]);
      if (operation === 'list') await db.query(`SELECT p.id, p.name, p.parent_id, p.deleted_at FROM pages p LEFT JOIN pages par ON par.id = p.parent_id
        WHERE p.deleted_at IS NOT NULL AND (p.parent_id IS NULL OR par.deleted_at IS NULL) ORDER BY p.deleted_at DESC`);
      if (operation === 'restore') await db.begin(async tx => {
        await tx.query('SELECT deleted_at FROM pages WHERE id = $1', [host]);
        await tx.query(`WITH RECURSIVE subtree AS (SELECT id FROM pages WHERE id = $1 UNION ALL
          SELECT p.id FROM pages p JOIN subtree s ON p.parent_id = s.id WHERE p.deleted_at = (SELECT deleted_at FROM pages WHERE id = $1))
          UPDATE pages SET deleted_at = NULL, updated_at = now() WHERE id IN (SELECT id FROM subtree)`, [host]);
      });
      if (operation === 'purge') await db.query('DELETE FROM pages WHERE id = $1 AND deleted_at IS NOT NULL RETURNING id', [host]);
      if (operation === 'sweep') await db.query('UPDATE pages SET deleted_at = now() WHERE database_id = $1 AND deleted_at IS NULL AND created_at <= now() - interval \'1 day\' RETURNING id', [database]);
    }
    // Linear equal-work reference: unlike main's host-only write, this touches
    // every dependent. No recursive planner or quadratic restore in the baseline.
    async function linearReference(operation: Operation) {
      if (operation === 'list') return db.query('SELECT id, name, parent_id, deleted_at, properties FROM pages WHERE id = $1 OR database_id = $2', [host, database]);
      if (operation === 'purge') return db.query('DELETE FROM pages WHERE id = $1 OR database_id = $2 RETURNING id', [host, database]);
      return db.query(`UPDATE pages SET deleted_at = ${operation === 'restore' ? 'NULL' : 'now()'} WHERE id = $1 OR database_id = $2 RETURNING id`, [host, database]);
    }
    for (const operation of operations) {
      // Maximum recorded PGlite CI costs across two complete runs (ms).
      // A fixed 2x allowance keeps >=1.5x headroom on the measured CI runner;
      // the earlier local-only 3x ceilings left as little as 1.10x in CI.
      const measured = size === 2000 ? {trash:100,list:46,restore:67,purge:191,sweep:227,migration:114}
        : size === 10000 ? {trash:516,list:152,restore:277,purge:908,sweep:728,migration:354}
          : {trash:1512,list:296,restore:857,purge:2751,sweep:2082,migration:854};
      const ceiling = measured[operation] * 2;
      test(`${operation} stays below fixed ${ceiling}ms after ANALYZE`, async () => {
        let main: number | null = null;
        if (operation !== 'migration') {await seed(operation, true); const start = performance.now(); await mainSql(operation); main = performance.now() - start;}
        const references: number[] = [];
        for (let run = 0; run < 3; run++) {
          await seed(operation, false);
          const start = performance.now(); await linearReference(operation);
          references.push(performance.now() - start);
        }
        // Eight linear passes plus 10ms request/transaction overhead. Keep the
        // independent fixed ceiling too: a slow baseline must not hide regression.
        const referenceMs = Math.min(...references), relativeCeilingMs = referenceMs * 8 + 10;
        const samples: number[] = [];
        for (let attempt=0; attempt<3; attempt++) {
          await seed(operation, false);
          const start = performance.now();
          if (operation === 'trash') expect(await store.deletePage(host!)).toBe(true);
          if (operation === 'list') {
            const response = await createApp(store).request('/api/trash', {headers: {[CLIENT_HEADER]: '1'}});
            expect(response.status).toBe(200);
            expect((await response.json()).map((p: {id: string}) => p.id)).toEqual([host]);
          }
          if (operation === 'restore') expect(await store.restorePage(host!)).not.toBeNull();
          if (operation === 'purge') expect(await store.purgePage(host!)).toBe(true);
          if (operation === 'sweep') expect(await store.sweepExpiredRows()).toBe(size);
          if (operation === 'migration') await runMigrations(db);
          const ms = performance.now() - start;
          process.stdout.write(`SCALE ${JSON.stringify({size, smallDatabases, operation, mainMs: main, currentMs: ms, ceilingMs: ceiling, referenceMs, relativeCeilingMs})}\n`);
          samples.push(ms);
          const counts = await db.query<{n: number; live: number}>('SELECT count(*)::int n, count(*) FILTER (WHERE deleted_at IS NULL)::int live FROM pages WHERE database_id = $1', [database]);
          expect(counts[0]).toEqual({n: operation === 'purge' ? 0 : size, live: operation === 'restore' ? size : 0});
          if (ms < Math.min(ceiling, relativeCeilingMs)) break;
        }
        expect(Math.min(...samples)).toBeLessThan(ceiling);
        expect(Math.min(...samples)).toBeLessThan(relativeCeilingMs);
      }, 90000);
    }
  });
}

for (const mixed of [false, true]) test(`indexed restore/list/purge plans with ${mixed ? 150 : 0} small databases`, async () => {
  const db = await PgliteDb.create('memory://');
  try {await new PageStore(db).migrate(); await checkTrashPlan(db, mixed);}
  finally {await db.close();}
});
