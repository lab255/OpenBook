import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {emptyPageSnapshot, type PageSnapshot, type Principal} from '@book.dev/sdk';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {PageStore} from './store';
import type {Db} from './db';
import {createBarrier, runConcurrently, withQueryBarrier} from './testUtils/concurrency';

const url = externalPgUrl();
const required = process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1';
const faults: unknown[] = [];
if (!url && !required) process.stderr.write('[VER-1] Postgres write-path suite SKIPPED — set OPENBOOK_TEST_DATABASE_URL. CI requires OPENBOOK_REQUIRE_CONCURRENCY_PG=1.\n');
test('VER-1 Postgres is present when required by CI', () => {if (required) expect(url, 'OPENBOOK_REQUIRE_CONCURRENCY_PG=1 requires OPENBOOK_TEST_DATABASE_URL').not.toBeNull();});

const snapshot = (text: string): PageSnapshot => ({...emptyPageSnapshot(), editorjs: {blocks: [{id: 'b', type: 'paragraph', data: {text}}]}});
const author = (name: string): Principal => ({kind: 'user', subject: `https://verify.example#${name}`, issuer: 'https://verify.example', name, verifiedVia: 'jws'});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {resolve = done;});
  return {promise, resolve};
}
// Preserve transaction options (in particular idempotentWrite's READ COMMITTED).
function afterQuery(inner: Db, matches: (sql: string) => boolean, pause: () => Promise<void>, before = false): Db {
  return {
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
      if (before && matches(sql)) await pause();
      const rows = await inner.query<T>(sql, params);
      if (!before && matches(sql)) await pause();
      return rows;
    },
    begin: (fn, opts) => inner.begin(tx => fn(afterQuery(tx, matches, pause, before)), opts),
    close: () => inner.close(),
  };
}

describe.skipIf(url === null)('VER-1 real Postgres write path', () => {
  let fixture: ProvisionedPostgresDb;
  beforeEach(async () => {try {fixture = await provisionPostgres(url!, 'ob_cwd11_');} catch (e) {faults.push(e); throw e;}});
  afterEach(async () => {try {await fixture?.destroy();} catch (e) {faults.push(e); throw e;}});

  test('W5 two same-key claimants wait and return one persisted response', async () => {
    const barrier = createBarrier(2);
    const [a, b] = await fixture.participants(2);
    const stores = [a!, b!].map(db => new PageStore(afterQuery(
      db,
      sql => sql.includes('INSERT INTO idempotency_responses'),
      () => barrier.arriveAndWait(),
      true,
    )));
    let executions = 0;
    const request = {actorScope: 'verify', key: '018f90d8-4b62-7c31-9a2f-62c4d5ea3f17', fingerprint: 'same', method: 'POST', normalizedTarget: '/verify'};
    const results = await runConcurrently(stores.map(store => () => store.idempotentWrite(request, async active => {
      executions++;
      await active.setSetting('effect', 1);
      return {status: 201, body: {id: 'one'}};
    })), faults);
    expect(barrier.arrived).toBe(2);
    expect(executions).toBe(1);
    expect(results.map(r => r.body)).toEqual([{id: 'one'}, {id: 'one'}]);
    expect(results.filter(r => r.replayed)).toHaveLength(1);
    expect(await new PageStore(fixture.db).getSetting('effect')).toBe(1);
  });

  test('KNOWN VIOLATION W8-STAMP concurrent identical content is reattributed to the second writer', async () => {
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'stamp', data: snapshot('old')}, author('seed'));
    const [a, b] = await fixture.participants(2);
    const barrier = createBarrier(2);
    const firstDone = deferred();
    const stores = [a!, b!].map((db, i) => new PageStore(afterQuery(db, sql => sql === 'SELECT data FROM pages WHERE id = $1', async () => {
      await barrier.arriveAndWait();
      if (i === 1) await firstDone.promise;
    })));
    const results = await runConcurrently(stores.map((store, i) => async () => {
      try {return await store.upsertPage({id: page.id, name: page.name, data: snapshot('same new content')}, author(i === 0 ? 'first' : 'second'));}
      finally {if (i === 0) firstDone.resolve();}
    }), faults);
    expect(barrier.arrived).toBe(2);
    const fresh = (await new PageStore(fixture.db).getPage(page.id))!;
    expect(fresh.data.authors, 'W8-STAMP fixed? Remove registry row and retain first author.').toEqual([['b', author('second').subject]]);
    expect(results[0]!.data.authors).toEqual([['b', author('first').subject]]);
  });

  test('KNOWN VIOLATION W8-CHECKPOINT checkpoint overwrites a concurrent rename', async () => {
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'before', data: emptyPageSnapshot()});
    const [a, b] = await fixture.participants(2);
    const read = createBarrier(2);
    const renamed = deferred();
    const checkpoint = new PageStore(afterQuery(a!, sql => sql === 'SELECT name, data FROM pages WHERE id = $1 AND deleted_at IS NULL', async () => {
      await read.arriveAndWait(); await renamed.promise;
    }));
    await runConcurrently<unknown>([
      () => checkpoint.saveServerDoc(page.id, {blocks: []}, new Map()),
      async () => {await read.arriveAndWait(); try {return await new PageStore(b!).renamePage(page.id, 'after');} finally {renamed.resolve();}},
    ], faults);
    expect(read.arrived).toBe(2);
    expect((await new PageStore(fixture.db).getPage(page.id))!.name, 'W8-CHECKPOINT fixed? Remove registry row and require after.').toBe('before');
  });

  test('KNOWN VIOLATION W8-COALESCE two capture statements duplicate the same prior version', async () => {
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'versions', data: snapshot('old')});
    const barrier = createBarrier(2);
    const [a, b] = await fixture.participants(2);
    const stores = [a!, b!].map(db => new PageStore(withQueryBarrier(db, {
      barrier, matches: sql => sql.includes('INSERT INTO page_versions'), rendezvous: 'after-query', rendezvousTimeoutMs: 2000, harnessFaults: faults,
    })));
    await runConcurrently(stores.map((store, i) => () => store.upsertPage({id: page.id, name: page.name, data: snapshot(`writer${i}`)})), faults);
    expect(barrier.arrived).toBe(2);
    const fresh = new PageStore(fixture.db);
    const versions = await fresh.listPageVersions(page.id);
    expect(versions, 'W8-COALESCE fixed? Remove registry row and require one capture.').toHaveLength(2);
    for (const version of versions) expect((await fresh.getPageVersion(page.id, version.id))!.data).toEqual(page.data);
  });

  test('W8 restore re-reads the current trash batch instead of selecting by its stale guard', async () => {
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'restore', data: emptyPageSnapshot()});
    const child = await setup.upsertPage({name: 'child', parentId: page.id, data: emptyPageSnapshot()});
    await setup.deletePage(page.id);
    const [a, b] = await fixture.participants(2);
    const read = createBarrier(2);
    const retrash = deferred();
    const stale = new PageStore(afterQuery(a!, sql => sql === 'SELECT deleted_at FROM pages WHERE id = $1', async () => {
      await read.arriveAndWait(); await retrash.promise;
    }));
    await runConcurrently<unknown>([
      () => stale.restorePage(page.id),
      async () => {
        await read.arriveAndWait();
        try {const active = new PageStore(b!); await active.restorePage(page.id); await active.deletePage(page.id);}
        finally {retrash.resolve();}
      },
    ], faults);
    expect(read.arrived).toBe(2);
    expect(await new PageStore(fixture.db).getPage(page.id), 'The UPDATE must restore the current batch, not bind to the earlier guard timestamp.').not.toBeNull();
    expect(await new PageStore(fixture.db).getPage(child.id)).not.toBeNull();
  });
});
test('VER-1 harness observed no infrastructure faults', () => expect(faults).toEqual([]));
