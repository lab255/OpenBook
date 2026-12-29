import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import * as Y from 'yjs';
import {appendTextToSnapshot, emptyPageSnapshot, type PageSnapshot, type StoredPage} from '@book.dev/sdk';
import {convertLegacyPage, createSeededDoc, encodeSnapshot, migrateLegacyBlocks} from '@book.dev/ui/verification';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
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
