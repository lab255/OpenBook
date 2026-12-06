import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {PageStore} from './store';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {WritePathRace} from './testUtils/writePathRace';
import {runConcurrently} from './testUtils/concurrency';
import {externalPgUrl, provisionPostgres, type ProvisionedPostgresDb} from './ledgerFixtureSeed';
import {trashRaceWriters, trashWriteRace, boundaryRaceWriters, boundaryTrashRace} from './testUtils/trashedPageRace';
const url = externalPgUrl();
if (!url) process.stderr.write('[A11] Postgres races skipped: set OPENBOOK_TEST_DATABASE_URL.\n');
test('A11 Postgres is configured when required by CI', () => {
  if (process.env.OPENBOOK_REQUIRE_CONCURRENCY_PG === '1') expect(url).not.toBeNull();
});
describe.skipIf(url === null)('A11 real Postgres trash/write atomicity', () => {
  let fixture: ProvisionedPostgresDb;
  beforeEach(async () => { fixture = await provisionPostgres(url!, 'ob_cwd11_'); });
  afterEach(async () => { await fixture?.destroy(); });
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
  test('trash commits between a snapshot prior read and its UPSERT; speculative history rolls back', async () => {
    const store = new PageStore(fixture.db);
    const page = await store.upsertPage({name: 'before', data: emptyPageSnapshot()});
    const faults: unknown[] = [];
    const race = new WritePathRace(faults);
    const [db] = await fixture.participants(1);
    const writer = new PageStore(race.wrap(db!, {
      actor: 'save', matches: /^SELECT data FROM pages WHERE id = \$1/,
      pause: async () => { race.release('read'); await race.wait('trashed'); },
    }));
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

  test('mirror import preserves its edit in a conflict copy when trash wins after its read', async () => {
    const store = new PageStore(fixture.db);
    const page = await store.upsertPage({name: 'before', data: emptyPageSnapshot()});
    const data = {...emptyPageSnapshot(), editorjs: {blocks: [{type: 'paragraph', data: {text: 'disk'}}]}};
    const faults: unknown[] = [];
    const race = new WritePathRace(faults);
    const [db] = await fixture.participants(1);
    const writer = new PageStore(race.wrap(db!, {
      actor: 'import', matches: /^SELECT id, name, data, database_id, parent_id, properties, created_at, updated_at,/,
      pause: async () => { race.release('read'); await race.wait('trashed'); },
    }));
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

});
