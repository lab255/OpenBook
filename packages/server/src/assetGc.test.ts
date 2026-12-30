/**
 * Asset garbage-collection, storage budget, and dedup (Assets A6).
 *
 * Builds on the A1 content-addressed store. The safety property under test: the GC
 * decides "unreferenced" by scanning the actual live page **documents** for the
 * asset id (the source of truth — an `image` block's `props.assetId` lands in the
 * blockdoc JSON projection as plain text), NEVER by trusting `asset_refs` alone.
 * `asset_refs` can be stale (a block that moves to another page keeps only the
 * original page's ref), so a GC that trusted it would reap an asset a moved block
 * on a different page still renders. These tests pin:
 *  - dedup (byte-identical uploads collapse to one row / no double-counted bytes);
 *  - the GC reaps a truly-orphaned asset (no live doc references it, past grace);
 *  - the GC KEEPS whatever anything stored may still show: old versions, the trash, settings,
 *    suggestions, also when that is written while it reads the library;
 *  - its work doesn't grow with the number of files in question;
 *  - the GC KEEPS a referenced asset;
 *  - the GC KEEPS an asset used by a live document even when its `asset_refs` is 0
 *    (the block-move-safe property — the whole point);
 *  - the grace period (a just-uploaded, not-yet-saved asset is never reaped);
 *  - the per-instance storage budget rejects an over-budget upload (507), while a
 *    dedup re-upload of already-stored content is always allowed;
 *  - a soak: many upload/ref/unref/delete-page cycles converge.
 */

import {randomBytes} from 'node:crypto';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import type {PageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore, AssetBudgetError} from './store';
import {runMigrations} from './migrations';
import {deleteUnusedAssets, startsOf, takeOff} from './unusedAssets';
import {PageHub} from './hub';
import {createApp} from './app';

let store: PageStore;
let db: PgliteDb;
let dir: string;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  dir = join(tmpdir(), `ob-asset-gc-${process.pid}-${seq}`);
  rmSync(dir, {recursive: true, force: true});
  db = await PgliteDb.create(dir);
  store = new PageStore(db);
  await store.migrate();
});
const dropVersions = () => db.query('DELETE FROM page_versions');

afterEach(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

/** An empty page document — references no assets. */
const emptySnap = (): PageSnapshot => ({editorjs: {blocks: []}, values: [], names: []});

/**
 * A page document whose block-editor projection references `assetId` — exactly the
 * shape the editor persists for an `image` block (`props.assetId`). The id lands in
 * `data::text`, which is what the GC's live-document scan reads.
 */
const snapWithAsset = (assetId: string): PageSnapshot => ({
  editorjs: {blocks: []},
  values: [],
  names: [],
  editor: 'blocks',
  blockdoc: {v: 1, update: '', blocks: [{id: 'img1', type: 'image', props: {assetId}}]},
});

/** Distinct bytes per index so each upload is a distinct content hash. */
const bytesFor = (n: number, len = 8): Uint8Array => {
  const b = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) b[i] = (n * 31 + i) & 0xff;
  b[0] = n & 0xff;
  b[1] = (n >> 8) & 0xff;
  return b;
};

describe('asset dedup (A1 confirmation)', () => {
  it('byte-identical uploads collapse to one row and count once toward storage', async () => {
    const bytes = bytesFor(1, 100);
    const {id: a} = await store.putAsset(bytes, 'image/png');
    const {id: b} = await store.putAsset(new Uint8Array(bytes), 'image/png');
    expect(b).toBe(a);
    expect(await store.assetStorageBytes()).toBe(100); // NOT 200 — deduped
    const {id: c} = await store.putAsset(bytesFor(2, 100), 'image/png');
    expect(c).not.toBe(a);
    expect(await store.assetStorageBytes()).toBe(200); // two distinct assets now
  });
});

describe('gcUnreferencedAssets — the blockdoc-usage-safe GC', () => {
  it('keeps audio referenced only by block props until neither the page nor an old version has it', async () => {
    const bytes = bytesFor(1);
    const {id: assetId} = await store.putAsset(bytes, 'audio/webm');
    const page = await store.upsertPage({
      name: `meeting-${seq}`,
      data: {
        ...emptySnap(),
        editor: 'blocks',
        blockdoc: {v: 1, update: '', blocks: [{id: 'recording', type: 'audio', props: {assetId}}]},
      },
    });
    expect(await store.pagesReferencingAsset(assetId)).toEqual([]);
    expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(0);
    expect(await store.getAsset(assetId)).toMatchObject({mime: 'audio/webm', bytes});
    await store.upsertPage({id: page.id, name: page.name, data: emptySnap()});
    expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(0);
    await dropVersions();
    expect((await store.gcUnreferencedAssets({graceMs: 0})).ids).toEqual([assetId]);
    expect(await store.getAsset(assetId)).toBeNull();
  });

  it('reaps a truly-orphaned asset (no live document references it) past the grace', async () => {
    const {id} = await store.putAsset(bytesFor(1), 'image/png'); // never ref'd, in no doc
    const {reaped, bytes, ids} = await store.gcUnreferencedAssets({graceMs: 0});
    expect(reaped).toBe(1);
    expect(ids).toEqual([id]);
    expect(bytes).toBeGreaterThan(0);
    expect(await store.getAsset(id)).toBeNull(); // gone
  });

  it('KEEPS an asset a live page document references (ref present + in the doc)', async () => {
    const {id} = await store.putAsset(bytesFor(1), 'image/png');
    const page = await store.upsertPage({name: `p-${seq}`, data: snapWithAsset(id)});
    await store.refAsset(id, page.id);
    const {reaped} = await store.gcUnreferencedAssets({graceMs: 0});
    expect(reaped).toBe(0);
    expect(await store.getAsset(id)).not.toBeNull();
  });

  it('KEEPS an asset used by a live document even when its asset_refs is 0 (block-move-safe)', async () => {
    // Simulate a block that MOVED: uploaded (ref'd) on page A, then the block moved
    // to page B (whose document now references the asset) while page A dropped its
    // ref. `asset_refs` is now EMPTY, but page B's live document still renders it.
    const {id} = await store.putAsset(bytesFor(1), 'image/png');
    const pageA = await store.upsertPage({name: `a-${seq}`, data: emptySnap()});
    await store.refAsset(id, pageA.id);
    const pageB = await store.upsertPage({name: `b-${seq}`, data: snapWithAsset(id)});
    await store.unrefAsset(id, pageA.id); // the stale-ref hazard: 0 refs remain
    expect(await store.pagesReferencingAsset(id)).toEqual([]); // proven: no refs
    expect(pageB.id).toBeTruthy();

    const {reaped} = await store.gcUnreferencedAssets({graceMs: 0});
    expect(reaped).toBe(0); // a naive ref-only GC would have reaped it → broken image
    expect(await store.getAsset(id)).not.toBeNull();
  });

  it('respects the grace period — a young orphan is kept, an aged one is reaped', async () => {
    const {id} = await store.putAsset(bytesFor(1), 'image/png'); // orphan, just now
    // A generous grace: the asset is younger than the window, so it is kept even
    // though nothing references it (the just-uploaded-not-yet-saved case).
    const young = await store.gcUnreferencedAssets({graceMs: 60 * 60 * 1000});
    expect(young.reaped).toBe(0);
    expect(await store.getAsset(id)).not.toBeNull();
    // Past the grace, the same orphan is reaped.
    const aged = await store.gcUnreferencedAssets({graceMs: 0});
    expect(aged.reaped).toBe(1);
    expect(await store.getAsset(id)).toBeNull();
  });

  it('a soft-deleted (trashed) page still protects its asset; a hard purge frees it', async () => {
    const {id} = await store.putAsset(bytesFor(1), 'image/png');
    const page = await store.upsertPage({name: `p-${seq}`, data: snapWithAsset(id)});
    await store.refAsset(id, page.id);
    await store.deletePage(page.id); // soft delete → ref survives AND its trashed doc is scanned
    expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(0);
    expect(await store.getAsset(id)).not.toBeNull();
    await store.purgePage(page.id); // hard purge → FK cascade drops the ref + no page doc
    expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(1);
    expect(await store.getAsset(id)).toBeNull();
  });

  it('is a no-op when every asset is referenced (nothing reaped)', async () => {
    const a = (await store.putAsset(bytesFor(1), 'image/png')).id;
    const b = (await store.putAsset(bytesFor(2), 'image/png')).id;
    await store.upsertPage({name: `p1-${seq}`, data: snapWithAsset(a)});
    await store.upsertPage({name: `p2-${seq}`, data: snapWithAsset(b)});
    expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(0);
  });

  it('KEEPS a doc-only (0-ref) asset whose sole holding page is TRASHED, so a restore is not broken', async () => {
    // The data-loss repro (Sasha/Quinn): trash retention (30d) far outlives the GC
    // grace (24h). An asset kept ONLY by a page's document (0 refs — the block-move/
    // copy case the scan exists for) must NOT be reaped while that page is merely
    // trashed, or restoring within retention would surface a permanently broken image.
    const {id} = await store.putAsset(bytesFor(1), 'image/png');
    // Uploaded on page X (ref X); the block then "moves" to page P (P's doc holds the
    // id, no ref); X is hard-purged → the X ref cascades away → 0 refs, kept only by P.
    const x = await store.upsertPage({name: `x-${seq}`, data: emptySnap()});
    await store.refAsset(id, x.id);
    const p = await store.upsertPage({name: `p-${seq}`, data: snapWithAsset(id)});
    await store.deletePage(x.id);
    await store.purgePage(x.id);
    expect(await store.pagesReferencingAsset(id)).toEqual([]); // 0 refs — doc-only now

    // Trash P. Its document still references the asset, so the GC (which scans trashed
    // pages too) must keep it — the OLD `deleted_at IS NULL` scan would have reaped it.
    await store.deletePage(p.id);
    expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(0);
    expect(await store.getAsset(id)).not.toBeNull();

    // Restore P within retention → the image is intact (would have 404'd under the bug).
    const restored = await store.restorePage(p.id);
    expect(restored).not.toBeNull();
    expect(await store.getAsset(id)).not.toBeNull();

    // Only once P's document is truly gone (hard purge) is the asset reapable.
    await store.deletePage(p.id);
    await store.purgePage(p.id);
    expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(1);
    expect(await store.getAsset(id)).toBeNull();
  });

  it('KEEPS an asset referenced only from a page’s properties (forward-compat scan), 0 refs', async () => {
    // Today every producer writes an `image` block into `data`, but `properties`
    // (cover config, future uploadable file-attachment fields) could hold an assetId
    // the day such a feature ships. The scan covers `properties::text` too so that
    // asset isn't silently reaped. Here the id lives ONLY in properties, with 0 refs.
    const {id} = await store.putAsset(bytesFor(1), 'image/png');
    const page = await store.upsertPage({name: `cover-${seq}`, data: emptySnap()});
    await store.setPageProperties(page.id, {cover: {assetId: id}});
    expect(await store.pagesReferencingAsset(id)).toEqual([]); // 0 refs; kept via properties
    expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(0);
    expect(await store.getAsset(id)).not.toBeNull();
    // Clearing the property (and with no other reference) makes it reapable.
    await store.setPageProperties(page.id, {cover: null});
    expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(1);
    expect(await store.getAsset(id)).toBeNull();
  });
});

describe('asset storage budget (A6)', () => {
  it('putAsset rejects a NEW asset that would exceed the budget, but allows a dedup re-upload', async () => {
    const first = bytesFor(1, 8);
    await store.putAsset(first, 'image/png', {maxTotalBytes: 10}); // 8 <= 10, ok
    expect(await store.assetStorageBytes()).toBe(8);
    // A second DISTINCT 8-byte asset would total 16 > 10 → rejected.
    await expect(store.putAsset(bytesFor(2, 8), 'image/png', {maxTotalBytes: 10})).rejects.toBeInstanceOf(
      AssetBudgetError,
    );
    expect(await store.assetStorageBytes()).toBe(8); // nothing stored
    // Re-uploading the SAME content is a dedup no-op → allowed even at/over budget.
    const again = await store.putAsset(first, 'image/png', {maxTotalBytes: 10});
    expect(again.id).toBeTruthy();
    expect(await store.assetStorageBytes()).toBe(8);
  });

  it('an unset/zero budget is unlimited (legacy behavior)', async () => {
    for (let i = 0; i < 5; i += 1) await store.putAsset(bytesFor(i, 1000), 'image/png');
    expect(await store.assetStorageBytes()).toBe(5000);
  });

  it('the upload route returns a friendly 507 when the instance budget is exhausted', async () => {
    const app = createApp(store, undefined, new PageHub(), {assetStorageBudgetBytes: 10});
    const page = await store.upsertPage({name: `p-${seq}`, data: emptySnap()});
    const upload = (b: Uint8Array<ArrayBuffer>) =>
      app.request(`/api/assets?pageId=${page.id}`, {method: 'POST', headers: {'Content-Type': 'image/png', 'X-OpenBook-Client': '1'}, body: b});

    const ok = await upload(new Uint8Array(bytesFor(1, 8)));
    expect(ok.status).toBe(201);
    const over = await upload(new Uint8Array(bytesFor(2, 8))); // distinct → over budget
    expect(over.status).toBe(507);
    // A re-upload of the already-stored content still succeeds (dedup adds no bytes).
    const dup = await upload(new Uint8Array(bytesFor(1, 8)));
    expect(dup.status).toBe(201);
  });
});

describe('when in doubt, a file is kept', () => {
  const gc = async () => (await store.gcUnreferencedAssets({graceMs: 0})).ids;

  it('for an old version of another page than the one it was uploaded to', async () => {
    const review = await store.upsertPage({name: 'Review', data: emptySnap()});
    const {id} = await store.putAssetAndRef(bytesFor(1), 'image/png', review.id, {held: true});
    const other = await store.upsertPage({name: 'Other', data: snapWithAsset(id)});
    await store.upsertPage({id: other.id, name: 'Other', data: emptySnap()});
    expect(await gc()).toEqual([]);
    await store.deletePage(other.id);
    expect(await gc()).toEqual([]);
    await store.purgePage(other.id);
    expect(await gc()).toEqual([id]);
  });

  it('wherever something stored names it', async () => {
    const page = await store.upsertPage({name: 'P', data: emptySnap()});
    const database = await store.createDatabase({pageId: (await store.upsertPage({name: 'D', data: emptySnap()})).id, name: 'D'});
    const on = (sql: string, id = page.id) => (asset: string) => db.query(sql, [id, asset]);
    const places: Record<string, (asset: string) => Promise<unknown>> = {
      'a page': on('UPDATE pages SET data = jsonb_build_object(\'x\', $2::text) WHERE id = $1'),
      'a property, in a link': on('UPDATE pages SET properties = jsonb_build_object(\'x\', \'a%2f\' || $2::text) WHERE id = $1'),
      'a database': on('UPDATE databases SET schema = schema || jsonb_build_object(\'x\', $2::text) WHERE id = $1', database.id),
      'the library settings': (asset) => db.query('INSERT INTO settings (key, value) VALUES (\'zz\', jsonb_build_object(\'x\', $1::text))', [asset]),
      'a plugin': (asset) => db.query('INSERT INTO plugins (id, manifest, files) VALUES (\'zz\', \'{}\', jsonb_build_object(\'main.ts\', $1::text))', [asset]),
      'a comment': (asset) => store.createComment({pageId: page.id, authorName: 'x', body: [{t: `/api/assets/${asset}`}]} as never),
      'an open suggestion': (asset) => store.createSuggestion({pageId: page.id, authorKind: 'human', authorName: 'x', kind: 'insert', target: {}, before: '', after: asset, payload: {applyKind: 'append_blocks', blocks: []}}),
      'the middle of many hex digits': (asset) => store.upsertPage({name: 'Hex', data: {...emptySnap(), values: [`${'0a'.repeat(5000)}b${asset}${'c1'.repeat(5000)}`]} as never}),
    };
    let n = 10;
    const used: string[] = [];
    for (const use of Object.values(places)) {
      const {id} = await store.putAsset(bytesFor(n += 1), 'image/png');
      await use(id);
      used.push(id);
    }
    const {id: unused} = await store.putAsset(bytesFor(n + 1), 'image/png');
    expect(await gc()).toEqual([unused]);
    for (const [i, place] of Object.keys(places).entries()) expect(await store.getAsset(used[i]), place).not.toBeNull();
  });

  it('when it comes into use while the library is read, whatever date the page has', async () => {
    const page = await store.upsertPage({name: 'P', data: emptySnap()});
    await store.upsertPage({name: 'Q', data: emptySnap()});
    // Once pages have been read; and at the last moment before files are deleted.
    for (const [n, moment] of ['page_versions', 'begin'].entries()) {
      const [used, unused] = [(await store.putAsset(bytesFor(20 + n), 'image/png')).id, (await store.putAsset(bytesFor(30 + n), 'image/png')).id];
      let wrote = 0;
      const write = async () => {
        if (wrote++) return;
        await db.query('UPDATE pages SET data = jsonb_build_object(\'x\', $2::text), updated_at = \'2001-01-01\', created_at = \'2001-01-01\' WHERE id = $1', [page.id, used]);
      };
      const watched = {
        query: async (sql: string, params?: unknown[]) => { if (sql.includes(`FROM ${moment}`)) await write(); return db.query(sql, params); },
        begin: async (fn: never) => { if (moment === 'begin') await write(); return db.begin(fn); },
      };
      expect((await deleteUnusedAssets(watched as never, {graceMs: 0})).ids, moment).toEqual([unused]);
      expect(wrote, moment).toBeGreaterThan(0);
      await db.query('DELETE FROM assets');
    }
  });

  it('for a form that a visitor has not sent yet', async () => {
    const page = await store.upsertPage({name: 'Form', data: emptySnap()});
    const {id} = await store.putAsset(bytesFor(1), 'image/png');
    await db.query('INSERT INTO form_uploads (token, asset_id, page_id, form_id, field_id, file_name) VALUES (\'t\', $1, $2, \'f\', \'g\', \'n\')', [id, page.id]);
    expect(await gc()).toEqual([]);
    expect(await db.query('SELECT token FROM form_uploads')).toHaveLength(1);
    // Until it is given up, as the server does before each clean-up.
    await store.dropExpiredFormUploads(60_000);
    expect(await gc()).toEqual([]);
    await store.dropExpiredFormUploads(0);
    expect(await gc()).toEqual([id]);
  });

  describe('that a visitor was the first to add, to a form they never sent', () => {
    let form: string;
    let token = 0;
    const add = () => store.stageFormUpload(bytesFor(1), 'image/png', {token: `t${token += 1}`, pageId: form, formId: 'f', fieldId: 'g', name: 'n'}, {maxFormBytes: 1e6, maxFormStagedBytes: 1e6});
    const there = async (id: string) => (await store.getAsset(id)) !== null;
    beforeEach(async () => { form = (await store.upsertPage({name: 'Form', data: emptySnap()})).id; });

    it('and that a page still shows, copied from the page it was added to later', async () => {
      const {assetId} = await add();
      const first = await store.upsertPage({name: 'First', data: emptySnap()});
      expect(await store.putAssetAndRef(bytesFor(1), 'image/png', first.id)).toEqual({id: assetId});
      await store.upsertPage({id: first.id, name: 'First', data: snapWithAsset(assetId)});
      await store.upsertPage({name: 'Copy', data: (await store.getPage(first.id))!.data});
      await store.deletePage(first.id);
      await store.purgePage(first.id);
      expect(await store.pagesReferencingAsset(assetId)).toEqual([]);
      // The form routes, and then the server's own clean-up.
      expect((await store.gcExpiredFormUploads(0)).reaped).toBe(0);
      expect(await gc()).toEqual([]);
      expect(await there(assetId)).toBe(true);
    });

    it('as soon as anybody else has stored or linked it, whatever became of that', async () => {
      const page = await store.upsertPage({name: 'Page', data: emptySnap()});
      const others: Record<string, (id: string) => Promise<unknown>> = {
        stored: () => store.putAsset(bytesFor(1), 'image/png'),
        'stored within a budget': () => store.putAsset(bytesFor(1), 'image/png', {maxTotalBytes: 1e6}),
        linked: async (id) => { await store.refAsset(id, page.id); await store.unrefAsset(id, page.id); },
      };
      for (const [how, use] of Object.entries(others)) {
        const {assetId, token: sent} = await add();
        await use(assetId);
        if (how === 'linked') await store.discardFormUploads(form, 'f', [sent]);
        else await store.gcExpiredFormUploads(0);
        expect(await there(assetId), how).toBe(true);
        expect(await db.query('SELECT token FROM form_uploads'), how).toEqual([]);
        expect(await gc(), how).toEqual([assetId]);
      }
    });

    it('but not when they sent only one of several uploads, and that one was thrown away', async () => {
      const {assetId, token: first} = await add();
      const {token: second} = await add();
      await store.discardFormUploads(form, 'f', [second]);
      expect(await db.query('SELECT token, owns_asset FROM form_uploads')).toEqual([{token: first, owns_asset: true}]);
      expect((await store.gcExpiredFormUploads(0)).reaped).toBe(1);
      expect(await there(assetId)).toBe(false);
      // A file that anybody else has stored isn't the form's again, however often it is sent.
      await store.putAsset(bytesFor(1), 'image/png');
      await add();
      await add();
      expect(await db.query('SELECT DISTINCT owns_asset FROM form_uploads')).toEqual([{owns_asset: false}]);
    });

    it('in a clean-up that is tried again when another one got in its way', async () => {
      const {assetId} = await add();
      let tries = 0;
      const busy = new PageStore({...db, close: db.close.bind(db), query: db.query.bind(db), begin: (fn) => db.begin(async (tx) => {
        const result = await fn(tx);
        if ((tries += 1) === 1) throw Object.assign(new Error('deadlock'), {code: '40P01'});
        return result;
      })});
      expect((await busy.gcExpiredFormUploads(0)).reaped).toBe(1);
      expect(tries).toBe(2);
      expect(await there(assetId)).toBe(false);
    });

    it('and that came with a form sent before anybody noted who else has a file', async () => {
      await db.query('DROP FUNCTION asset_has_others() CASCADE');
      await db.query('DELETE FROM _migrations WHERE name = \'0042_form_files_of_others\'');
      const {assetId, token: sent} = await add();
      const answer = await store.upsertPage({name: 'Answer', data: emptySnap()});
      await store.claimFormUploads(form, 'f', [{fieldId: 'g', tokens: [sent]}], 'key', 60_000);
      await store.consumeFormUploads([sent], 'key', answer.id);
      const copy = await store.upsertPage({name: 'Copy', data: snapWithAsset(assetId)});
      expect(await db.query('SELECT owns_asset, consumed_by FROM form_uploads')).toEqual([{owns_asset: true, consumed_by: answer.id}]);
      await runMigrations(db);

      // Somebody else picks the same file, and never sends it. Meanwhile the answer goes for good.
      await add();
      await store.deletePage(answer.id);
      await store.purgePage(answer.id);
      expect((await store.gcExpiredFormUploads(0)).reaped).toBe(0);
      expect(await db.query('SELECT token FROM form_uploads')).toEqual([]);
      expect(await gc()).toEqual([]);
      expect(await there(assetId)).toBe(true);
      // Once nothing shows it, it goes like any other file.
      await store.deletePage(copy.id);
      await store.purgePage(copy.id);
      expect(await gc()).toEqual([assetId]);
      expect(await there(assetId)).toBe(false);
    });

    it('but not when only forms ever had it: then it goes at once, also after several uploads', async () => {
      const {assetId} = await add();
      await add();
      await db.query('UPDATE form_uploads SET created_at = now() - interval \'1 hour\' WHERE token = $1', [`t${token - 1}`]);
      await store.gcExpiredFormUploads(60_000);
      expect(await there(assetId)).toBe(true);
      expect((await store.gcExpiredFormUploads(0)).reaped).toBe(1);
      expect(await there(assetId)).toBe(false);
    });
  });

  it('when the server closes before all is read', async () => {
    const {id} = await store.putAsset(bytesFor(1), 'image/png');
    expect((await store.gcUnreferencedAssets({graceMs: 0, signal: AbortSignal.abort()})).reaped).toBe(0);
    // Also when it closes at the last moment, with what was written meanwhile still unread.
    const closing = new AbortController();
    const watched = {query: db.query.bind(db), begin: (fn: never) => { closing.abort(); return db.begin(fn); }};
    expect((await deleteUnusedAssets(watched as never, {graceMs: 0, signal: closing.signal})).reaped).toBe(0);
    expect(await store.getAsset(id)).not.toBeNull();
  });
});

it('reads the library once, however many files are in question', async () => {
  await db.query('INSERT INTO pages (id, name, data) SELECT gen_random_uuid(), n::text, jsonb_build_object(\'x\', (SELECT string_agg(md5((n * 1000 + m)::text), \' \') FROM generate_series(1, 600) m)) FROM generate_series(1, 500) n');
  await db.query('INSERT INTO assets (id, bytes, mime, size) SELECT encode(sha256(n::text::bytea), \'hex\'), \'\', \'image/png\', 1 FROM generate_series(1, 1000) n');
  const start = performance.now();
  expect(await store.gcUnreferencedAssets({graceMs: 0})).toMatchObject({reaped: 1000, checked: 1000});
  // Reading 10 MB takes well under a second. Reading it for each file takes most of a minute.
  expect(performance.now() - start).toBeLessThan(8000);
}, 30_000);

describe('never keeps the server busy for long: it does nothing else while a part is read', () => {
  /** How long each part took to read, and what is done with it until the next one. */
  const parts = async (): Promise<number[]> => {
    const starts: number[] = [];
    const watched = {query: (sql: string, params?: unknown[]) => { if (sql.includes('WITH part')) starts.push(performance.now()); return db.query(sql, params); }, begin: db.begin.bind(db)};
    // A timer that is due runs only once the server is free.
    const free: number[] = [];
    const timer = setInterval(() => free.push(performance.now()), 1);
    await deleteUnusedAssets(watched as never, {graceMs: 0});
    await new Promise((resolve) => setTimeout(resolve, 5));
    clearInterval(timer);
    return starts.map((start) => (free.find((at) => at > start) ?? performance.now()) - start);
  };

  it('with many small pages, and then large old versions', async () => {
    const page = await store.upsertPage({name: 'P', data: emptySnap()});
    await db.query('INSERT INTO pages (id, name, data) SELECT gen_random_uuid(), n::text, \'{}\' FROM generate_series(1, 6000) n');
    await db.query('INSERT INTO page_versions (id, page_id, data) SELECT gen_random_uuid(), $1, jsonb_build_object(\'x\', repeat(md5(n::text) || \' \', 6000)) FROM generate_series(1, 300) n', [page.id]);
    await store.putAsset(bytesFor(1), 'image/png');
    const took = await parts();
    // In one part, the versions would be nearly all of the work.
    expect(Math.max(...took)).toBeLessThan(took.reduce((sum, ms) => sum + ms, 0) / 3);
  }, 30_000);

  it('with a page of millions of hex digits: hardly any start is compared in full', () => {
    const digits = randomBytes(1_000_000).toString('hex');
    const ids = [0, 1_234_567, digits.length - 64].map((at) => digits.slice(at, at + 64));
    const absent = randomBytes(32).toString('hex');
    // Work is counted, not timed: a busy machine changes nothing.
    let compared = 0;
    class Counted extends Set<string> {
      delete(id: string): boolean { compared += 1; return super.delete(id); }
    }
    const unused = new Counted([...ids, absent]);
    takeOff(unused, startsOf(unused), digits);
    expect([...unused]).toEqual([absent]);
    // Four ids share their first four digits with about 1 start in 16,000.
    expect(compared).toBeLessThan(digits.length / 1000);
  });
});

describe('asset GC soak — many cycles converge', () => {
  it('reaps only truly-orphaned assets; keeps referenced + block-move-safe ones', async () => {
    // A stable anchor page holds one asset for the whole run (must survive every GC).
    const keepId = (await store.putAsset(bytesFor(1, 1000), 'image/png')).id; // 1000 bytes
    const anchor = await store.upsertPage({name: `anchor-${seq}`, data: snapWithAsset(keepId)});
    await store.refAsset(keepId, anchor.id);

    // The block-move-safe asset: ref'd to a page, then moved (ref removed) to the
    // anchor's neighbour whose document references it — 0 refs, but live-doc-used.
    const movedId = (await store.putAsset(bytesFor(2, 2000), 'image/png')).id; // 2000 bytes
    const donor = await store.upsertPage({name: `donor-${seq}`, data: emptySnap()});
    await store.refAsset(movedId, donor.id);
    const receiver = await store.upsertPage({name: `receiver-${seq}`, data: snapWithAsset(movedId)});
    await store.unrefAsset(movedId, donor.id);
    expect(receiver.id).toBeTruthy();

    let expectedOrphansReaped = 0;
    for (let cycle = 0; cycle < 12; cycle += 1) {
      // Upload a fresh asset onto a throwaway page, then orphan it three ways in turn.
      const orphan = (await store.putAsset(bytesFor(cycle + 1, 16), 'image/png')).id;
      const host = await store.upsertPage({name: `host-${seq}-${cycle}`, data: snapWithAsset(orphan)});
      await store.refAsset(orphan, host.id);

      const mode = cycle % 3;
      if (mode === 0) {
        // Delete the whole page (soft + hard purge) → ref cascades, no page doc → orphan.
        await store.deletePage(host.id);
        await store.purgePage(host.id);
      } else if (mode === 1) {
        // Block deleted IN PLACE: rewrite the live page to an EMPTY document + drop the ref.
        await store.upsertPage({id: host.id, name: host.name, data: emptySnap()});
        await store.unrefAsset(orphan, host.id);
      } else {
        // Block REPLACED by a different (kept) image + the ref dropped — the host page
        // stays non-empty but no longer references the orphan (distinct from mode 1).
        await store.upsertPage({id: host.id, name: host.name, data: snapWithAsset(keepId)});
        await store.unrefAsset(orphan, host.id);
      }
      expectedOrphansReaped += 1;

      // The page's old version keeps the file as long as there is one.
      if (mode !== 0) expect((await store.gcUnreferencedAssets({graceMs: 0})).reaped).toBe(0);
      await dropVersions();
      const gc = await store.gcUnreferencedAssets({graceMs: 0});
      expect(gc.reaped).toBe(1); // exactly this cycle's orphan
      expect(gc.ids).toContain(orphan);
    }

    // Convergence: the anchor + block-move-safe assets survived every sweep; every
    // orphan was reaped exactly once; the storage total reflects only the survivors.
    expect(await store.getAsset(keepId)).not.toBeNull();
    expect(await store.getAsset(movedId)).not.toBeNull();
    expect(await store.pagesReferencingAsset(movedId)).toEqual([]); // still 0 refs, still kept
    expect(expectedOrphansReaped).toBe(12);
    const finalSweep = await store.gcUnreferencedAssets({graceMs: 0});
    expect(finalSweep.reaped).toBe(0); // steady state — nothing left to reap
    // Only the two survivors' bytes remain (1000-byte + 2000-byte assets).
    expect(await store.assetStorageBytes()).toBe(3000);
  });
});
