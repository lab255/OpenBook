import {expect} from 'vitest';
import {emptyPageSnapshot, type Principal} from '@book.dev/sdk';
import type {PageStore} from '../store';
import type {Db} from '../dbCore';
export const legacyRestoreShapes = ['child', 'child-subpage', 'row', 'row-subpage'] as const;
export async function legacyLiveDependency(store: PageStore, shape: typeof legacyRestoreShapes[number], parentId?: string) {
  await store.updateInstanceConfig({agentEdits: 'direct'});
  const parent = await store.upsertPage({data: emptyPageSnapshot(), parentId});
  const child = shape.startsWith('row') ? await store.createRow((await store.createDatabase({pageId: parent.id})).id)
    : await store.upsertPage({parentId: parent.id, data: emptyPageSnapshot()});
  const leaf = shape.endsWith('subpage') ? await store.upsertPage({parentId: child.id, data: emptyPageSnapshot()}) : child;
  await store.setPageAgentEdits(leaf.id, 'suggest');
  const live = await Promise.all([...new Set([child.id, leaf.id])].map(id => store.getPage(id)));
  await store.deletePage(parent.id);
  // Existing-content backup exemption recreates the pre-upgrade live-under-trash
  // state using public store APIs. Migration 0031 leaves plain children like this.
  await store.importBundle({mode: 'overwrite', pages: live.map(p => p!), databases: []});
  return {parent, child, leaf, live};
}
export async function legacyAgentRestore(store: PageStore, db: Db, shape: typeof legacyRestoreShapes[number], token: Principal): Promise<void> {
  const {parent, leaf, live} = await legacyLiveDependency(store, shape);
  const state = () => db.query('SELECT * FROM pages ORDER BY id');
  const before = await state();
  await expect(store.restorePage(parent.id, token)).rejects.toMatchObject({status: 403});
  expect(await state()).toEqual(before);
  await expect(store.renamePage(leaf.id, 'still blocked')).rejects.toMatchObject({code: 'page-trashed', containing: true});
  // Human restore still works; direct-mode control succeeds from the same state.
  expect(await store.restorePage(parent.id)).not.toBeNull();
  await store.setPageAgentEdits(leaf.id, 'direct');
  const direct = await Promise.all(live.map(p => store.getPage(p!.id)));
  await store.deletePage(parent.id);
  await store.importBundle({mode: 'overwrite', pages: direct.map(p => p!), databases: []});
  expect(await store.restorePage(parent.id, token)).not.toBeNull();
  expect(await store.renamePage(leaf.id, 'restored')).not.toBeNull();
}
