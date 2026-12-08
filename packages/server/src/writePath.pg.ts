import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {emptyPageSnapshot, type PageSnapshot, type Principal} from '@book.dev/sdk';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {PageStore} from './store';
import {runConcurrently} from './testUtils/concurrency';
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

  async function stampScenario(lockPrior = false): Promise<void> {
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'stamp', data: snapshot('old')}, author('seed'));
    const race = new WritePathRace(faults);
    const participants = await fixture.participants(2);
    const stores = participants.map((db, i) => {
      const coordinated = race.wrap(db, {
        actor: String(i),
        matches: /^SELECT data FROM pages WHERE id = \$1\b/i,
        pause: async () => {
          await race.meet(String(i), String(1 - i));
          if (i === 1) await race.wait('first committed');
        },
      });
      return new PageStore(lockPrior
        ? withLockingReadMutation(coordinated, /^SELECT data FROM pages WHERE id = \$1\b/i)
        : coordinated);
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
    observed(race, ['0', '1']);
    const message = 'W8-STAMP fixed? Remove the registry row and assert stable authorship.';
    expect(results[0]!.data.authors, message).not.toEqual(results[1]!.data.authors);
    const fresh = (await new PageStore(fixture.db).getPage(page.id))!;
    expect(fresh.data.authors, message).toEqual([['b', author('second').subject]]);
  }

  test('KNOWN VIOLATION W8-STAMP concurrent identical content is reattributed', () => stampScenario());

  test('W8-STAMP FOR UPDATE mutation reaches the fixed-state message without hanging', async () => {
    await expect(stampScenario(true)).rejects.toThrow('W8-STAMP fixed?');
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

  async function coalesceScenario(lockPrior = false): Promise<void> {
    const setup = new PageStore(fixture.db);
    const page = await setup.upsertPage({name: 'versions', data: snapshot('old')});
    const race = new WritePathRace(faults);
    const participants = await fixture.participants(2);
    const stores = participants.map((db, i) => {
      const coordinated = race.wrap(db, {
        actor: String(i),
        matches: /^INSERT INTO page_versions\b/i,
        pause: () => race.meet(String(i), String(1 - i)),
      });
      return new PageStore(lockPrior
        ? withLockingReadMutation(coordinated, /^SELECT data FROM pages WHERE id = \$1\b/i)
        : coordinated);
    });
    await runConcurrently(stores.map((store, i) => () => store.upsertPage({
      id: page.id,
      name: page.name,
      data: snapshot(`writer${i}`),
    })), faults);
    observed(race, ['0', '1']);
    const fresh = new PageStore(fixture.db);
    const versions = await fresh.listPageVersions(page.id);
    expect(versions, 'W8-COALESCE fixed? Remove the registry row and require one capture.').toHaveLength(2);
    for (const version of versions) {
      expect((await fresh.getPageVersion(page.id, version.id))!.data).toEqual(page.data);
    }
  }

  test('KNOWN VIOLATION W8-COALESCE two capture statements duplicate a prior version', () => coalesceScenario());

  test('W8-COALESCE FOR UPDATE mutation reaches the fixed-state message without hanging', async () => {
    await expect(coalesceScenario(true)).rejects.toThrow('W8-COALESCE fixed?');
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

  test('W3-PG opposite concurrent moves preserve a forest', async () => {
    const setup = new PageStore(fixture.db);
    const pages = await Promise.all(['a', 'b'].map(name =>
      setup.upsertPage({name, data: emptyPageSnapshot()})));
    const race = new WritePathRace(faults);
    const participants = await fixture.participants(2);
    const stores = participants.map((db, i) => new PageStore(race.wrap(db, {
      actor: String(i),
      matches: /^WITH RECURSIVE subtree AS .*SELECT id FROM subtree WHERE id = \$2\b/i,
      pause: () => race.meet(String(i), String(1 - i)),
    })));
    const results = await runConcurrently(stores.map((store, i) => async () => {
      try {return await store.movePage(pages[i]!.id, pages[1 - i]!.id, []);}
      catch (error) {if ((error as {status?: number}).status === 409) return null; throw error;}
    }), faults);
    observed(race, ['0', '1']);
    const fresh = new PageStore(fixture.db);
    const reloaded = await Promise.all(pages.map(page => fresh.getPage(page.id)));
    expect(results.some(result => result === null)).toBe(true);
    expect(reloaded.map(page => page!.parentId)).not.toEqual([pages[1]!.id, pages[0]!.id]);
  });
});

test('VER-1 harness observed no infrastructure faults', () => expect(faults).toEqual([]));
