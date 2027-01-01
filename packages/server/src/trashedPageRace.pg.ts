import {contendedPageLock} from './testUtils/contendedPageLock';
import {dependencyTransaction, dependentChildren} from './pageDependencies';
import {importTrashRace} from './testUtils/trashImportRace';
import {retentionProbePlan, sparseRetention} from './testUtils/trashSparse';
import {smallOperation,smallOperations} from './testUtils/trashSmall';
import {dominatedCycles} from './testUtils/trashDominated';
import {checkTrashPlan} from './testUtils/trashPlan';
import {legacyTrash} from './testUtils/legacyTrash';
import type {Db} from './dbCore';
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {PageStore} from './store';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {WritePathRace} from './testUtils/writePathRace';
import {runConcurrently} from './testUtils/concurrency';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {trashRaceWriters, trashWriteRace, boundaryRaceWriters, boundaryTrashRace, purgeRestoreRace, bulkPurgeTrashRace} from './testUtils/trashedPageRace';
function intercept(db: Db, before: (db: Db, sql: string, params?: unknown[]) => Promise<void>): Db {
  return {
    ...db,
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {await before(db, sql, params); return db.query<T>(sql, params);},
    begin: fn => db.begin(tx => fn(intercept(tx, before))),
  };
}
const url = externalPgUrl();
if (!url) process.stderr.write('[A11] Postgres races skipped: set OPENBOOK_TEST_DATABASE_URL.\n');
test('A11 Postgres is configured when required by CI', () => {
  if (process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1') expect(url).not.toBeNull();
});
describe.skipIf(url === null)('A11 real Postgres trash/write atomicity', () => {
  let fixture: ProvisionedPostgresDb;
  beforeEach(async () => { fixture = await provisionPostgres(url!, 'ob_cwd11_'); });
  afterEach(async () => { await fixture?.destroy(); });
  for(const depth of [200,2000])test(`sparse 110k retention, depth ${depth}`,()=>sparseRetention(fixture.db,depth),120000);
  for(const operation of smallOperations)test(`100k small operation ${operation}`,()=>smallOperation(fixture.db,operation),60000);
  for(const kind of ['page','database'] as const)for(const first of [true,false])test(`import ${kind}/trash concurrent, trash first=${first}`,async()=>{
    const [writer]=await fixture.participants(1);await importTrashRace(fixture.db,writer!,kind,first);
  });
  test('what is added to a page while it is deleted for good finds no page', async () => {
    const [purging, adding] = await fixture.participants(2);
    const page = await new PageStore(fixture.db).upsertPage({data: emptyPageSnapshot()});
    await new PageStore(fixture.db).deletePage(page.id);
    const store = new PageStore(adding!);
    let added!: Promise<PromiseSettledResult<unknown>[]>;
    await purging!.begin(async (tx) => {
      expect(await new PageStore(tx).purgePage(page.id)).toBe(true);
      added = Promise.allSettled([
        store.createComment({pageId: page.id, authorName: 'x', body: []}),
        store.upsertPage({parentId: page.id, data: emptyPageSnapshot()}),
        store.createSuggestion({pageId: page.id, authorKind: 'human', authorName: 'x', kind: 'replace-text', target: {}, before: '', after: '', payload: {}}),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    for (const one of await added) expect(one).toMatchObject({status: 'rejected', reason: {status: 404, message: 'page not found'}});
  });
  test('import mixed boundary flags use a portable wire parameter and prefer page refusal', async () => {
    const store = new PageStore(fixture.db);
    const host = await store.upsertPage({data: emptyPageSnapshot()});
    const source = await store.upsertPage({data: emptyPageSnapshot()});
    const directHost = await store.upsertPage({data: emptyPageSnapshot()});
    const database = await store.createDatabase({pageId: source.id});
    await store.deletePage(host.id);
    await store.deletePage(directHost.id);
    await expect(store.importBundle({mode: 'overwrite',
      pages: [{...source, id: crypto.randomUUID(), parentId: host.id}],
      databases: [{...database, id: crypto.randomUUID(), pageId: directHost.id}],
    })).rejects.toMatchObject({code: 'page-trashed', containing: true});
    expect(await store.getDatabase(database.id)).not.toBeNull();
  });
  test('AA1 real PostgreSQL indexed closure after ANALYZE', () => checkTrashPlan(fixture.db));
  for (const purgeFirst of [true, false]) {
    test(`Z3 whole-root purge/restore concurrent, purge first=${purgeFirst}`, async () => {
      const [writer] = await fixture.participants(1);
      await purgeRestoreRace(fixture.db, writer!, purgeFirst, true);
    });
  }
  for (const action of ['restore', 'purge', 'empty'] as const) {
    test(`mixed containment cycle recovery ${action}`, async () => {
      const store = new PageStore(fixture.db);
      const host = await store.upsertPage({data: emptyPageSnapshot()});
      const database = await store.createDatabase({pageId: host.id});
      const row = await store.createRow(database.id);
      expect(await store.movePage(host.id, row.id, [host.id])).toBeNull();
      await store.deletePage(host.id);
      await fixture.db.query('UPDATE pages SET parent_id=$1 WHERE id=$2', [row.id, host.id]);
      const root = (await store.listTrash())[0];
      expect(root).toBeDefined();
      if (action === 'restore') {
        expect(await store.restorePage(root.id)).not.toBeNull();
        expect(await new PageStore(fixture.db).getPage(row.id)).not.toBeNull();
      } else {
        if (action === 'purge') expect(await store.purgePage(root.id)).toBe(true);
        else expect((await store.purgeTrash()).purged).toBe(2);
        expect(await fixture.db.query('SELECT id FROM pages')).toEqual([]);
      }
    });
  }
  for (const kind of ['parent', 'database'] as const) for (const size of [3000, 10000]) {
    test(`dominated ${kind} ${size}, three cycles and plans`, () => dominatedCycles(fixture.db, kind, size, 'postgres'), 120000);
  }
  for (const action of ['restore', 'partial restore', 'parent trash', 're-trash'] as const) {
    test(`bulk purge rechecks committed ${action} after candidates and before locking`, async () => {
      const [writerDb] = await fixture.participants(1);
      const writer = new PageStore(writerDb!);
      const parent = await writer.upsertPage({data: emptyPageSnapshot()});
      const root = await writer.upsertPage({parentId: parent.id, data: emptyPageSnapshot()});
      const child = await writer.upsertPage({parentId: root.id, data: emptyPageSnapshot()});
      await writer.deletePage(root.id);
      await writerDb!.query('UPDATE pages SET deleted_at = now() - interval \'40 days\' WHERE id = ANY($1)', [[root.id, child.id]]);
      let injected = false;
      const wrap = (db: Db): Db => ({
        close: () => db.close(), begin: fn => db.begin(tx => fn(wrap(tx))),
        query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
          const rows = await db.query<T>(sql, params);
          if (!injected && sql.includes('SELECT id, name FROM pages JOIN root_ids')) {
            injected = true;
            if (action === 'restore') await writer.restorePage(root.id);
            if (action === 'partial restore') await writerDb!.query('UPDATE pages SET deleted_at = NULL WHERE id = $1', [child.id]);
            if (action === 'parent trash') await writer.deletePage(parent.id);
            if (action === 're-trash') {await writer.restorePage(root.id); await writer.deletePage(root.id);}
          }
          return rows;
        },
      });
      const result = await new PageStore(wrap(fixture.db)).purgeTrash(30 * 86400000);
      expect(injected).toBe(true);
      expect(result.purged).toBe(0);
      expect(result.blockedCount).toBe(action === 'partial restore' ? 1 : 0);
      expect(await fixture.db.query('SELECT id FROM pages WHERE id = ANY($1)', [[parent.id, root.id, child.id]])).toHaveLength(3);
      const fresh = new PageStore(fixture.db);
      expect(await fresh.getPage(child.id) !== null).toBe(action === 'restore' || action === 'partial restore');
    });
  }
  test('mixed PostgreSQL restore, list and purge plans', () => checkTrashPlan(fixture.db, true));

  for (const first of [true, false]) {
    for (const restoreRoot of [true, false]) {
      test(`bulk purge/restore root=${restoreRoot}, purge first=${first}`, async () => {
        const [writer] = await fixture.participants(1);
        await purgeRestoreRace(fixture.db, writer!, first, restoreRoot, true);
      });
    }
    test(`bulk purge/trash, trash first=${first}`, async () => {
      const [writer] = await fixture.participants(1);
      await bulkPurgeTrashRace(fixture.db, writer!, first);
    });
  }
  for (const action of ['restore', 'purge', 'repeat'] as const) {
    test(`Z2 legacy migration ${action}`, () => legacyTrash(fixture.db, action));
  }
  for (const kind of trashRaceWriters) {
    for (const trashFirst of [true, false]) {
      test(`${kind}, trash launched first=${trashFirst}`, async () => {
        const [writer] = await fixture.participants(1);
        await trashWriteRace(fixture.db, writer!, kind, trashFirst);
      });
    }
  }
  for (const kind of boundaryRaceWriters) {
    for (const trashFirst of [true, false]) {
      test(`R1-R3 ${kind}, trash first=${trashFirst}`, async () => {
        const [writer] = await fixture.participants(1);
        await boundaryTrashRace(fixture.db, writer!, kind, trashFirst);
      });
    }
  }
  test.each([false, true])('sequential trash-before-save production check; after-read race only in unlocked mutation=%s', async unlocked => {
    const store = new PageStore(fixture.db);
    const page = await store.upsertPage({name: 'before', data: emptyPageSnapshot()});
    const faults: unknown[] = [];
    const race = new WritePathRace(faults);
    const [db] = await fixture.participants(1);
    // This production variant is SEQUENTIAL, not a row-lock contention witness.
    // Production now locks its prior read: trash can win immediately before
    // that read, but cannot commit between it and the UPSERT. Keep the original
    // after-read schedule as an unlocked mutation of that one read; all refusal,
    // history and fresh-reload assertions below are identical in both variants.
    const decorate = (inner: Db): Db => ({
      close: () => inner.close(),
      begin: (fn, options) => inner.begin(tx => fn(decorate(tx)), options),
      query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => {
        if (/^SELECT (?:data|\*) FROM pages WHERE id = \$1/.test(sql) && !race.matched.has('save')) {
          race.matched.add('save');
          const prior = unlocked ? await inner.query<T>(sql.replace(/ FOR (?:NO KEY )?UPDATE$/, ''), params) : undefined;
          race.release('read'); await race.wait('trashed');
          return prior ?? inner.query<T>(sql, params);
        }
        return inner.query<T>(sql, params);
      },
    });
    const writer = new PageStore(decorate(db!));
    await runConcurrently([
      async () => {
        await expect(writer.upsertPage({id: page.id, data: {
          ...emptyPageSnapshot(), editorjs: {blocks: [{type: 'paragraph', data: {text: 'late'}}]},
        }})).rejects.toThrow('page is in trash');
      },
      async () => {
        await race.wait('read');
        await store.deletePage(page.id);
        race.release('trashed');
      },
    ], faults);
    expect(faults).toEqual([]);
    expect([...race.matched]).toEqual(['save']);
    const fresh = new PageStore(fixture.db);
    expect(await fresh.getPage(page.id)).toBeNull();
    expect(await fresh.listPageVersions(page.id)).toEqual([]);
    await fresh.restorePage(page.id);
    expect((await fresh.getPage(page.id))?.data).toEqual(page.data);
  });

  test.each([false,true])('sequential trash-before-import production check; after-read race only on original unlocked main=%s', async unlockedMain => {
    const store = new PageStore(fixture.db);
    const page = await store.upsertPage({name: 'before', data: emptyPageSnapshot()});
    const data = {...emptyPageSnapshot(), editorjs: {blocks: [{type: 'paragraph', data: {text: 'disk'}}]}};
    const faults: unknown[] = [];
    const race = new WritePathRace(faults);
    const [db] = await fixture.participants(1);
    const Store=unlockedMain?(await import('virtual:revision-main-store')).PageStore:PageStore;
    const decorate=(inner:Db):Db=>({
      close:()=>inner.close(),
      begin:(fn,options)=>inner.begin(tx=>fn(decorate(tx)),options),
      async query<T>(sql:string,params?:unknown[]):Promise<T[]> {
        const selected=/^SELECT id, (?:rev, content_epoch, )?name, data, database_id, parent_id, properties, created_at, updated_at,/.test(sql.trim()) && !race.matched.has('import');
        if(!selected)return inner.query<T>(sql,params);
        race.matched.add('import');
        // This production leg is sequential; the separate contendedPageLock
        // test below proves both mirror/trash row-lock orders.
        // Production serializes after this point: force trash before acquiring
        // the lock. Actual extracted main retains the original after-read race.
        const prior=unlockedMain?await inner.query<T>(sql,params):undefined;
        race.release('read');await race.wait('trashed');
        return prior??inner.query<T>(sql,params);
      },
    });
    const writer=new Store(decorate(db!));
    await runConcurrently([
      async () => {
        const result = await writer.importBookPage({id: page.id, name: page.name, data}, page.updatedAt);
        expect(result.action).toBe('conflict');
        expect(result.page.id).not.toBe(page.id);
        expect((await new PageStore(fixture.db).getPage(result.page.id))?.data).toEqual(data);
      },
      async () => {
        await race.wait('read');
        await store.deletePage(page.id);
        race.release('trashed');
      },
    ], faults);
    expect(faults).toEqual([]);
    expect([...race.matched]).toEqual(['import']);
    expect(await new PageStore(fixture.db).getPage(page.id)).toBeNull();
  });

  test.each([0,1])('R3 mirror/trash actual row-lock contention, first=%s',async first=>{
    const store=new PageStore(fixture.db);
    const page=await store.upsertPage({name:'mirror race',data:emptyPageSnapshot()});
    const data={...emptyPageSnapshot(),editorjs:{blocks:[{type:'paragraph',data:{text:'disk'}}]}};
    const actors=await fixture.participants(2);
    const contention=contendedPageLock(fixture.db,actors,first,[
      sql=>/^SELECT id, rev, content_epoch, name, data,/.test(sql.trim()),
      sql=>/^SELECT id FROM pages WHERE id = ANY/.test(sql.trim()) && sql.includes('FOR UPDATE'),
    ]);
    const [imported]=await Promise.all([
      new PageStore(contention.dbs[0]).importBookPage({...page,data},page.updatedAt),
      new PageStore(contention.dbs[1]).deletePage(page.id),
    ]);
    contention.assert();
    const fresh=new PageStore(fixture.db);
    expect(await fresh.getPage(page.id)).toBeNull();
    if(first===0) {
      expect(imported.page.id).toBe(page.id);
      await fresh.restorePage(page.id);
      expect((await fresh.getPage(page.id))!.data.editorjs).toEqual(data.editorjs);
    } else {
      expect(imported.action).toBe('conflict');expect(imported.page.id).not.toBe(page.id);
      expect((await fresh.getPage(imported.page.id))!.data.editorjs).toEqual(data.editorjs);
      await fresh.restorePage(page.id);
      expect((await fresh.getPage(page.id))!.data).toEqual(page.data);
    }
  });

  test('nested dependency policy restores settings on its own connection', async () => {
    await fixture.db.begin(async outer => {
      const before = await outer.query('SHOW enable_seqscan');
      await dependencyTransaction(outer, tx => tx.begin(async nested => {
        await nested.query(`WITH a AS (SELECT id FROM pages) SELECT p.id FROM a ${dependentChildren('a')}`);
        expect(await nested.query('SHOW enable_seqscan')).toEqual([{enable_seqscan: 'off'}]);
      }));
      expect(await outer.query('SHOW enable_seqscan')).toEqual(before);
    });
  });

  test('retention admission uses its index without statistics', () => retentionProbePlan(fixture.db), 30000);

  test('AA2 expiry rechecks an edited candidate after acquiring locks', async () => {
    const store = new PageStore(fixture.db);
    const host = await store.upsertPage({data: emptyPageSnapshot()});
    const database = await store.createDatabase({pageId: host.id, schema: {properties: [], views: [], autoExpiry: {enabled: true, days: 1, basis: 'lastEdited'}}});
    const row = await store.createRow(database.id);
    await fixture.db.query('UPDATE pages SET updated_at = \'2000-01-01\' WHERE id = $1', [row.id]);
    const faults: unknown[] = [];
    const race = new WritePathRace(faults);
    const [db] = await fixture.participants(1);
    let gated = false;
    const sweep = new PageStore(intercept(db!, async (_tx, sql) => {
      if (!gated && sql.includes('WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE')) {
        gated = true;
        race.release('selected');
        await race.wait('edited');
      }
    }));
    await runConcurrently([
      async () => {expect(await sweep.sweepExpiredRows()).toBe(0);},
      async () => {await race.wait('selected'); await store.renamePage(row.id, 'Fresh edit'); race.release('edited');},
    ], faults);
    expect(faults).toEqual([]);
    expect(gated).toBe(true);
    expect((await new PageStore(fixture.db).getPage(row.id))?.name).toBe('Fresh edit');
  });

  test('W6 comment liveness pin permits an overlapping snapshot save', async () => {
    const store = new PageStore(fixture.db);
    const page = await store.upsertPage({data: emptyPageSnapshot()});
    const [db] = await fixture.participants(1);
    let held!: () => void;
    let release!: () => void;
    const pinned = new Promise<void>(r => {held = r;});
    const resume = new Promise<void>(r => {release = r;});
    const commenter = new PageStore(intercept(db!, async (_tx, sql) => {
      if (sql.includes('INSERT INTO comments')) {held(); await resume;}
    }));
    const comment = commenter.createComment({pageId: page.id, authorName: 'writer', body: []});
    await pinned;
    try {
      const save = await Promise.race([
        store.upsertPage({id: page.id, name: 'saved', data: emptyPageSnapshot()}),
        new Promise<never>((_r, reject) => setTimeout(() => reject(new Error('comment blocked save')), 2000)),
      ]);
      expect(save.name).toBe('saved');
    } finally {release(); await comment;}
  });

  for (const trashFirst of [true, false]) test(`W6 trash versus X-to-P move with X.id < P.id retries a deadlock victim cleanly${trashFirst ? '' : ' (move locks first)'}`, async () => {
    const root = '00000000-0000-4000-8000-000000000003';
    const x = '00000000-0000-4000-8000-000000000001';
    const p = '00000000-0000-4000-8000-000000000002';
    const store = new PageStore(fixture.db);
    await store.upsertPage({id: root, data: emptyPageSnapshot()});
    await store.upsertPage({id: x, parentId: root, data: emptyPageSnapshot()});
    await store.upsertPage({id: p, parentId: root, data: emptyPageSnapshot()});
    const [trashDb, moveDb] = await fixture.participants(2);
    const pids = await Promise.all([trashDb, moveDb].map(async db => (await db!.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid));
    let lockedX!: () => void;
    let lockedP!: () => void;
    const hasX = new Promise<void>(r => {lockedX = r;});
    const hasP = new Promise<void>(r => {lockedP = r;});
    let deadlocks = 0;
    const observe = (inner: Db): Db => ({
      query: async (sql, params) => {
        try {return await inner.query(sql, params);}
        catch (error) {if ((error as {code?: string}).code === '40P01') deadlocks++; throw error;}
      },
      begin: (fn, options) => inner.begin(async tx => {
        // Leave enough time to observe the real wait-for cycle before Postgres
        // chooses a victim; this is a test setting, never production policy.
        await tx.query('SET LOCAL deadlock_timeout = \'5s\'');
        return fn(observe(tx));
      }, options),
      close: () => inner.close(),
    });
    let gatedTrash = false;
    let gatedMove = false;
    const trash = new PageStore(intercept(observe(trashDb!), async (tx, sql) => {
      if (!trashFirst && !gatedTrash) await hasP;
      if (!gatedTrash && sql.includes('WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE')) {
        gatedTrash = true;
        await tx.query('SELECT id FROM pages WHERE id = $1 FOR UPDATE', [x]);
        lockedX();
        await hasP;
      }
    }));
    const move = new PageStore(intercept(observe(moveDb!), async (_tx, sql) => {
      if (trashFirst && !gatedMove) await hasX;
      if (!gatedMove && sql === 'SELECT id FROM pages WHERE id = $1 AND deleted_at IS NULL FOR UPDATE') {
        // The move now locks X before its cycle decision. Pause before that
        // lock, while destination P is held, so the database (not a JS gate)
        // observes the original X/P deadlock and the real retry absorbs it.
        gatedMove = true;
        lockedP();
        await hasX;
      }
    }));
    const faults: unknown[] = [];
    const race = runConcurrently([
      async () => {await trash.deletePage(root);},
      async () => {try {await move.movePage(x, p, [x]);} catch (error) {expect(String(error)).toContain('page is in trash');}},
    ], faults);
    try {
      const end = Date.now() + 4000;
      let mutual = false;
      do {
        const waits = await fixture.db.query<{pid: number; blockers: number[]}>(
          'SELECT pid, pg_blocking_pids(pid) AS blockers FROM unnest($1::int[]) AS pid', [pids]);
        mutual = pids.every((pid, i) => waits.find(row => row.pid === pid)?.blockers.includes(pids[1 - i]));
        if (!mutual) await new Promise(r => setTimeout(r, 10));
      } while (!mutual && Date.now() < end);
      expect(mutual, 'both writers must block on each other, not a JavaScript barrier').toBe(true);
    } finally {await race;}
    expect(deadlocks).toBeGreaterThan(0);
    expect(faults).toEqual([]);
    expect(gatedTrash && gatedMove).toBe(true);
    const rows = await fixture.db.query<{deleted_at: unknown}>('SELECT deleted_at FROM pages WHERE id = ANY($1)', [[root, x, p]]);
    expect(rows).toHaveLength(3);
    expect(rows.every(row => row.deleted_at != null)).toBe(true);
  });

  for (const purgeFirst of [true, false]) {
    test(`W1 purge/restore concurrent, purge first=${purgeFirst}`, async () => {
      const [writer] = await fixture.participants(1);
      await purgeRestoreRace(fixture.db, writer!, purgeFirst);
    });
  }

});
