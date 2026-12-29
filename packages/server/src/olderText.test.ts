import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import * as Y from 'yjs';
import {appendTextToSnapshot, emptyPageSnapshot, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {convertLegacyPage, createSeededDoc, encodeSnapshot, migrateLegacyBlocks} from '@book.dev/ui/verification';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {startServer, type RunningServer} from './server';
import {PageStore} from './store';

/*
 * Up to 4.6.3, accepting a suggestion on a closed page in the old format started from an empty
 * document. The older text stayed on the page, out of sight, and the next save wrote over it.
 * From then on only a version has it, and that version must outlive the clean-up.
 */
const old = (...texts: string[]): PageSnapshot => ({...emptyPageSnapshot(), editorjs: {blocks: texts.map((text, i) => ({id: `o${i}`, type: 'paragraph', data: {text}}))}});
const OLD = old('Older words', 'More of them');
const add = (doc: Y.Doc, text: string): Y.Doc => {
  doc.getArray('blocks').push([new Y.Map<unknown>([['id', `b-${text}`], ['type', 'paragraph'], ['text', new Y.Text(text)]])]);
  return doc;
};
/** What accepting a suggestion stored: the page as it was, and a document without its text. */
const accepted = (doc: Y.Doc, page = OLD): PageSnapshot => ({...page, editor: 'blocks', blockdoc: encodeSnapshot(doc)});
/** What an editor saves, in every version: a copy of the document's own blocks. */
const edited = (doc: Y.Doc): PageSnapshot => {
  const blockdoc = encodeSnapshot(doc);
  return {...emptyPageSnapshot(), editor: 'blocks', blockdoc, editorjs: {blocks: blockdoc.blocks.map(({id, text}) => ({id, type: 'paragraph', data: {text: (text ?? []).map((run) => run.t).join('')}}))}};
};

let db: PgliteDb, store: PageStore, app: ReturnType<typeof createApp>, page: StoredPage;
const save = async (data: PageSnapshot) => { page = await store.upsertPage({id: page.id, name: 'Old', data, expectedRev: page.rev, revisionAware: true}); };
const versions = () => db.query<{id: string; data: PageSnapshot; kept: boolean}>(
  'SELECT id, data, COALESCE(protected_until = \'infinity\', false) AS kept FROM page_versions WHERE page_id = $1 ORDER BY created_at DESC, id DESC', [page.id]);
const holders = async () => (await versions()).filter(({data}) => JSON.stringify(data).includes('Older words'));
/** Months pass and the page is edited a lot: everything but the newest three may go. */
const yearLater = async (doc: Y.Doc) => {
  for (let i = 0; i < 5; i++) {
    await db.query('UPDATE page_versions SET created_at = created_at - interval \'60 days\' WHERE page_id = $1', [page.id]);
    await save(edited(add(doc, `Edit ${i}`)));
  }
  await db.query('UPDATE page_versions SET created_at = created_at - interval \'100 days\' WHERE page_id = $1', [page.id]);
};
/** 4.6.3's clean-up, on the same library. */
const prune463 = () => db.query(`DELETE FROM page_versions
  WHERE (protected_until IS NULL OR protected_until <= now()) AND id IN (
    SELECT id FROM (SELECT id, created_at, ROW_NUMBER() OVER (PARTITION BY page_id ORDER BY created_at DESC) AS rn FROM page_versions) ranked
    WHERE rn > 3 AND created_at <= now() - interval '90 days')`);

beforeAll(async () => {
  db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate();
  app = createApp(store, undefined, new PageHub());
});
afterAll(async () => { await db.close(); });
beforeEach(async () => { page = await store.upsertPage({name: 'Old', data: OLD}); });

describe('a version that alone holds older text', () => {
  it('is made by the save that writes over the text, however soon it comes, and is kept for good', async () => {
    const doc = add(new Y.Doc(), 'Accepted');
    await save(accepted(doc));
    expect((await versions()).map(({kept}) => kept)).toEqual([false]); // the text is still on the page
    await save(edited(add(doc, 'First edit'))); // within the 45 seconds that share a version
    expect(JSON.stringify(page.data)).not.toContain('Older words');
    const [kept] = await versions();
    expect(kept.kept).toBe(true); expect(kept.data.editorjs).toEqual(OLD.editorjs);

    await yearLater(doc);
    await prune463();
    await store.prunePageVersions();
    expect((await holders()).map(({id}) => id)).toEqual([kept.id]);
    expect((await versions()).length).toBe(4); // it doesn't hold back the rest
    expect(await store.getPageVersion(page.id, kept.id)).toMatchObject({data: {editorjs: OLD.editorjs}});
  });

  it('is made once, also when a 4.6.3 device or an older one saves', async () => {
    const doc = add(new Y.Doc(), 'Accepted');
    const put = async (data: PageSnapshot) => {
      const answer = await app.request(`/api/pages/${page.id}`, {method: 'PUT', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1'}, body: JSON.stringify({name: 'Old', data})});
      expect(answer.status).toBe(200);
    };
    await put(accepted(doc));
    await put(edited(add(doc, 'One')));
    await put(edited(add(doc, 'Two')));
    expect((await versions()).map(({kept}) => kept)).toEqual([true, false]);
  });

  it('is found by the clean-up on a page that lost its text before', async () => {
    const doc = add(new Y.Doc(), 'Accepted');
    await save(accepted(doc));
    await save(edited(add(doc, 'First edit')));
    // As every version up to now left it: nothing is protected, and one of the two is there.
    await db.query('UPDATE page_versions SET protected_until = NULL WHERE page_id = $1', [page.id]);
    await db.query('DELETE FROM page_versions WHERE id = $1', [(await versions())[0].id]);
    await yearLater(doc);
    await db.query('UPDATE page_versions SET protected_until = NULL WHERE page_id = $1', [page.id]);
    const [last] = await holders();
    expect(last.data.blockdoc).toBeUndefined();
    await store.prunePageVersions();
    await store.prunePageVersions();
    expect((await versions()).filter(({kept}) => kept).map(({id}) => id)).toEqual([last.id]);
    expect((await versions()).length).toBe(4);
  });

  it('is made when a save in the old format takes the place of page and document', async () => {
    const doc = add(new Y.Doc(), 'Accepted');
    await save(accepted(doc));
    await save(old('Newer words')); // no document comes with it
    expect(JSON.stringify(page.data)).not.toContain('Older words');
    const kept = (await versions()).filter((version) => version.kept);
    expect(kept.map(({data}) => data.editorjs)).toEqual([OLD.editorjs]);
    await save(appendTextToSnapshot(page.data, 'Later'));
    expect((await versions()).filter((version) => version.kept)).toEqual(kept); // the page's one place stays with the first
  });

  describe.each(['shown', 'notNeeded'])('once somebody has decided about the text (%s)', (decision) => {
    const DAY = 86_400_000;
    let doc: Y.Doc;
    const decide = async (value: unknown) => { doc.getMap('_olderText').set(decision, value); await save(edited(doc)); };
    const passDays = async (days: number) => {
      const at = doc.getMap('_olderText').get(decision);
      if (typeof at === 'number') await decide(at - days * DAY);
      await db.query('UPDATE page_versions SET created_at = created_at - $2::int * interval \'1 day\', protected_until = protected_until - $2::int * interval \'1 day\' WHERE page_id = $1', [page.id, days]);
    };
    /** Only 3 versions of a page may stay. The days that this one still has, or what became of it. */
    const cleanUp = async () => {
      await prune463();
      await store.prunePageVersions(3);
      const [row] = await db.query<{until: string}>('SELECT protected_until::text AS until FROM page_versions WHERE page_id = $1 AND data->\'editorjs\' = $2::jsonb ORDER BY protected_until DESC NULLS LAST', [page.id, JSON.stringify(OLD.editorjs)]);
      return !row ? 'gone' : row.until === 'infinity' ? 'for good' : Math.round((Date.parse(row.until) - Date.now()) / DAY);
    };
    const forReaders = async () => {
      const seen = await store.listPageVersions(page.id, 100, false);
      const [kept] = await holders();
      expect(await store.getPageVersion(page.id, kept.id, false)).toBeNull();
      return seen.some(({id}) => id === kept.id);
    };
    beforeEach(async () => {
      doc = add(new Y.Doc(), 'Accepted');
      await save(accepted(doc));
      await save(edited(add(doc, 'First edit')));
    });

    it('stays for 30 days, which nothing shortens, and then goes; readers never see it', async () => {
      expect(await cleanUp()).toBe('for good');
      await decide(decision === 'shown' ? true : Date.now());
      await yearLater(doc);
      expect(await cleanUp()).toBe(30);
      await passDays(20);
      await yearLater(doc); // more saves
      expect(await cleanUp()).toBe(10);
      if (decision === 'notNeeded') await decide(Date.now() - 25 * DAY); // from a device that was offline
      expect(await cleanUp()).toBe(10);
      expect(await forReaders()).toBe(false);
      await passDays(11);
      expect(await forReaders()).toBe(false);
      expect(await cleanUp()).toBe('gone');
    });

    it('stays for good again when they undo that, and 30 days from a new decision', async () => {
      await decide(decision === 'shown' ? true : Date.now());
      expect(await cleanUp()).toBe(30);
      await passDays(29);
      await decide(false);
      await yearLater(doc);
      expect(await cleanUp()).toBe('for good');
      await decide(decision === 'shown' ? true : Date.now());
      expect(await cleanUp()).toBe(30);
      if (decision === 'notNeeded') {
        await passDays(20);
        await decide(false);
        await decide(Date.now()); // the clean-up saw neither
        expect(await cleanUp()).toBe(30);
      }
    });

    it('stays as long when nothing had protected it before they decided', async () => {
      await db.query('UPDATE page_versions SET protected_until = NULL WHERE page_id = $1', [page.id]);
      await decide(decision === 'shown' ? true : Date.now());
      await yearLater(doc);
      await db.query('UPDATE page_versions SET protected_until = NULL WHERE page_id = $1', [page.id]);
      expect((await holders()).length).toBeGreaterThan(0);
      await store.prunePageVersions(3);
      expect((await holders()).length).toBe(1);
      await passDays(31);
      await store.prunePageVersions(3);
      await store.prunePageVersions(3);
      expect(await holders()).toEqual([]);
    });
  });

  it('waits while the text is still on the page: live edits and agents leave it there', async () => {
    const doc = add(new Y.Doc(), 'Accepted');
    await save(accepted(doc));
    const before = Y.encodeStateVector(doc);
    add(doc, 'Live');
    page = await store.applyPageUpdate(page.id, Y.encodeStateAsUpdate(doc, before), {kind: 'user', subject: 'x', issuer: 'x', name: 'x', verifiedVia: 'jws'}) as StoredPage;
    await save(appendTextToSnapshot(page.data, 'From an agent'));
    expect(page.data.editorjs).toEqual(OLD.editorjs);
    expect((await versions()).some(({kept}) => kept)).toBe(false);
  });
});

describe('a stored state that cannot be read', () => {
  it('stops neither the clean-up of other pages nor what comes after it, and nothing it hides is deleted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ob-older-text-'));
    const disk = await PgliteDb.create(dir);
    const library = new PageStore(disk);
    let server: RunningServer | undefined;
    const say = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await library.migrate();
      const history = async (name: string, damaged: boolean) => {
        const {id} = await library.upsertPage({name, data: OLD});
        const later = (n: number): PageSnapshot => {
          const data = edited(add(new Y.Doc(), `Edit ${n}`));
          return damaged && n === 0 ? {...data, blockdoc: {...data.blockdoc as object, update: btoa('\x01\x05\x01')}} : data;
        };
        for (const [n, data] of [OLD, ...Array.from({length: 5}, (_, i) => later(i))].entries()) {
          await disk.query('INSERT INTO page_versions (id, page_id, data, created_at) VALUES (gen_random_uuid(), $1, $2::jsonb, now() - ($3::int * interval \'1 day\'))', [id, JSON.stringify(data), 200 - n]);
        }
        return id;
      };
      const left = async (id: string) => (await library.listPageVersions(id)).length;
      const damaged = await history('Damaged', true), healthy = await history('Healthy', false);
      await disk.query('UPDATE page_versions SET data = data - \'editorjs\' WHERE page_id = $1', [healthy]);
      const host = await library.upsertPage({name: 'Log', data: emptyPageSnapshot()});
      const database = await library.createDatabase({pageId: host.id, schema: {properties: [], views: [], autoExpiry: {enabled: true, days: 1, basis: 'created'}}});
      const row = await library.createRow(database.id, {name: 'Expired'});
      await disk.query('UPDATE pages SET created_at = now() - interval \'9 days\' WHERE id = $1', [row.id]);

      expect(await library.prunePageVersions()).toBeGreaterThan(0);
      expect(await left(healthy)).toBe(3);
      const kept = await disk.query<{data: PageSnapshot}>('SELECT data FROM page_versions WHERE page_id = $1', [damaged]);
      expect(kept.filter(({data}) => JSON.stringify(data).includes('Older words'))).toHaveLength(1);
      expect(kept).toHaveLength(4); // the newest three, and the one that can't be judged
      await library.close();

      server = await startServer({dataDir: dir, host: '127.0.0.1', port: 0, trashCleanupIntervalMs: 60_000, maintenanceIntervalMs: 0, backupCatchUpDelayMs: 60_000});
      expect(say.mock.calls.filter(([first]) => String(first).includes('cleanup failed'))).toEqual([]);
      const rows = await (await fetch(`${server.url}/api/databases/${database.id}/rows`)).json();
      expect(rows).toEqual([]);
    } finally {
      await server?.close();
      vi.restoreAllMocks();
      await rm(dir, {recursive: true, force: true});
    }
  });
});

describe('a stored page of a shape nobody expects', () => {
  const doc = add(new Y.Doc(), 'Accepted'), {update, blocks} = encodeSnapshot(doc);
  const shapes: Array<[string, Record<string, unknown>]> = [
    ['null among the old blocks', {editorjs: {blocks: [null, ...(OLD.editorjs as {blocks: unknown[]}).blocks]}, blockdoc: {update, blocks}}],
    ['old blocks that are not objects', {editorjs: {blocks: ['x', 1]}, blockdoc: {update, blocks}}],
    ['an old block with text that is an object', {editorjs: {blocks: [{type: 'paragraph', data: {text: {toString: 'x'}}}]}, blockdoc: {update, blocks}}],
    ['old blocks that are no list', {editorjs: {blocks: 'x'}, blockdoc: {update, blocks}}],
    ['an old part that is no object', {editorjs: 'x', blockdoc: {update, blocks}}],
    ['blocks that are no list, with an update', {blockdoc: {update, blocks: 'x'}}],
    ['blocks that are no list, without one', {blockdoc: {blocks: 'x'}}],
    ['null among the blocks', {blockdoc: {update, blocks: [null, ...blocks]}}],
    ['children that are no list', {blockdoc: {update, blocks: [{...blocks[0], children: 'x'}]}}],
    ['null among the children', {blockdoc: {update, blocks: [{...blocks[0], children: [null]}]}}],
    ['a document that is no object', {blockdoc: 'x'}],
  ];
  const odd = (shape: Record<string, unknown>) => ({...OLD, editor: 'blocks', ...shape}) as unknown as PageSnapshot;

  // What was refused before this is refused still, and is not looked at here: every save of a
  // page with `null` among its blocks, and one in the new format that can't be merged.
  const refused = ['null among the blocks, new', 'null among the blocks, old', 'children that are no list, new', 'null among the children, new'];
  it.each(shapes.flatMap(([name, shape]) => [[name, 'new', shape], [name, 'old', shape]] as const).filter(([name, format]) => !refused.includes(`${name}, ${format}`)))('can be saved: %s, by a save in the %s format', async (_, format, shape) => {
    await db.query('UPDATE pages SET data = $2::jsonb WHERE id = $1', [page.id, JSON.stringify(odd(shape))]);
    const same = new Y.Doc(); // the app goes on with the page's document
    Y.applyUpdate(same, Y.encodeStateAsUpdate(doc));
    const data = format === 'new' ? edited(add(same, 'New')) : old('Newer words');
    const answer = await app.request(`/api/pages/${page.id}`, {method: 'PUT', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1'}, body: JSON.stringify({name: 'Old', data})});
    expect(answer.status).toBe(200);
    expect(JSON.stringify((await store.getPage(page.id))!.data)).toContain(format === 'new' ? 'New' : 'Newer words');
  });

  it('is spared by the clean-up when it can\'t be judged, and never stops it', async () => {
    const history = async (states: unknown[]) => {
      const {id} = await store.upsertPage({name: 'History', data: old('Now')});
      for (const [n, data] of [...states, ...Array.from({length: 4}, (_, i) => edited(add(new Y.Doc(), `Edit ${i}`)))].entries()) {
        await db.query('INSERT INTO page_versions (id, page_id, data, created_at) VALUES (gen_random_uuid(), $1, $2::jsonb, now() - ($3::int * interval \'1 day\'))', [id, JSON.stringify(data), 200 - n]);
      }
      return id;
    };
    const count = async (id: string) => (await store.listPageVersions(id)).length;
    // Each shape as the version that goes, and as what took the place of one that goes.
    const odds: Array<[string, string, unknown]> = [];
    for (const [name, shape] of [...shapes, ['a page that is only text', null] as const]) {
      const data = shape ? odd(shape) : 'x';
      odds.push([`${name}, going`, await history([data]), data], [`${name}, coming`, await history([OLD, data]), OLD]);
    }
    // And as the page itself, whose kept version is looked at each time.
    for (const [name, shape] of [...shapes, ['a page that is only text', null] as const]) {
      const id = await history([OLD]);
      await db.query('UPDATE page_versions SET protected_until = \'infinity\' WHERE page_id = $1 AND data->\'editorjs\' = $2::jsonb', [id, JSON.stringify(OLD.editorjs)]);
      await db.query('UPDATE pages SET data = $2::jsonb WHERE id = $1', [id, JSON.stringify(shape ? odd(shape) : 'x')]);
      odds.push([`${name}, as the page`, id, OLD]);
    }
    const healthy = await history([{...OLD, editorjs: {blocks: []}}]);
    expect(await count(healthy)).toBe(5);

    expect(await store.prunePageVersions()).toBeGreaterThan(0);
    expect(await count(healthy)).toBe(3);
    const lost: string[] = [];
    for (const [name, id, first] of odds) {
      const left = await db.query<{data: unknown}>('SELECT data FROM page_versions WHERE page_id = $1', [id]);
      if (JSON.stringify(first).includes('Older words') && !JSON.stringify(left).includes('Older words')) lost.push(name);
    }
    expect(lost).toEqual([]);
  });
});

describe('nothing is kept longer than before', () => {
  const plain = createSeededDoc.bind(null, [{type: 'paragraph', text: 'Seeded'}] as never);
  it.each<[string, () => {first: Y.Doc; data?: PageSnapshot}]>([
    ['a page that was converted', () => ({first: convertLegacyPage(page.id, OLD)})],
    ['a page that 4.6.3 converted', () => ({first: createSeededDoc(migrateLegacyBlocks((OLD.editorjs as {blocks: never[]}).blocks), `mig-${page.id}`)})],
    ['a page that had no text', () => ({first: add(new Y.Doc(), 'Typed'), data: old('', ' ')})],
    ['a page made in this format', () => ({first: plain('new'), data: emptyPageSnapshot()})],
  ])('for %s', async (_, make) => {
    const {first, data} = make();
    if (data) page = await store.upsertPage({name: 'Another', data});
    await save({...page.data, editor: 'blocks', blockdoc: encodeSnapshot(first)});
    await save(edited(add(first, 'First edit')));
    await yearLater(first);
    await store.prunePageVersions();
    expect((await versions()).map(({kept}) => kept)).toEqual([false, false, false]);
  });

  it('for a page whose saved copy is behind its document', async () => {
    const doc = plain('new');
    page = await store.upsertPage({name: 'Another', data: edited(doc)});
    doc.getArray('blocks').delete(0, 1);
    await save({...page.data, blockdoc: encodeSnapshot(add(doc, 'All new'))});
    await save(edited(add(doc, 'More')));
    expect((await versions()).some(({kept}) => kept)).toBe(false);
  });

  it('for a page that an agent or an import wrote as a whole', async () => {
    await save({...emptyPageSnapshot(), editor: 'blocks', blockdoc: {blocks: [{id: 'n', type: 'paragraph', text: [{t: 'New'}]}]}});
    expect((await versions()).some(({kept}) => kept)).toBe(false);
  });
});
