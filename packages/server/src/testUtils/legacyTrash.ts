import {expect} from 'vitest';
import {emptyPageSnapshot} from '@book.dev/sdk';
import {PageStore} from '../store';
import {runMigrations} from '../migrations';
import type {Db} from '../dbCore';
export const trashMigration = '0031_trash_dependency_batches';
export async function legacyTrash(db: Db, action: 'restore' | 'purge' | 'repeat') {
  const store = new PageStore(db);
  const host = await store.upsertPage({data: emptyPageSnapshot()});
  const database = await store.createDatabase({pageId: host.id});
  const live = await store.createRow(database.id);
  const prior = await store.createRow(database.id);
  const child = await store.upsertPage({parentId: live.id, data: emptyPageSnapshot()});
  const nested = await store.createDatabase({pageId: child.id});
  const nestedRow = await store.createRow(nested.id);
  await db.query('UPDATE pages SET deleted_at = \'2000-01-01\' WHERE id = $1', [prior.id]);
  await db.query('UPDATE pages SET deleted_at = \'2001-01-01\' WHERE id = $1', [host.id]);
  await db.query('DELETE FROM _migrations WHERE name = $1', [trashMigration]);
  // Replay the full legacy upgrade, including batch identity; assertions below are unchanged.
  await db.query('DELETE FROM _migrations WHERE name = $1', ['0032_trash_batch_identity']);
  await runMigrations(db);
  const stamps = () => db.query('SELECT id, deleted_at FROM pages WHERE id = ANY($1) ORDER BY id', [[host.id, live.id, prior.id, child.id, nestedRow.id]]);
  const before = await stamps();
  const inherited = await db.query<{same: boolean}>('SELECT bool_and(deleted_at = (SELECT deleted_at FROM pages WHERE id = $1)) AS same FROM pages WHERE id = ANY($2)', [host.id, [live.id, child.id, nestedRow.id]]);
  expect(inherited[0]?.same).toBe(true);
  expect(await db.query('SELECT id FROM pages WHERE id = $1 AND deleted_at = \'2000-01-01\'', [prior.id])).toHaveLength(1);
  await runMigrations(db);
  expect(await stamps()).toEqual(before);
  await db.query('DELETE FROM _migrations WHERE name = $1', [trashMigration]);
  await runMigrations(db);
  expect(await stamps()).toEqual(before);
  if (action === 'repeat') {
    expect(await store.deletePage(host.id)).toBe(false);
    expect(await stamps()).toEqual(before);
  } else if (action === 'purge') {
    expect(await store.purgePage(host.id)).toBe(true);
    expect(await stamps()).toEqual([]);
  } else {
    await store.restorePage(host.id);
    const fresh = new PageStore(db);
    expect(await fresh.getPage(live.id)).not.toBeNull();
    expect(await fresh.getPage(nestedRow.id)).not.toBeNull();
    expect(await fresh.getPage(prior.id)).toBeNull();
    expect((await fresh.listTrash()).map(page => page.id)).toContain(prior.id);
    expect(await fresh.restorePage(prior.id)).not.toBeNull();
  }
}
