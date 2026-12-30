import {expect} from 'vitest';
import * as Y from 'yjs';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {PageStore} from '../store';
import type {Db} from '../dbCore';
import {createBarrier, runConcurrently} from './concurrency';

export const trashRaceWriters = ['save', 'rename', 'properties', 'move', 'visibility', 'agent-edits', 'acl', 'unshare', 'comment', 'delete-comment', 'suggestion', 'resolve', 'delete-suggestion', 'checkpoint', 'mirror', 'database'] as const;
export type TrashRaceWriter = typeof trashRaceWriters[number];

/** Real concurrent calls, with an atomic snapshot at the trash transaction's end. */
export async function trashWriteRace(db: Db, writerDb: Db, kind: TrashRaceWriter, trashFirst: boolean): Promise<void> {
  const store = new PageStore(db);
  const writer = new PageStore(writerDb);
  const page = await store.upsertPage({name: 'before', data: emptyPageSnapshot()});
  await store.setPageAcl(page.id, {subject: 'reader', level: 'read'});
  const comment = await store.createComment({pageId: page.id, authorName: 'seed', body: []});
  const suggestion = await store.createSuggestion({pageId: page.id, authorName: 'seed', authorKind: 'human', kind: 'replace-text', target: {}, before: '', after: '', payload: {}});
  const snapshot = async (q: Db) => ({
    page: await q.query('SELECT * FROM pages WHERE id = $1', [page.id]),
    comments: await q.query('SELECT * FROM comments WHERE page_id = $1 ORDER BY id', [page.id]),
    suggestions: await q.query('SELECT * FROM suggestions WHERE page_id = $1 ORDER BY id', [page.id]),
    acl: await q.query('SELECT * FROM page_acl WHERE page_id = $1 ORDER BY subject', [page.id]),
    databases: await q.query('SELECT * FROM databases WHERE page_id = $1', [page.id]),
    versions: await q.query('SELECT * FROM page_versions WHERE page_id = $1 ORDER BY id', [page.id]),
  });
  const writes: Record<TrashRaceWriter, () => Promise<unknown>> = {
    database: () => writer.createDatabase({pageId: page.id}),
    save: () => writer.upsertPage({id: page.id, name: 'after', data: emptyPageSnapshot()}),
    rename: () => writer.renamePage(page.id, 'after'),
    properties: () => writer.setPageProperties(page.id, {probe: true}),
    move: () => writer.movePage(page.id, null, [page.id]),
    visibility: () => writer.setPageVisibility(page.id, 'public'),
    'agent-edits': () => writer.setPageAgentEdits(page.id, 'direct'),
    acl: () => writer.setPageAcl(page.id, {subject: 'writer', level: 'write'}),
    unshare: () => writer.removePageAcl(page.id, {subject: 'reader'}),
    comment: () => writer.createComment({pageId: page.id, authorName: 'after', body: []}),
    'delete-comment': () => writer.deleteComment(comment.id),
    suggestion: () => writer.createSuggestion({pageId: page.id, authorName: 'after', authorKind: 'human', kind: 'replace-text', target: {}, before: '', after: '', payload: {}}),
    resolve: () => writer.updateSuggestion(suggestion.id, {status: 'accepted'}),
    'delete-suggestion': () => writer.deleteSuggestion(suggestion.id),
    checkpoint: () => writer.saveServerDoc(page.id, {probe: true}, new Map()),
    mirror: () => writer.importBookPage({id: page.id, name: 'disk', data: {...emptyPageSnapshot(), editorjs: {blocks: [{type: 'paragraph', data: {text: 'disk edit'}}]}}}, page.updatedAt),
  };
  const start = createBarrier(2);
  const faults: unknown[] = [];
  let atTrash: Awaited<ReturnType<typeof snapshot>> | undefined;
  const trash = async () => {
    await start.arriveAndWait();
    await db.begin(async tx => {
      expect(await new PageStore(tx).deletePage(page.id)).toBe(true);
      atTrash = await snapshot(tx);
    });
  };
  const write = async () => {
    await start.arriveAndWait();
    try { await writes[kind](); }
    catch (error) { expect(String(error)).toContain('page is in trash'); }
  };
  await runConcurrently(trashFirst ? [trash, write] : [write, trash], faults);
  expect(faults).toEqual([]);
  // If the write won it is in atTrash; if trash won no subsequent mutation is legal.
  expect(await snapshot(db)).toEqual(atTrash);
  expect(await new PageStore(db).getPage(page.id)).toBeNull();
}

export const boundaryRaceWriters = [
  'schema', 'drop-database', 'create-row', 'update-row', 'order-rows', 'publish-form', 'revoke-form',
  'row-save', 'row-rename', 'row-properties', 'row-move', 'row-trash', 'row-comment', 'row-suggestion',
  'row-visibility', 'row-agent-policy', 'row-acl', 'row-unshare', 'row-checkpoint', 'row-mirror',
  'create-child', 'move-child', 'upload', 'ref', 'unref', 'stage-upload', 'claim-upload', 'consume-upload', 'form-source', 'row-apply', 'row-restore', 'nested-save', 'nested-comment', 'nested-database', 'retention',
] as const;
export type BoundaryRaceWriter = typeof boundaryRaceWriters[number];

export async function boundaryTrashRace(db: Db, writerDb: Db, kind: BoundaryRaceWriter, trashFirst: boolean): Promise<void> {
  const store = new PageStore(db);
  const writer = new PageStore(writerDb);
  const host = await store.upsertPage({name: 'host', data: emptyPageSnapshot()});
  const database = await store.createDatabase({pageId: host.id, schema: {properties: [], views: [
    {id: 'form', type: 'form', name: 'form', filters: [], sorts: [], visiblePropertyIds: []},
  ]}});
  const row = await store.createRow(database.id, {name: 'row'});
  const sibling = await store.createRow(database.id, {name: 'sibling'});
  const movable = await store.upsertPage({name: 'movable', data: emptyPageSnapshot()});
  const asset = await store.putAssetAndRef(new Uint8Array([1, 2]), 'image/png', host.id);
  await store.setPageAcl(row.id, {subject: 'reader', level: 'read'});
  await store.setDatabaseFormCapabilityHash(database.id, 'form', `initial-${host.id}`);
  const otherHost = await store.upsertPage({data: emptyPageSnapshot()});
  const otherDb = await store.createDatabase({pageId: otherHost.id});
  const token = `token-${host.id}`;
  await store.stageFormUpload(new Uint8Array([7, 8]), 'image/png', {token, pageId: host.id, formId: 'form', fieldId: 'files', name: 'seed'}, {maxFormBytes: 10000, maxFormStagedBytes: 10000});
  if (kind === 'consume-upload') await store.claimFormUploads(host.id, 'form', [{fieldId: 'files', tokens: [token]}], 'key', 60000);
  const doc = new Y.Doc();
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  const child = await store.upsertPage({parentId: row.id, data: emptyPageSnapshot()});
  const nested = await store.createDatabase({pageId: child.id});
  const nestedRow = await store.createRow(nested.id);
  const leaf = await store.upsertPage({parentId: nestedRow.id, data: emptyPageSnapshot()});
  if (kind === 'row-restore') await store.deletePage(row.id);
  if (kind === 'retention') await store.updateDatabase(database.id, {schema: {...database.schema, autoExpiry: {enabled: true, days: 1, basis: 'created'}}});
  const writes: Record<BoundaryRaceWriter, () => Promise<unknown>> = {
    'stage-upload': () => writer.stageFormUpload(new Uint8Array([9]), 'image/png', {token: `late-${host.id}`, pageId: host.id, formId: 'form', fieldId: 'files', name: 'late'}, {maxFormBytes: 10000, maxFormStagedBytes: 10000}),
    'claim-upload': () => writer.claimFormUploads(host.id, 'form', [{fieldId: 'files', tokens: [token]}], 'late', 60000),
    'consume-upload': () => writer.consumeFormUploads([token], 'key', row.id),
    'form-source': () => writer.createRow(otherDb.id, {name: 'late'}, undefined, {formPageId: host.id, idempotency: {scope: host.id, key: 'late'}}),
    'row-apply': () => writer.applyPageUpdate(row.id, update, {kind: 'user', subject: 'owner'} as never),
    'row-restore': () => writer.restorePage(row.id),
    'nested-save': () => writer.upsertPage({id: leaf.id, name: 'late', data: emptyPageSnapshot()}),
    'nested-comment': () => writer.createComment({pageId: leaf.id, authorName: 'late', body: []}),
    'nested-database': () => writer.updateDatabase(nested.id, {name: 'late'}),
    retention: () => writer.sweepExpiredRows({now: new Date('2100-01-01')}),
    schema: () => writer.updateDatabase(database.id, {name: 'late'}),
    'drop-database': () => writer.deleteDatabase(database.id),
    'create-row': () => writer.createRow(database.id, {name: 'late'}),
    'update-row': () => writer.updateRow(database.id, row.id, {name: 'late'}),
    'order-rows': () => writer.reorderRows(database.id, [sibling.id, row.id]),
    'publish-form': () => writer.setDatabaseFormCapabilityHash(database.id, 'form', `late-${host.id}`),
    'revoke-form': () => writer.revokeDatabaseFormCapability(database.id, 'form'),
    'row-save': () => writer.upsertPage({id: row.id, name: 'late', data: emptyPageSnapshot()}),
    'row-rename': () => writer.renamePage(row.id, 'late'),
    'row-properties': () => writer.setPageProperties(row.id, {late: true}),
    'row-move': () => writer.movePage(row.id, null, []),
    'row-trash': () => writer.deletePage(row.id),
    'row-comment': () => writer.createComment({pageId: row.id, authorName: 'late', body: []}),
    'row-suggestion': () => writer.createSuggestion({pageId: row.id, authorName: 'late', authorKind: 'human', kind: 'replace-text', target: {}, before: '', after: '', payload: {}}),
    'row-visibility': () => writer.setPageVisibility(row.id, 'public'),
    'row-agent-policy': () => writer.setPageAgentEdits(row.id, 'direct'),
    'row-acl': () => writer.setPageAcl(row.id, {subject: 'late', level: 'read'}),
    'row-unshare': () => writer.removePageAcl(row.id, {subject: 'reader'}),
    'row-checkpoint': () => writer.saveServerDoc(row.id, {probe: 'late'}, new Map()),
    'row-mirror': () => writer.importBookPage({id: row.id, name: 'late', data: {...emptyPageSnapshot(), values: [['late', true]]}}, row.updatedAt),
    'create-child': () => writer.upsertPage({parentId: host.id, data: emptyPageSnapshot()}),
    'move-child': () => writer.movePage(movable.id, host.id, [movable.id]),
    upload: () => writer.putAssetAndRef(new Uint8Array([3, 4]), 'image/png', host.id),
    ref: () => writer.refAsset(asset.id, host.id),
    unref: () => writer.unrefAsset(asset.id, host.id),
  };
  const snapshot = async (q: Db) => {
    const result: Record<string, unknown> = {};
    for (const table of ['pages', 'databases', 'comments', 'suggestions', 'proposals', 'page_versions', 'assets', 'asset_refs', 'page_acl', 'database_form_capabilities', 'form_uploads', 'write_keys']) {
      result[table] = await q.query(`SELECT row_to_json(t)::text AS row FROM ${table} t ORDER BY row_to_json(t)::text`);
    }
    return result;
  };
  const barrier = createBarrier(2);
  let atTrash: unknown;
  const trash = async () => {
    await barrier.arriveAndWait();
    await db.begin(async tx => {
      await new PageStore(tx).deletePage(host.id);
      atTrash = await snapshot(tx);
    });
  };
  const write = async () => {
    await barrier.arriveAndWait();
    try { await writes[kind](); }
    catch (error) {
      if (kind === 'row-restore') expect(error).toMatchObject({code: 'trash-blocked', reason: 'ancestor'});
      else expect(String(error)).toContain('page is in trash');
    }
  };
  const faults: unknown[] = [];
  await runConcurrently(trashFirst ? [trash, write] : [write, trash], faults);
  expect(faults).toEqual([]);
  expect(await snapshot(db)).toEqual(atTrash);
  expect(await new PageStore(db).getPage(host.id)).toBeNull();
}

export async function purgeRestoreRace(db: Db, writerDb: Db, purgeFirst: boolean, restoreRoot = false, bulk = false): Promise<void> {
  const store = new PageStore(db);
  const writer = new PageStore(writerDb);
  const host = await store.upsertPage({data: emptyPageSnapshot()});
  const database = await store.createDatabase({pageId: host.id});
  const row = await store.createRow(database.id);
  const child = await store.upsertPage({parentId: row.id, data: emptyPageSnapshot()});
  await store.deletePage(host.id);
  let purged = false;
  let restored = false;
  const faults: unknown[] = [];
  const purge = async () => {
    if (bulk) {await store.purgeTrash(); purged = (await db.query('SELECT id FROM pages WHERE id = $1', [host.id])).length === 0;}
    else purged = await store.purgePage(host.id);
  };
  const restore = async () => {
    try { restored = (await writer.restorePage(restoreRoot ? host.id : child.id)) !== null; }
    catch (error) { if (restoreRoot || (error as {code?: string}).code !== 'trash-blocked') throw error; }
  };
  await runConcurrently(purgeFirst ? [purge, restore] : [restore, purge], faults);
  expect(faults).toEqual([]);
  expect(purged && restored).toBe(false);
  const fresh = await new PageStore(db).getPage(child.id);
  if (restored) expect(fresh).not.toBeNull();
  if (purged) expect(fresh).toBeNull();
}

export async function bulkPurgeTrashRace(db: Db, writerDb: Db, trashFirst: boolean): Promise<void> {
  const store = new PageStore(db);
  const writer = new PageStore(writerDb);
  const host = await store.upsertPage({data: emptyPageSnapshot()});
  const database = await store.createDatabase({pageId: host.id});
  const row = await store.createRow(database.id);
  const child = await store.upsertPage({parentId: row.id, data: emptyPageSnapshot()});
  const trash = async () => {expect(await writer.deletePage(host.id)).toBe(true);};
  const purge = async () => {await store.purgeTrash();};
  const faults: unknown[] = [];
  await runConcurrently(trashFirst ? [trash, purge] : [purge, trash], faults);
  expect(faults).toEqual([]);
  const persisted = await db.query<{deleted_at: unknown}>('SELECT deleted_at FROM pages WHERE id = ANY($1)', [[host.id, row.id, child.id]]);
  expect([0, 3]).toContain(persisted.length);
  expect(persisted.every(p => p.deleted_at !== null)).toBe(true);
  expect(await new PageStore(db).getPage(child.id)).toBeNull();
}
