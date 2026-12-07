import {liveRestoreNoop, legacyAgentRestore, legacyRestoreShapes} from './testUtils/legacyAgentRestore';
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {emptyPageSnapshot, type Principal} from '@book.dev/sdk';
import type {Db} from './db';
import {PageStore} from './store';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {createBarrier, withQueryBarrier} from './testUtils/concurrency';
import {trashAgentShape, trashAgentShapes, type TrashAgentShape} from './testUtils/trashAgentShapes';

const url = externalPgUrl();
const token: Principal = {kind: 'user', name: 'agent', subject: 'https://verify.example#owner', issuer: 'https://verify.example', verifiedVia: 'pat'};
test('agent edit races require Postgres in CI', () => {
  if (process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1') expect(url).not.toBeNull();
});
async function until(predicate: () => Promise<boolean>, description: string) {
  const deadline = Date.now() + 5_000;
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
// Observe actual PostgreSQL lock waits, rather than infer exclusion from a sleep.
async function blockedOrFinished(observer: Db, pid: number, finished: () => boolean) {
  let blocked = false;
  await until(async () => {
    const [row] = await observer.query<{blocked: boolean}>('SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [pid]);
    blocked = row.blocked;
    return blocked || finished();
  }, 'competing transaction waits for a lock or completes');
  return blocked;
}

describe.skipIf(url === null)('PAT affected-set locking on real Postgres', () => {
  let fixture: ProvisionedPostgresDb;
  beforeEach(async () => { fixture = await provisionPostgres(url!, 'ob_cwd11_'); });
  afterEach(async () => { await fixture?.destroy(); });

  test('live root with suggest descendant restores as main’s exact 404', () => liveRestoreNoop(new PageStore(fixture.db), fixture.db));

  for (const shape of legacyRestoreShapes) test(`legacy live ${shape} protects token restore`, () => legacyAgentRestore(new PageStore(fixture.db), fixture.db, shape, token));

  for (const tokenFirst of [false, true]) test(`token child trash versus human parent trash, tokenFirst=${tokenFirst}`, async () => {
    const setup = new PageStore(fixture.db);
    await setup.updateInstanceConfig({agentEdits: 'direct'});
    const parent = await setup.upsertPage({id: '00000000-0000-4000-8000-000000000001', data: emptyPageSnapshot()});
    const child = await setup.upsertPage({id: '00000000-0000-4000-8000-000000000002', parentId: parent.id, data: emptyPageSnapshot()});
    const [tokenDb, humanDb] = await fixture.participants(2);
    const [{pid: tokenPid}] = await tokenDb.query<{pid: number}>('SELECT pg_backend_pid() AS pid');
    const [{pid: humanPid}] = await humanDb.query<{pid: number}>('SELECT pg_backend_pid() AS pid');
    const attempts = {token: 0, human: 0};
    const counted = (db: Db, who: keyof typeof attempts): Db => ({
      query: (sql, params) => db.query(sql, params), close: () => db.close(),
      begin: (fn, options) => {attempts[who]++; return db.begin(fn, options);},
    });
    const barrier = createBarrier(2), faults: unknown[] = [];
    let paused = false;
    const held = withQueryBarrier(counted(tokenFirst ? tokenDb : humanDb, tokenFirst ? 'token' : 'human'), {
      barrier, matches: sql => {
        const match = tokenFirst ? sql.includes('SELECT id, agent_edits FROM affected')
          : sql === 'SELECT id FROM pages WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE';
        if (paused || !match) return false;
        paused = true; return true;
      },
      rendezvous: 'after-query', rendezvousTimeoutMs: 10000, harnessFaults: faults,
    });
    let tokenDone = false, humanDone = false;
    const run = async (isToken: boolean) => {
      const db = isToken === tokenFirst ? held : counted(isToken ? tokenDb : humanDb, isToken ? 'token' : 'human');
      try {
        const removed = await new PageStore(db).deletePage(isToken ? child.id : parent.id, isToken ? token : undefined);
        return removed ? 204 : 404;
      } catch (error) {
        if ((error as {code?: string}).code === 'page-trashed' || (error as {status?: number}).status === 409) return 409;
        throw error;
      } finally {if (isToken) tokenDone = true; else humanDone = true;}
    };
    const first = run(tokenFirst);
    let second: Promise<number> | undefined;
    try {
      await until(async () => barrier.arrived === 1, 'first trash holds its closure');
      second = run(!tokenFirst);
      expect(await blockedOrFinished(fixture.db, tokenFirst ? humanPid : tokenPid, () => tokenFirst ? humanDone : tokenDone)).toBe(true);
    } finally {await barrier.arriveAndWait(); await Promise.allSettled([first, ...(second ? [second] : [])]);}
    expect([204, 404, 409]).toContain(await (tokenFirst ? first : second!));
    expect(await (tokenFirst ? second! : first)).toBe(204);
    expect(attempts.token).toBeGreaterThan(0); expect(attempts.token).toBeLessThanOrEqual(8);
    expect(attempts.human).toBeGreaterThan(0); expect(attempts.human).toBeLessThanOrEqual(3);
    if (tokenFirst) expect(attempts.token + attempts.human).toBeGreaterThan(2);
    expect(faults).toEqual([]);
    expect((await fixture.db.query<{trashed: boolean}>('SELECT deleted_at IS NOT NULL AS trashed FROM pages')).map(p => p.trashed)).toEqual([true, true]);
    // Both serial outcomes are recoverable: the child can have its own earlier batch.
    expect(await setup.restorePage(parent.id)).not.toBeNull();
    if (!await setup.getPage(child.id)) expect(await setup.restorePage(child.id)).not.toBeNull();
    expect(await setup.getPage(child.id)).not.toBeNull();
  });

  for (const scenario of ['trash-mode', 'trash-reparent', 'restore-mode', 'order-mode', 'move-mode'] as const) {
    for (const changeFirst of [false, true]) {
      test(`${scenario}, changeFirst=${changeFirst}`, async () => {
        const setup = new PageStore(fixture.db);
        await setup.updateInstanceConfig({agentEdits: 'direct'});
        const parent = await setup.upsertPage({data: emptyPageSnapshot()});
        const database = scenario === 'order-mode' ? await setup.createDatabase({pageId: parent.id}) : null;
        const child = database ? await setup.createRow(database.id, {}) : await setup.upsertPage({
          parentId: scenario === 'trash-reparent' ? null : parent.id, data: emptyPageSnapshot(),
        });
        const second = database ? await setup.createRow(database.id, {}) : scenario === 'move-mode'
          ? await setup.upsertPage({parentId: parent.id, data: emptyPageSnapshot()}) : null;
        const moved = scenario === 'move-mode' ? await setup.upsertPage({parentId: parent.id, data: emptyPageSnapshot()}) : null;
        if (moved) await setup.movePage(moved.id, parent.id, [child.id, second!.id, moved.id]);
        if (scenario === 'trash-reparent') await setup.setPageAgentEdits(child.id, 'suggest');
        if (scenario === 'restore-mode') await setup.deletePage(parent.id);
        const [operationDb, changeDb] = await fixture.participants(2);
        const [{pid: operationPid}] = await operationDb.query<{pid: number}>('SELECT pg_backend_pid() AS pid');
        const [{pid: changePid}] = await changeDb.query<{pid: number}>('SELECT pg_backend_pid() AS pid');
        const barrier = createBarrier(2);
        const faults: unknown[] = [];
        const wrapped = withQueryBarrier(changeFirst ? changeDb : operationDb, {
          barrier, matches: sql => changeFirst ? /UPDATE pages SET (agent_edits|parent_id)/.test(sql)
            : sql.includes('SELECT id, agent_edits FROM affected'),
          rendezvous: 'after-query', rendezvousTimeoutMs: 10_000, harnessFaults: faults,
        });
        const operation = new PageStore(changeFirst ? operationDb : wrapped);
        const change = changeFirst ? wrapped : changeDb;
        let operationFinished = false;
        let changeFinished = false;
        const mutate = async () => {
          try {
            if (scenario === 'move-mode') await operation.movePage(moved!.id, parent.id, [second!.id, child.id, moved!.id], token);
            else if (scenario === 'order-mode') await operation.reorderRows(database!.id, [second!.id, child.id], token);
            else if (scenario === 'restore-mode') await operation.restorePage(parent.id, token);
            else await operation.deletePage(parent.id, token);
            return 200;
          } catch (error) {
            if (typeof error === 'object' && error !== null && 'status' in error && error.status === 403) return 403;
            throw error;
          } finally { operationFinished = true; }
        };
        const alter = async () => {
          try {
            await change.begin(async tx => {
              if (scenario === 'trash-reparent') await tx.query('UPDATE pages SET parent_id = $1 WHERE id = $2', [parent.id, child.id]);
              // Legacy/racing policy state can exist after trash; fixture injection only.
              else await tx.query('UPDATE pages SET agent_edits = \'suggest\' WHERE id = $1', [child.id]);
            });
          } finally { changeFinished = true; }
        };
        const first = changeFirst ? alter() : mutate();
        let secondCall: Promise<unknown> | undefined;
        try {
          await until(async () => barrier.arrived === 1, 'first participant reaches policy/update barrier');
          secondCall = changeFirst ? mutate() : alter();
          expect(await blockedOrFinished(fixture.db, changeFirst ? operationPid : changePid,
            () => changeFirst ? operationFinished : changeFinished), 'competing write must wait for affected-row locks').toBe(true);
        } finally {
          await barrier.arriveAndWait();
          await Promise.allSettled([first, ...(secondCall ? [secondCall] : [])]);
        }
        expect(await (changeFirst ? secondCall : first)).toBe(changeFirst ? 403 : 200);
        expect(faults).toEqual([]);
        const reload = new PageStore(fixture.db);
        if (database) expect((await reload.listRows(database.id)).map(r => r.id)).toEqual(
          changeFirst ? [child.id, second!.id] : [second!.id, child.id]);
        else if (moved) expect((await reload.listPages()).filter(p => p.parentId === parent.id).map(p => p.id)).toEqual(
          changeFirst ? [child.id, second!.id, moved.id] : [second!.id, child.id, moved.id]);
        else expect(Boolean(await reload.getPage(parent.id))).toBe(scenario === 'restore-mode' ? !changeFirst : changeFirst);
      });
    }
  }

  for (const [shape, size] of Object.entries(trashAgentShapes)) for (let position = 0; position < size; position++) {
    for (const restoring of [false, true]) for (const changeFirst of [false, true]) {
      test(`dependency locks ${shape} position=${position} restore=${restoring} changeFirst=${changeFirst}`, async () => {
        const setup = new PageStore(fixture.db);
        await setup.updateInstanceConfig({agentEdits: 'direct'});
        const ids = await trashAgentShape(setup, shape as TrashAgentShape);
        if (restoring) await setup.deletePage(ids[0]);
        const [opDb, modeDb] = await fixture.participants(2);
        const [{pid: opPid}] = await opDb.query<{pid: number}>('SELECT pg_backend_pid() AS pid');
        const [{pid: modePid}] = await modeDb.query<{pid: number}>('SELECT pg_backend_pid() AS pid');
        const barrier = createBarrier(2), faults: unknown[] = [];
        const wrapped = withQueryBarrier(changeFirst ? modeDb : opDb, {barrier,
          matches: sql => changeFirst ? sql.startsWith('UPDATE pages SET agent_edits') : sql.includes('SELECT id, agent_edits FROM affected'),
          rendezvous: 'after-query', rendezvousTimeoutMs: 10000, harnessFaults: faults});
        let opDone = false, modeDone = false;
        const operate = async () => {
          try {
            const store = new PageStore(changeFirst ? opDb : wrapped);
            if (restoring) await store.restorePage(ids[0], token); else await store.deletePage(ids[0], token);
            return 200;
          } catch (error) {if ((error as {status?: number}).status === 403) return 403; throw error;}
          finally {opDone = true;}
        };
        const mode = async () => {
          try {
            // Inject a historical/concurrent policy state, even if the page is trashed.
            await (changeFirst ? wrapped : modeDb).begin(tx => tx.query('UPDATE pages SET agent_edits = \'suggest\' WHERE id = $1', [ids[position]]));
          } finally {modeDone = true;}
        };
        const first = changeFirst ? mode() : operate();
        let second: Promise<unknown> | undefined;
        try {
          await until(async () => barrier.arrived === 1, 'dependency policy lock');
          second = changeFirst ? operate() : mode();
          expect(await blockedOrFinished(fixture.db, changeFirst ? opPid : modePid, () => changeFirst ? opDone : modeDone)).toBe(true);
        } finally {await barrier.arriveAndWait(); await Promise.allSettled([first, ...(second ? [second] : [])]);}
        expect(await (changeFirst ? second : first)).toBe(changeFirst ? 403 : 200);
        expect(faults).toEqual([]);
        const rows = await fixture.db.query<{deleted_at: unknown}>('SELECT deleted_at FROM pages WHERE id = ANY($1)', [ids]);
        expect(rows.every(row => (row.deleted_at == null) === (restoring ? !changeFirst : changeFirst))).toBe(true);
      });
    }
  }

  // Y2: one race per lock, both orders. The instance-default cases wait only on
  // the settings row (FOR SHARE); the row-creation cases wait only on the
  // database row (the new row's foreign key takes KEY SHARE on it); the
  // child-creation case waits on the parent page row. The Idempotency-Key case
  // runs the same locks inside the outer transaction of `idempotentWrite`, the
  // store function the route calls for a keyed request (a savepoint). It is
  // driven at the store because this job does not build the packages `app.ts`
  // imports.
  for (const scenario of ['instance-default', 'row-created', 'child-created', 'hosted-row-created', 'idempotency-savepoint'] as const) {
    for (const changeFirst of [false, true]) {
      test(`Y2 ${scenario}, changeFirst=${changeFirst}`, async () => {
        const setup = new PageStore(fixture.db);
        const changesDefault = scenario === 'instance-default' || scenario === 'idempotency-savepoint';
        await setup.updateInstanceConfig({agentEdits: changesDefault ? 'direct' : 'suggest'});
        const root = await setup.upsertPage({data: emptyPageSnapshot()});
        await setup.setPageAgentEdits(root.id, 'direct');
        const database = scenario === 'row-created' || scenario === 'hosted-row-created'
          ? await setup.createDatabase({pageId: root.id}) : null;
        const child = database ? await setup.createRow(database.id, {}) : await setup.upsertPage({parentId: root.id, data: emptyPageSnapshot()});
        if (!changesDefault) await setup.setPageAgentEdits(child.id, 'direct');
        const second = database ? await setup.createRow(database.id, {}) : null;
        if (second) await setup.setPageAgentEdits(second.id, 'direct');
        const [operationDb, changeDb] = await fixture.participants(2);
        const [{pid: operationPid}] = await operationDb.query<{pid: number}>('SELECT pg_backend_pid() AS pid');
        const [{pid: changePid}] = await changeDb.query<{pid: number}>('SELECT pg_backend_pid() AS pid');
        const barrier = createBarrier(2);
        const faults: unknown[] = [];
        const wrapped = withQueryBarrier(changeFirst ? changeDb : operationDb, {
          barrier, matches: sql => changeFirst ? (changesDefault ? sql.startsWith('UPDATE settings SET value') : sql.includes('INSERT INTO pages'))
            : sql.includes('SELECT id, agent_edits FROM affected'),
          rendezvous: 'after-query', rendezvousTimeoutMs: 10_000, harnessFaults: faults,
        });
        let depthSeen = 0;
        const nesting = (db: Db, depth = 0): Db => ({query: (sql, args) => db.query(sql, args), close: () => db.close(),
          begin: (fn, options) => db.begin(tx => { depthSeen = Math.max(depthSeen, depth + 1); return fn(nesting(tx, depth + 1)); }, options),
        });
        const operation = new PageStore(nesting(changeFirst ? operationDb : wrapped));
        const change = changeFirst ? wrapped : changeDb;
        let operationFinished = false;
        let changeFinished = false;
        let newId: string | undefined;
        const mutate = async () => {
          try {
            if (scenario === 'idempotency-savepoint') return (await operation.idempotentWrite({
              actorScope: token.subject!, key: '018f90d8-4b62-7c31-9a2f-62c4d5ea3f17', fingerprint: 'y2', method: 'DELETE',
              normalizedTarget: `/api/pages/${root.id}`,
            }, async (store) => ({status: await store.deletePage(root.id, token) ? 204 : 404, body: null}))).status;
            if (scenario === 'row-created') await operation.reorderRows(database!.id, [second!.id, child.id], token);
            else await operation.deletePage(root.id, token);
            return 200;
          } catch (error) {
            if (typeof error === 'object' && error !== null && 'status' in error && error.status === 403) return 403;
            throw error;
          } finally { operationFinished = true; }
        };
        const alter = async () => {
          try {
            await change.begin(async tx => {
              const store = new PageStore(tx);
              if (changesDefault) await store.updateInstanceConfig({agentEdits: 'suggest'});
              else newId = (database ? await store.createRow(database.id, {})
                : await store.upsertPage({parentId: root.id, data: emptyPageSnapshot()})).id;
            });
          } finally { changeFinished = true; }
        };
        const first = changeFirst ? alter() : mutate();
        let secondCall: Promise<unknown> | undefined;
        try {
          await until(async () => barrier.arrived === 1, 'first creation/default participant reaches barrier');
          secondCall = changeFirst ? mutate() : alter();
          expect(await blockedOrFinished(fixture.db, changeFirst ? operationPid : changePid,
            () => changeFirst ? operationFinished : changeFinished), 'creation/default change must wait for its own protecting lock').toBe(true);
        } finally {
          await barrier.arriveAndWait();
          await Promise.allSettled([first, ...(secondCall ? [secondCall] : [])]);
        }
        expect(await (changeFirst ? secondCall : first)).toBe(changeFirst ? 403 : scenario === 'idempotency-savepoint' ? 204 : 200);
        expect(faults).toEqual([]);
        if (scenario === 'idempotency-savepoint') expect(depthSeen).toBeGreaterThanOrEqual(2);
        const reload = new PageStore(fixture.db);
        if (scenario === 'row-created') expect((await reload.listRows(database!.id)).map(r => r.id)).toEqual(
          changeFirst ? [child.id, second!.id, newId] : [second!.id, child.id, newId]);
        else expect(Boolean(await reload.getPage(root.id))).toBe(changeFirst);
        if (newId) expect((await fixture.db.query<{deleted_at: unknown}>('SELECT deleted_at FROM pages WHERE id = $1', [newId]))[0].deleted_at).toBeNull();
      });
    }
  }

  for (const operation of ['trash', 'root move'] as const) {
    test(`an unrelated human page save completes while token ${operation} is paused`, async () => {
      const setup = new PageStore(fixture.db);
      await setup.updateInstanceConfig({agentEdits: 'direct'});
      const root = await setup.upsertPage({data: emptyPageSnapshot()});
      const unrelated = await setup.upsertPage({data: emptyPageSnapshot()});
      const shifted = await setup.upsertPage({data: emptyPageSnapshot()});
      await setup.movePage(root.id, null, [unrelated.id, shifted.id, root.id]);
      const [tokenDb, humanDb] = await fixture.participants(2);
      const barrier = createBarrier(2);
      const faults: unknown[] = [];
      const store = new PageStore(withQueryBarrier(tokenDb, {
        barrier, matches: sql => sql.includes('SELECT id, agent_edits FROM affected'),
        rendezvous: 'after-query', rendezvousTimeoutMs: 10_000, harnessFaults: faults,
      }));
      // The root move renumbers `shifted` and names `unrelated` at its unchanged
      // index: the unrelated root is in the supplied order yet must stay unlocked.
      const pending = operation === 'trash' ? store.deletePage(root.id, token)
        : store.movePage(root.id, null, [unrelated.id, root.id, shifted.id], token);
      let saving: Promise<unknown> | undefined;
      let saved = false;
      try {
        await until(async () => barrier.arrived === 1, 'token policy read');
        saving = new PageStore(humanDb).upsertPage({id: unrelated.id, name: 'human saved', data: emptyPageSnapshot()})
          .then(() => { saved = true; });
        await until(async () => saved, 'unrelated human save commits before token is released');
        expect((await new PageStore(fixture.db).getPage(unrelated.id))?.name).toBe('human saved');
      } finally {
        await barrier.arriveAndWait();
        await Promise.allSettled([pending, ...(saving ? [saving] : [])]);
      }
      expect(await pending).toBeTruthy();
      expect(faults).toEqual([]);
      if (operation === 'root move') {
        const roots = (await new PageStore(fixture.db).listPages()).filter(page => page.parentId == null).map(page => page.id);
        expect(roots).toEqual([unrelated.id, root.id, shifted.id]);
      }
    });
  }

  test('Y3 two token root moves that each keep suggest siblings in order cannot combine into a swap', async () => {
    // Root siblings have no parent row. Each move alone passes nothing: the first
    // pulls q down to 1 (p is at 0), the second pushes p up to 2 (q is at 20).
    // Their row sets are disjoint, so only the root-order lock keeps the second
    // from deciding on the order the first is about to change.
    const setup = new PageStore(fixture.db);
    await setup.updateInstanceConfig({agentEdits: 'direct'});
    const [a0, p, q, x1, x2] = [
      await setup.upsertPage({data: emptyPageSnapshot()}), await setup.upsertPage({data: emptyPageSnapshot()}),
      await setup.upsertPage({data: emptyPageSnapshot()}), await setup.upsertPage({data: emptyPageSnapshot()}),
      await setup.upsertPage({data: emptyPageSnapshot()}),
    ];
    for (const [page, position] of [[a0, -3], [p, 0], [q, 20], [x1, 30], [x2, 31]] as const) {
      await fixture.db.query('UPDATE pages SET position = $2 WHERE id = $1', [page.id, position]);
    }
    await setup.setPageAgentEdits(p.id, 'suggest');
    await setup.setPageAgentEdits(q.id, 'suggest');
    const [firstDb, secondDb] = await fixture.participants(2);
    const [{pid: secondPid}] = await secondDb.query<{pid: number}>('SELECT pg_backend_pid() AS pid');
    const barrier = createBarrier(2);
    const faults: unknown[] = [];
    const first = new PageStore(withQueryBarrier(firstDb, {
      barrier, matches: sql => sql.includes('SELECT id, agent_edits FROM affected'),
      rendezvous: 'after-query', rendezvousTimeoutMs: 10_000, harnessFaults: faults,
    })).movePage(x1.id, null, [x1.id, q.id], token).then(() => 200);
    let second: Promise<number> | undefined;
    let secondFinished = false;
    try {
      await until(async () => barrier.arrived === 1, 'first token move reaches its policy read');
      second = new PageStore(secondDb).movePage(x2.id, null, [a0.id, x2.id, p.id], token).then(() => 200, (error: unknown) => {
        if (typeof error === 'object' && error !== null && 'status' in error && error.status === 403) return 403;
        throw error;
      }).finally(() => { secondFinished = true; });
      expect(await blockedOrFinished(fixture.db, secondPid, () => secondFinished),
        'second token root move must wait for the first').toBe(true);
    } finally {
      await barrier.arriveAndWait();
      await Promise.allSettled([first, ...(second ? [second] : [])]);
    }
    expect(await first).toBe(200);
    expect(await second).toBe(403);
    expect(faults).toEqual([]);
    const roots = (await new PageStore(fixture.db).listPages()).map(page => page.id);
    expect(roots.indexOf(p.id)).toBeLessThan(roots.indexOf(q.id));
  });

  for (const victim of ['token', 'human'] as const) {
    test(`Y4 forced human move deadlock, ${victim} detects first`, async () => {
      // Token: locks its set in id order (parent, then moved). Human move of
      // `moved` under `parent`: its ancestry guard now asks for KEY SHARE
      // before UPDATE. Pin moved before that guard to force the same real cycle.
      const setup = new PageStore(fixture.db);
      await setup.updateInstanceConfig({agentEdits: 'direct'});
      const parent = await setup.upsertPage({id: '00000000-0000-4000-8000-000000000001', data: emptyPageSnapshot()});
      const moved = await setup.upsertPage({id: '00000000-0000-4000-8000-000000000002', data: emptyPageSnapshot()});
      await setup.movePage(parent.id, null, [moved.id, parent.id]);
      const [tokenDb, humanDb] = await fixture.participants(2);
      const barrier = createBarrier(2);
      const seen = {token: 0, human: 0};
      const deadlockAttempts: Record<'token' | 'human', number[]> = {token: [], human: []};
      const coordinate = (db: Db, actor: 'token' | 'human'): Db => {
        let paused = false, attempt = 0;
        const wrap = (inner: Db): Db => ({
          query: async (sql, params) => {
            try {
              const matches = actor === 'token' ? sql.startsWith('SELECT id FROM pages WHERE id = ANY') && sql.includes('FOR UPDATE')
                : sql.startsWith('WITH RECURSIVE ancestors(id)');
              if (!paused && matches) {
                paused = true;
                await inner.query(`SET LOCAL deadlock_timeout = '${victim === actor ? '500ms' : '10s'}'`);
                // Pin the first lock each real path takes, then let both real
                // statements ask for the other's row. The pause is one-shot: a
                // token retry runs without pausing again.
                await inner.query('SELECT id FROM pages WHERE id = $1 FOR UPDATE', [actor === 'token' ? parent.id : moved.id]);
                const waiting = barrier.arriveAndWait();
                await until(async () => barrier.arrived === 2, 'both deadlock participants hold their first row');
                await waiting;
              }
              return await inner.query(sql, params);
            } catch (error) {
              if (typeof error === 'object' && error !== null && 'code' in error && error.code === '40P01') {seen[actor]++; deadlockAttempts[actor].push(attempt);}
              throw error;
            }
          }, begin: (fn, options) => {if (inner === db) attempt++; return inner.begin(tx => fn(wrap(tx)), options);}, close: () => inner.close(),
        });
        return wrap(db);
      };
      // An HTTPException is an answer the route returns as is; anything else
      // reaches the route's generic handler and becomes a 500.
      const outcome = (call: Promise<unknown>) => call.then(() => 'done', (error: unknown) => {
        if (typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number') return `http ${error.status}`;
        if (typeof error === 'object' && error !== null && 'code' in error) return `database error ${String(error.code)}`;
        throw error;
      });
      const [tokenOutcome, humanOutcome] = await Promise.all([
        outcome(new PageStore(coordinate(tokenDb, 'token')).movePage(parent.id, null, [parent.id, moved.id], token)),
        outcome(new PageStore(coordinate(humanDb, 'human')).movePage(moved.id, parent.id, [moved.id])),
      ]);
      process.stdout.write(`Y4 ${victim}-first: token=${tokenOutcome}, human=${humanOutcome}, deadlocks=${JSON.stringify(seen)}\n`);
      // The side with the short deadlock_timeout is the one Postgres aborts.
      expect(seen[victim]).toBeGreaterThan(0);
      expect(deadlockAttempts[victim]).toEqual([1]);
      const reload = new PageStore(fixture.db);
      if (victim === 'token') {
        // The token retried behind the human move. Its order now names a page
        // that is no longer a root sibling.
        expect(humanOutcome).toBe('done');
        expect(tokenOutcome).toBe('http 400');
        expect((await reload.getPage(moved.id))?.parentId ?? null).toBe(parent.id);
      } else {
        // The human victim now retries in a fresh transaction.
        expect(humanOutcome).toBe('done');
        expect(tokenOutcome).toBe('done');
        expect((await reload.getPage(moved.id))?.parentId ?? null).toBe(parent.id);
        expect((await reload.listPages()).filter(page => page.parentId == null).map(page => page.id)).toEqual([parent.id]);
        const state = () => fixture.db.query('SELECT id, parent_id, position FROM pages ORDER BY id');
        const retried = await state();
        // Reset the same fixture and replay the successful serial order without faults.
        await reload.movePage(moved.id, null, [moved.id, parent.id]);
        await reload.movePage(parent.id, null, [parent.id, moved.id], token);
        await reload.movePage(moved.id, parent.id, [moved.id]);
        expect(await state()).toEqual(retried);
      }
    });
  }
});
