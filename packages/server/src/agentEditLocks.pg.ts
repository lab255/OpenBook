import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {emptyPageSnapshot, type Principal} from '@book.dev/sdk';
import type {Db} from './db';
import {PageStore} from './store';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {createBarrier, withQueryBarrier} from './testUtils/concurrency';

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
              else await new PageStore(tx).setPageAgentEdits(child.id, 'suggest');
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

  test('an unrelated human page save completes while token trash is paused', async () => {
    const setup = new PageStore(fixture.db);
    await setup.updateInstanceConfig({agentEdits: 'direct'});
    const root = await setup.upsertPage({data: emptyPageSnapshot()});
    const unrelated = await setup.upsertPage({data: emptyPageSnapshot()});
    const [tokenDb, humanDb] = await fixture.participants(2);
    const barrier = createBarrier(2);
    const faults: unknown[] = [];
    const store = new PageStore(withQueryBarrier(tokenDb, {
      barrier, matches: sql => sql.includes('SELECT id, agent_edits FROM affected'),
      rendezvous: 'after-query', rendezvousTimeoutMs: 10_000, harnessFaults: faults,
    }));
    const pending = store.deletePage(root.id, token);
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
    expect(await pending).toBe(true);
    expect(faults).toEqual([]);
  });
});
