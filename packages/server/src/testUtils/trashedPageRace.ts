import {expect} from 'vitest';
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
