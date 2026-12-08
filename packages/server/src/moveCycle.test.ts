import {expect, test} from 'vitest';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import type {Db} from './dbCore';
import {assertMainMoveBaseline, moveRowRead, persistedForest} from './testUtils/moveCycle';

test('W3 moving-row lock excludes concurrent ancestry decisions before the cycle check', async () => {
  assertMainMoveBaseline();
  const db = await PgliteDb.create('memory://');
  try {
    const store = new PageStore(db); await store.migrate();
    const a = await store.upsertPage({data: emptyPageSnapshot()}), b = await store.upsertPage({data: emptyPageSnapshot()});
    const queries: string[] = [];
    const guarded = new PageStore({query: db.query.bind(db), close: db.close.bind(db), begin: fn => db.begin(tx => fn({...tx,
      query: (sql, params) => {queries.push(sql); return tx.query(sql, params);},
    }))});
    await guarded.movePage(a.id, b.id, []);
    expect(queries).toContain(`${moveRowRead} FOR UPDATE`);
    expect(queries.findIndex(q => q === `${moveRowRead} FOR UPDATE`)).toBeLessThan(queries.findIndex(q => q.includes('SELECT id FROM subtree WHERE')));
    expect(await persistedForest(db)).toBe(true);
  } finally {await db.close();}
});

test('W3 deterministic main/head differential: 64 seeds × 32 human/token moves, including database rows', async () => {
  assertMainMoveBaseline();
  const {mainMoveDb} = await import('./testUtils/moveCycle');
  const main = await PgliteDb.create('memory://'), head = await PgliteDb.create('memory://');
  const stores = [new PageStore(mainMoveDb(main)), new PageStore(head)];
  const dbs = [main, head];
  const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
  const token = {kind: 'user', name: 'owner', subject: 'https://verify.example#owner', issuer: 'https://verify.example', verifiedVia: 'pat'} as const;
  let random = 731;
  const next = () => {random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random;};
  try {
    for (const store of stores) {await store.migrate(); await store.updateInstanceConfig({agentEdits: 'direct'});}
    for (let seed = 0; seed < 64; seed++) {
      for (const db of dbs) {
        await db.query('DELETE FROM pages');
        for (let i = 0; i < 8; i++) await db.query('INSERT INTO pages(id) VALUES($1)', [uuid(i + 1)]);
        for (let i = 0; i < 2; i++) {
          await db.query('INSERT INTO databases(id,page_id) VALUES($1,$2)', [uuid(101 + i), uuid(i + 1)]);
          await db.query('INSERT INTO pages(id,database_id) VALUES($1,$2)', [uuid(9 + i), uuid(101 + i)]);
        }
      }
      for (let step = 0; step < 32; step++) {
        const id = uuid(next() % 10 + 1), target = next() % 11, parent = target ? uuid(target) : null;
        const author = next() % 2 ? token : undefined;
        const results = [];
        for (const store of stores) {
          try {results.push(Boolean(await store.movePage(id, parent, [], author)));}
          catch (error) {results.push((error as {status?: number}).status);}
        }
        expect(results[1], `seed ${seed}, step ${step}`).toEqual(results[0]);
        const projection = (db: PgliteDb) => db.query('SELECT id,parent_id,position,database_id FROM pages ORDER BY id');
        expect(await projection(head)).toEqual(await projection(main));
      }
      expect(await persistedForest(head)).toBe(true);
    }
    console.info('W3 differential: 64 seeds, 2048 main/head move pairs, zero status/tree differences');
  } finally {await main.close(); await head.close();}
}, 90000);

for (const database of [false, true]) test(`W3 legacy cycle recovery terminates, database edge=${database}`, async () => {
  const db = await PgliteDb.create('memory://'); const store = new PageStore(db);
  try {
    await store.migrate();
    const a = await store.upsertPage({data: emptyPageSnapshot()});
    const b = database ? await store.createRow((await store.createDatabase({pageId: a.id})).id)
      : await store.upsertPage({parentId: a.id, data: emptyPageSnapshot()});
    // Owner import is an existing-content exemption that can create legacy cycles.
    await store.importBundle({mode: 'overwrite', pages: [{...a, parentId: b.id}], databases: []});
    expect(await persistedForest(db)).toBe(false);
    expect(await store.getPage(a.id)).not.toBeNull();
    expect((await store.listPages()).some(p => p.id === a.id)).toBe(true);
    expect(await store.deletePage(a.id)).toBe(true);
    expect(await store.listTrash()).toHaveLength(1);
    expect(await store.restorePage(a.id)).not.toBeNull();
    // Move to root is a supported repair; no recursive query follows forever.
    expect(await store.movePage(a.id, null, [])).not.toBeNull();
    expect(await persistedForest(db)).toBe(true);
    await store.deletePage(a.id); expect(await store.purgePage(a.id)).toBe(true);
  } finally {await db.close();}
});

for (const pat of [false, true]) for (const count of [2, 3]) for (const reverse of [false, true])
  test(`W3 concurrent PGlite moves, token=${pat}, pages=${count}, reverse=${reverse}`, async () => {
    const {createBarrier} = await import('./testUtils/concurrency');
    const db = await PgliteDb.create('memory://'), store = new PageStore(db);
    const barrier = createBarrier(2), queued: boolean[] = [], entered: boolean[] = [];
    let first: Promise<unknown> | undefined; const rest: Promise<unknown>[] = [];
    try {
      await store.migrate(); await store.updateInstanceConfig({agentEdits: 'direct'});
      const pages: Array<{id: string}> = [];
      for (let i = 0; i < count; i++) pages.push(await store.upsertPage({data: emptyPageSnapshot()}));
      const order = pages.map((_, i) => i); if (reverse) order.reverse();
      const author = pat ? {kind: 'user', name: 'owner', subject: 'https://verify.example#owner', issuer: 'https://verify.example', verifiedVia: 'pat'} as const : undefined;
      const run = (actor: number) => {
        let held = false;
        const decorate = (inner: Db, outside = false): Db => ({
          query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> => {
            if (outside) queued[actor] = true;
            const rows = await inner.query<T>(sql, params);
            if (!held && actor === order[0] && sql.includes('SELECT id FROM subtree WHERE')) {held = true; await barrier.arriveAndWait();}
            return rows;
          },
          begin: (fn, options) => {if (outside) queued[actor] = true; return inner.begin(tx => {entered[actor] = true; return fn(decorate(tx));}, options);},
          close: () => inner.close(),
        });
        const writer = new PageStore(decorate(db, true));
        return writer.movePage(pages[actor].id, pages[(actor + 1) % count].id, [], author);
      };
      first = run(order[0]);
      const end = Date.now() + 10000;
      while (barrier.arrived !== 1) {if (Date.now() > end) throw new Error('first move did not reach cycle check'); await new Promise(r => setTimeout(r, 1));}
      for (const actor of order.slice(1)) rest.push(run(actor));
      // Every competitor has requested a store read, but the real PGlite mutex
      // keeps it outside the held transaction. No sleep-based outcome gate.
      for (const actor of order.slice(1)) {expect(queued[actor]).toBe(true); expect(entered[actor]).not.toBe(true);}
      await barrier.arriveAndWait();
      expect((await Promise.all([first, ...rest])).some(page => page === null)).toBe(true);
      expect(await persistedForest(db)).toBe(true);
    } finally {
      while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();
      await Promise.allSettled([...(first ? [first] : []), ...rest]); await db.close();
    }
  });

test('W3 move lock cost and unchanged ordinary-save SQL against main', async () => {
  const {moveLockCost} = await import('./testUtils/moveCycle');
  const db = await PgliteDb.create('memory://');
  try {await new PageStore(db).migrate(); await moveLockCost(db, 'PGlite');}
  finally {await db.close();}
});
