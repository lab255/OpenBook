import {afterAll, beforeAll, expect, test} from 'vitest';
import {assertHolds, explore} from '@book.dev/verify';
import {treeModel, type TreeState} from '@book.dev/verify/models/write-tree';
import {PgliteDb} from './db';
import {PageStore} from './store';
import type {PageSnapshot} from '@book.dev/sdk';

let db: PgliteDb;
let store: PageStore;
const ids = ['10000000-0000-4000-8000-000000000000', '10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'];
const snapshot = (content: number): PageSnapshot => ({editorjs: {blocks: []}, values: [['value', content]], names: []});
const contentOf = (data: PageSnapshot): number => Number(data.values[0]![1]);
beforeAll(async () => {db = await PgliteDb.create('memory://'); store = new PageStore(db); await store.migrate();});
afterAll(async () => {await db.close();});
async function seed(count: number): Promise<void> {
  await db.query('DELETE FROM pages');
  for (let i = 0; i < count; i++) await store.upsertPage({id: ids[i], name: `page-${i}`, data: snapshot(0), parentId: i ? ids[i - 1] : null});
}
async function compare(state: TreeState): Promise<void> {
  const rows = await db.query<{id: string; parent_id: string | null; position: number; deleted_at: unknown; data: PageSnapshot}>('SELECT id,parent_id,position,deleted_at,data FROM pages ORDER BY id');
  expect(rows.map(row => ({id: ids.indexOf(row.id), parent: row.parent_id === null ? -1 : ids.indexOf(row.parent_id), position: row.position, trashed: row.deleted_at !== null, content: contentOf(row.data)}))).toEqual(
    state.pages.flatMap((p, id) => p.exists ? [{id, parent: p.parent, position: p.position, trashed: p.stamp !== null, content: p.content}] : []),
  );
  const fresh = new PageStore(db);
  for (let i = 0; i < state.pages.length; i++) {
    const p = state.pages[i]!;
    const live = await fresh.getPage(ids[i]!);
    expect(live !== null).toBe(p.exists && p.stamp === null);
    const versions = await fresh.listPageVersions(ids[i]!);
    const values = await Promise.all(versions.map(async v => contentOf((await fresh.getPageVersion(ids[i]!, v.id))!.data)));
    expect(values.sort()).toEqual([...p.versions].sort());
  }
}
async function apply(action: string, state: TreeState): Promise<void> {
  const [op, rawId, rawValue] = action.split(':');
  const n = Number(rawId); const id = ids[n]!; const value = Number(rawValue);
  if (op === 'save') {
    const before = await db.query('SELECT data,updated_at,xmin::text FROM pages WHERE id = $1', [id]);
    await store.upsertPage({id, name: `page-${n}`, data: snapshot(value), parentId: null});
    if (contentOf(before[0]!.data as PageSnapshot) === value) {
      expect(await db.query('SELECT data,updated_at,xmin::text FROM pages WHERE id = $1', [id])).toEqual(before);
    }
  }
  if (op === 'move') await store.movePage(id, value < 0 ? null : ids[value]!, [id]);
  if (op === 'trash') {
    await store.deletePage(id);
    // Logical clock injection only: preserve the exact groups production selected,
    // replacing wall time with the model timestamp for deterministic comparison.
    for (let i = 0; i < state.pages.length; i++) if (state.pages[i]!.stamp !== null) {
      await db.query('UPDATE pages SET deleted_at = $2 WHERE id = $1', [ids[i], new Date(state.pages[i]!.stamp! * 1000)]);
    }
  }
  if (op === 'restore') await store.restorePage(id);
  if (op === 'purge') await store.purgePage(id);
  if (op === 'version') {
    const versions = await store.listPageVersions(id);
    const version = await store.getPageVersion(id, versions[value]!.id);
    await store.upsertPage({id, name: `page-${n}`, data: version!.data}, undefined, {captureMode: 'force'});
  }
}

test('W1-W4,W7 replay every tree-model trace: two pages, depth two, compare full forest and reload each edge', async () => {
  const model = treeModel({pageCount: 2, maxDepth: 2});
  const graph = explore(model);
  expect(graph.complete).toBe(true);
  expect([graph.states, graph.transitions]).toEqual([38, 83]);
  assertHolds(graph);
  let traces = 0;
  const walk = async (s: TreeState, path: {action: string; state: TreeState}[]): Promise<void> => {
    const edges = model.next(s);
    if (!edges.length) {
      await seed(2);
      for (const edge of path) {await apply(edge.action, edge.state); await compare(edge.state);}
      traces++;
    }
    for (const edge of edges) await walk(edge.state, [...path, edge]);
  };
  await walk(model.init()[0]!, []);
  expect(traces).toBeGreaterThan(100);
  process.stdout.write(`Tree depth-two traces: ${traces}\n`);
}, 30_000);

test('KNOWN VIOLATION W4-COLLISION same transaction timestamp merges distinct nested trash batches', async () => {
  await seed(2);
  // now() is transaction-scoped: no mocked SQL or clock needed.
  await db.begin(async tx => {
    const active = new PageStore(tx);
    await active.deletePage(ids[1]!);
    await active.deletePage(ids[0]!);
  });
  await store.restorePage(ids[0]!);
  expect(await new PageStore(db).getPage(ids[1]!), 'W4-COLLISION fixed? Remove registry entry and assert the child stays trashed.').not.toBeNull();
});

test('W4 distinct-time nested trash stays trashed; trash/restore preserves tree structure', async () => {
  await seed(3);
  await store.deletePage(ids[1]!);
  await db.query('UPDATE pages SET deleted_at = \'2000-01-01\' WHERE deleted_at IS NOT NULL');
  await store.deletePage(ids[0]!);
  await store.restorePage(ids[0]!);
  const fresh = new PageStore(db);
  expect(await fresh.getPage(ids[0]!)).not.toBeNull();
  expect(await fresh.getPage(ids[1]!)).toBeNull();
  expect(await fresh.getPage(ids[2]!)).toBeNull();
});

test('KNOWN VIOLATION W4-GAP restore stops at an older trashed ancestor inside the subtree', async () => {
  await seed(3);
  await store.deletePage(ids[1]!); // middle and leaf, batch 1
  await db.query('UPDATE pages SET deleted_at = \'2000-01-01\' WHERE deleted_at IS NOT NULL');
  await store.restorePage(ids[2]!); // leaf live under trashed middle
  await store.deletePage(ids[0]!); // root and leaf, batch 2
  await store.restorePage(ids[0]!);
  expect(await new PageStore(db).getPage(ids[2]!), 'W4-GAP fixed? Remove registry row and restore the whole second batch.').toBeNull();
  expect(await store.getPage(ids[0]!)).not.toBeNull();
});
