import {emptyPageSnapshot, HttpDataClient} from '@book.dev/sdk';
import {expect, vi} from 'vitest';
import {createApp} from '../app';
import type {Db} from '../db';
import {PageHub} from '../hub';
import {LocalDataClient} from '../localClient';
import {PageStore} from '../store';

export async function databaseRevisionRace(first: Db, second: Db) {
  const store = new PageStore(first);
  const page = await store.upsertPage({name: 'Collaboration', data: emptyPageSnapshot()});
  const db = await store.createDatabase({pageId: page.id, schema: {properties: [], views: [
    {id: 'form', name: 'Survey', type: 'form', filters: [], sorts: []},
  ]}});
  expect(db.rev).toBe(1);
  await store.setDatabaseFormCapabilityHash(db.id, 'form', 'published');
  const hub = new PageHub();
  const publish = vi.fn();
  hub.subscribeRows(db.id, publish);
  const local = new LocalDataClient(store, hub);
  const app = createApp(new PageStore(second), undefined, hub);
  const remote = new HttpDataClient('http://localhost', undefined, {
    fetchImpl: async (input, init) => app.request(input, init),
  });
  const writes = await Promise.allSettled([local, remote].map((client, i) =>
    client.updateDatabase(db.id, {expectedRev: 1, schema: {...db.schema, propertyGroups: [{id: 'group', name: String(i)}]}})));
  expect(writes.filter((w) => w.status === 'fulfilled')).toHaveLength(1);
  const current = await remote.getPageDatabase(page.id);
  expect(current?.rev).toBe(2);
  // Who may change it comes with the answer to opening it, not with one to a save.
  const {access, ...stored} = current!;
  expect(access).toEqual({edit: true});
  const conflict = {status: 409, code: 'rev-conflict', details: {
    expectedRev: 1, currentRev: 2, current: stored, entity: {kind: 'database', id: db.id}, retryable: false,
    links: {self: `/api/databases/${db.id}`, versionHistory: null},
  }};
  expect(writes.find((w) => w.status === 'rejected')).toMatchObject({reason: conflict});
  const stale = {expectedRev: 1, schema: {properties: [], views: []}};
  await expect(remote.updateDatabase(db.id, stale)).rejects.toMatchObject(conflict);
  await expect(local.updateDatabase(db.id, stale)).rejects.toMatchObject(conflict);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(await store.getDatabaseFormCapabilityHash(db.id, 'form')).toBe('published');
  expect(await remote.getDatabase(db.id)).toEqual(current);
  expect(await remote.updateDatabase(db.id, {expectedRev: 2, schema: current!.schema})).toEqual(stored);
  expect(await remote.updateDatabase(db.id, {expectedRev: 1, schema: current!.schema})).toEqual(stored);
  expect((await remote.updateDatabase(db.id, {name: 'Legacy'})).rev).toBe(3);
  const cleared = await remote.updateDatabase(db.id, {expectedRev: 3, name: null});
  expect(cleared).toMatchObject({name: null, rev: 4});

  // A restored ID must not accept a token from before the purge, even
  // when the backup predates revision support or the final local edit.
  for (const rev of [7, undefined]) {
    const prior = await store.getDatabase(db.id);
    await store.deletePage(page.id);
    expect(await store.purgePage(page.id)).toBe(true);
    await store.importBundle({mode: 'overwrite', pages: [page], databases: [{...db, rev, name: rev ? 'Recent' : 'Legacy'}]});
    const restored = await store.getDatabase(db.id);
    expect(restored!.rev).toBeGreaterThan(Math.max(prior!.rev!, rev ?? 0));
    await expect(local.updateDatabase(db.id, {expectedRev: prior!.rev, name: 'Late'})).rejects.toMatchObject({status: 409});
  }
}
