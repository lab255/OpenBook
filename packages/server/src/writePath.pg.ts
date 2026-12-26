import {databaseRevisionRace} from './testUtils/databaseRevision';
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {emptyPageSnapshot, type PageSnapshot, type Principal} from '@book.dev/sdk';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {PageStore} from './store';
import {contendedPageLock} from './testUtils/contendedPageLock';
import {runConcurrently, createBarrier, withQueryBarrier} from './testUtils/concurrency';
import {WritePathRace, withLockingReadMutation} from './testUtils/writePathRace';

const url = externalPgUrl();
const required = process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1';
const faults: unknown[] = [];
if (!url && !required) {
  process.stderr.write('[VER-1] Postgres suite SKIPPED: set OPENBOOK_TEST_DATABASE_URL; CI requires it.\n');
}
test('VER-1 Postgres is present when required by CI', () => {
  if (required) expect(url, 'OPENBOOK_REQUIRE_CONCURRENCY_PG=1 requires a database URL').not.toBeNull();
});

const snapshot = (text: string): PageSnapshot => ({
  ...emptyPageSnapshot(),
  editorjs: {blocks: [{id: 'b', type: 'paragraph', data: {text}}]},
});
const author = (name: string): Principal => ({
  kind: 'user',
  subject: `https://verify.example#${name}`,
  issuer: 'https://verify.example',
  name,
  verifiedVia: 'jws',
});
function observed(race: WritePathRace, actors: string[]): void {
  // Locking fixes deliberately bypass the stale-read schedule. In that case,
  // the assertion about the wrong final state below must diagnose the repair.
  if (!race.lockingReads.length) expect([...race.matched].sort()).toEqual(actors.sort());
}

describe.skipIf(url === null)('VER-1 real Postgres write path', () => {
  let fixture: ProvisionedPostgresDb;
  beforeEach(async () => {
    try {
      fixture = await provisionPostgres(url!, 'ob_cwd11_');
    } catch (error) {
      faults.push(error);
      throw error;
    }
  });
  test('database revision protects collaboration across independent connections', async () => {
    const [first, second] = await fixture.participants(2);
    await databaseRevisionRace(first, second);
  });

  afterEach(async () => {
    try {
      await fixture?.destroy();
    } catch (error) {
      faults.push(error);
      throw error;
    }
  });

  test('W5 two same-key claimants wait and return one persisted response', async () => {
    const race = new WritePathRace(faults);
    const participants = await fixture.participants(2);
    const stores = participants.map((db, i) => new PageStore(race.wrap(db, {
      actor: String(i),
      matches: /^INSERT INTO idempotency_responses\b/i,
      phase: 'before',
      pause: () => race.meet(String(i), String(1 - i)),
    })));
    let executions = 0;
    const request = {
      actorScope: 'verify',
      key: '018f90d8-4b62-7c31-9a2f-62c4d5ea3f17',
      fingerprint: 'same',
      method: 'POST',
      normalizedTarget: '/verify',
    };
    const results = await runConcurrently(stores.map(store => async () => {
      try {
        return await store.idempotentWrite(request, async active => {
          executions++;
          await active.setSetting('effect', 1);
          return {status: 201, body: {id: 'one'}};
        });
      } catch (error) {
        race.cancelPauses();
        throw error;
      }
    }), faults);
    observed(race, ['0', '1']);
    expect(executions).toBe(1);
    expect(results.map(result => result.body)).toEqual([{id: 'one'}, {id: 'one'}]);
    expect(results.filter(result => result.replayed)).toHaveLength(1);
    expect(await new PageStore(fixture.db).getSetting('effect')).toBe(1);
  });

  async function stampScenario(unlockedMain = false, first = 0): Promise<void> {
    const Store = unlockedMain ? (await import('virtual:revision-main-store')).PageStore : PageStore;
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'stamp', data: snapshot('old')}, author('seed'));
    const race = new WritePathRace(faults);
    const participants = await fixture.participants(2);
    const contention = unlockedMain ? undefined : contendedPageLock(fixture.db, participants, first);
    const stores = participants.map((db, i) => {
      if (contention) return new Store(contention.dbs[i]);
      const coordinated = race.wrap(db, {
        actor: String(i),
        matches: /^SELECT data FROM pages WHERE id = \$1\b/i,
        pause: async () => {
          await race.meet(String(i), String(1 - i));
          if (i === 1) await race.wait('first committed');
        },
      });
      return new Store(coordinated);
    });
    const results = await runConcurrently(stores.map((store, i) => async () => {
      try {
        return await store.upsertPage(
          {id: page.id, name: page.name, data: snapshot('same new content')},
          author(i === 0 ? 'first' : 'second'),
        );
      } finally {
        if (i === 0) race.release('first committed');
      }
    }), faults);
    if (contention) contention.assert(); else observed(race, ['0', '1']);
    const message = 'W8-STAMP stable authorship';
    if (unlockedMain) {
      expect(results[0]!.data.authors).not.toEqual(results[1]!.data.authors);
      expect((await new PageStore(fixture.db).getPage(page.id))!.data.authors).toEqual([['b', author('second').subject]]);
    }
    expect(results[0]!.data.authors, message).toEqual(results[1]!.data.authors);
    const fresh = (await new PageStore(fixture.db).getPage(page.id))!;
    expect(fresh.data.authors, message).toEqual(results[0]!.data.authors);
  }

  test.each([0, 1])('W8-STAMP contended identical saves retain stable authorship on reload, first=%s', first => stampScenario(false, first), 20_000);

  test('W8-STAMP extracted-main mutation violates stable authorship', async () => {
    await expect(stampScenario(true)).rejects.toThrow('W8-STAMP stable authorship');
  });

  async function checkpointScenario(lockPrior = false): Promise<void> {
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'before', data: emptyPageSnapshot()});
    const [a, b] = await fixture.participants(2);
    const race = new WritePathRace(faults);
    const coordinated = race.wrap(a!, {
      actor: 'checkpoint',
      matches: /^SELECT name, data FROM pages WHERE id = \$1\b/i,
      pause: async () => {
        race.release('read');
        await race.wait('metadata committed');
      },
    });
    const checkpoint = new PageStore(lockPrior
      ? withLockingReadMutation(coordinated, /^SELECT name, data FROM pages WHERE id = \$1\b/i)
      : coordinated);
    await runConcurrently<unknown>([
      () => checkpoint.saveServerDoc(page.id, {blocks: []}, new Map()),
      async () => {
        await race.wait('read');
        try {
          const active = new PageStore(b!);
          await active.renamePage(page.id, 'after');
          await active.upsertPage({
            id: page.id,
            name: 'after',
            data: {...emptyPageSnapshot(), values: [['facet', 'new']], names: [['facet', 'new-name']]},
          });
        } finally {
          race.release('metadata committed');
        }
      },
    ], faults);
    observed(race, ['checkpoint']);
    const message = 'W8-CHECKPOINT fixed? Remove the registry row and retain concurrent metadata.';
    const fresh = (await new PageStore(fixture.db).getPage(page.id))!;
    expect(fresh.name, message).toBe('before');
    expect(fresh.data.values, message).toEqual([]);
    expect(fresh.data.names, message).toEqual([]);
  }

  test('KNOWN VIOLATION W8-CHECKPOINT checkpoint overwrites name and other snapshot facets', () => checkpointScenario());

  test('W8-CHECKPOINT FOR UPDATE mutation reaches the fixed-state message without hanging', async () => {
    await expect(checkpointScenario(true)).rejects.toThrow('W8-CHECKPOINT fixed?');
  });

  async function coalesceScenario(unlockedMain = false, first = 0): Promise<void> {
    const Store = unlockedMain ? (await import('virtual:revision-main-store')).PageStore : PageStore;
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'versions', data: snapshot('old')});
    const race = new WritePathRace(faults);
    const participants = await fixture.participants(2);
    const contention = unlockedMain ? undefined : contendedPageLock(fixture.db, participants, first);
    const stores = participants.map((db, i) => {
      if (contention) return new Store(contention.dbs[i]);
      const coordinated = race.wrap(db, {
        actor: String(i),
        matches: /^INSERT INTO page_versions\b/i,
        pause: () => race.meet(String(i), String(1 - i)),
      });
      return new Store(coordinated);
    });
    await runConcurrently(stores.map((store, i) => () => store.upsertPage({
      id: page.id,
      name: page.name,
      data: snapshot(`writer${i}`),
    })), faults);
    if (contention) contention.assert(); else observed(race, ['0', '1']);
    const fresh = new PageStore(fixture.db);
    const versions = await fresh.listPageVersions(page.id);
    if (unlockedMain) expect(versions).toHaveLength(2);
    for (const version of versions) {
      expect((await fresh.getPageVersion(page.id, version.id))!.data).toEqual(page.data);
    }
    expect(versions, 'W8-COALESCE one capture').toHaveLength(1);
  }

  test.each([0, 1])('W8-COALESCE contended captures retain one prior version on reload, first=%s', first => coalesceScenario(false, first), 20_000);

  test('W8-COALESCE extracted-main mutation duplicates the prior version', async () => {
    await expect(coalesceScenario(true)).rejects.toThrow('W8-COALESCE one capture');
  });

  test('W8 restore reads the current trash batch at UPDATE time (example, not a proof)', async () => {
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'restore', data: emptyPageSnapshot()});
    const child = await setup.upsertPage({name: 'child', parentId: page.id, data: emptyPageSnapshot()});
    await setup.deletePage(page.id);
    const [a, b] = await fixture.participants(2);
    const race = new WritePathRace(faults);
    const stale = new PageStore(race.wrap(a!, {
      actor: 'restore',
      matches: /^SELECT deleted_at FROM pages WHERE id = \$1\b/i,
      pause: async () => {
        race.release('read');
        await race.wait('retrash committed');
      },
    }));
    await runConcurrently<unknown>([
      () => stale.restorePage(page.id),
      async () => {
        await race.wait('read');
        try {
          const active = new PageStore(b!);
          await active.restorePage(page.id);
          await active.deletePage(page.id);
        } finally {
          race.release('retrash committed');
        }
      },
    ], faults);
    observed(race, ['restore']);
    const fresh = new PageStore(fixture.db);
    const rootVisible = await fresh.getPage(page.id) !== null;
    const childVisible = await fresh.getPage(child.id) !== null;
    expect(rootVisible).toBe(childVisible);
    // A locking implementation may legitimately serialize restore before retrash.
    if (!race.lockingReads.length) {
      expect(rootVisible).toBe(true);
      expect(childVisible).toBe(true);
    }
  });

  for (const reverse of [false, true]) test(`W3-PG opposite concurrent moves preserve a forest${reverse ? ' (reverse order)' : ''}`, async () => {
    const setup = new PageStore(fixture.db);
    const pages = await Promise.all(['a', 'b'].map(name => setup.upsertPage({name, data: emptyPageSnapshot()})));
    const participants = await fixture.participants(2);
    const pids = await Promise.all(participants.map(async db => (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid));
    const first = reverse ? 1 : 0, second = 1 - first;
    const barrier = createBarrier(2), checked = new Set<number>();
    const waitFor = async (check: () => Promise<boolean>) => {
      const end = Date.now() + 10000;
      while (!await check()) {if (Date.now() > end) throw new Error('forced opposite-move schedule timed out'); await new Promise(r => setTimeout(r, 10));}
    };
    const stores = participants.map((db, i) => {
      let paused = false;
      return new PageStore(withQueryBarrier(db, {barrier, harnessFaults: faults, rendezvous: 'after-query', rendezvousTimeoutMs: 15000,
        matches: sql => {
          if (!sql.includes('SELECT id FROM subtree WHERE id = $2')) return false;
          checked.add(i);
          if (i !== first || paused) return false;
          paused = true; return true;
        },
      }));
    });
    const run = async (i: number) => {
      try {return await stores[i].movePage(pages[i]!.id, pages[1 - i]!.id, []);}
      catch (error) {if ((error as {status?: number}).status === 409) return null; throw error;}
    };
    const pending = [run(first)];
    try {
      await waitFor(async () => barrier.arrived === 1);
      pending.push(run(second));
      await waitFor(async () => (await fixture.db.query<{blockers: number[]}>('SELECT pg_blocking_pids($1) AS blockers', [pids[second]]))[0].blockers.includes(pids[first]));
    } finally {
      while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();
      await Promise.allSettled(pending);
    }
    const results = await Promise.all(pending);
    expect([...checked].sort()).toEqual([0, 1]);
    const fresh = new PageStore(fixture.db);
    const reloaded = await Promise.all(pages.map(page => fresh.getPage(page.id)));
    expect(results.some(result => result === null)).toBe(true);
    expect(reloaded.map(page => page!.parentId)).not.toEqual([pages[1]!.id, pages[0]!.id]);
  });
});

test('VER-1 harness observed no infrastructure faults', () => expect(faults).toEqual([]));
