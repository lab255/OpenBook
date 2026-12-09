import {afterAll, beforeAll, expect, test} from 'vitest';
import {assertHolds, canonicalKey, explore} from '@book.dev/verify';
import {ancestorTrashed, treeModel, type TreeState} from '@book.dev/verify/models/write-tree';
import {CLIENT_HEADER, type PageSnapshot} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {createApp} from './app';

let db: PgliteDb;
let store: PageStore;
const ids = [
  '10000000-0000-4000-8000-000000000000',
  '10000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000002',
];
const snapshot = (content: number): PageSnapshot => ({
  editorjs: {blocks: []},
  values: [['value', content]],
  names: [],
});
const contentOf = (data: PageSnapshot): number => Number(data.values[0]![1]);
beforeAll(async () => {
  db = await PgliteDb.create('memory://');
  store = new PageStore(db);
  await store.migrate();
});
afterAll(async () => { await db.close(); });

async function seed(count: number): Promise<void> {
  await db.query('DELETE FROM pages');
  for (let i = 0; i < count; i++) {
    await store.upsertPage({
      id: ids[i],
      name: `page-${i}`,
      data: snapshot(0),
      parentId: i ? ids[i - 1] : null,
    });
  }
}
interface TreeRow {
  id: string;
  parent_id: string | null;
  position: number;
  deleted_at: unknown;
  data: PageSnapshot;
  versions: PageSnapshot[];
}
async function compare(state: TreeState): Promise<void> {
  const rows = await db.query<TreeRow>(`
    SELECT id,parent_id,position,deleted_at,data,
      COALESCE((SELECT jsonb_agg(v.data) FROM page_versions v WHERE v.page_id = pages.id), '[]') AS versions
    FROM pages ORDER BY id`);
  expect(rows.map(row => ({
    id: ids.indexOf(row.id),
    parent: row.parent_id === null ? -1 : ids.indexOf(row.parent_id),
    position: row.position,
    trashed: row.deleted_at !== null,
    content: contentOf(row.data),
    versions: row.versions.map(contentOf).sort(),
  }))).toEqual(state.pages.flatMap((page, id) => page.exists ? [{
    id,
    parent: page.parent,
    position: page.position,
    trashed: page.stamp !== null,
    content: page.content,
    versions: [...page.versions].sort(),
  }] : []));
  const fresh = new PageStore(db);
  expect((await fresh.listPages()).map(page => page.id).sort()).toEqual(
    state.pages.flatMap((page, i) => page.exists && page.stamp === null ? [ids[i]] : []).sort(),
  );
}
async function apply(action: string, before: TreeState, after: TreeState): Promise<void> {
  const [operation, rawId, rawValue] = action.split(':');
  const n = Number(rawId);
  const id = ids[n]!;
  const value = Number(rawValue);
  if (operation === 'save') {
    const prior = await db.query('SELECT data,updated_at,xmin::text FROM pages WHERE id = $1', [id]);
    const save = store.upsertPage({id, name: `page-${n}`, data: snapshot(value), parentId: null});
    if (before.pages[n]!.stamp !== null || ancestorTrashed(before.pages, n)) await expect(save).rejects.toThrow('page is in trash');
    else await save;
    if (contentOf(prior[0]!.data as PageSnapshot) === value) {
      expect(await db.query('SELECT data,updated_at,xmin::text FROM pages WHERE id = $1', [id])).toEqual(prior);
    }
  }
  if (operation === 'move') {
    const move = store.movePage(id, value < 0 ? null : ids[value]!, [id]);
    if (ancestorTrashed(before.pages, n) || (value >= 0 && (before.pages[value]!.stamp !== null || ancestorTrashed(before.pages, value)))) await expect(move).rejects.toThrow('page is in trash');
    else await move;
  }
  if (operation === 'trash') {
    if (ancestorTrashed(before.pages, n)) await expect(store.deletePage(id)).rejects.toThrow('page is in trash');
    else await store.deletePage(id);
    const trashed = await db.query<{id: string}>('SELECT id FROM pages WHERE deleted_at IS NOT NULL');
    const expected = after.pages.flatMap((page, i) => page.exists && page.stamp !== null ? [ids[i]] : []);
    expect(trashed.map(row => row.id).sort()).toEqual(expected.sort());
    // This intentionally replaces the production timestamps AFTER checking the
    // trashed set. It masks clock collisions, which have separate unmodified-
    // clock store/HTTP reproductions below. This is not clock conformance.
    for (const row of trashed) {
      const stamp = after.pages[ids.indexOf(row.id)]!.stamp!;
      await db.query('UPDATE pages SET deleted_at = $2 WHERE id = $1', [row.id, new Date(stamp * 1000)]);
    }
  }
  if (operation === 'restore' || operation === 'purge') {
    const result = operation === 'restore' ? store.restorePage(id) : store.purgePage(id);
    if (ancestorTrashed(before.pages, n)) await expect(result).rejects.toMatchObject({code: 'trash-blocked'});
    else await result;
  }
  if (operation === 'version') {
    const wanted = before.pages[n]!.versions[value];
    const versions = await store.listPageVersions(id);
    const snapshots = await Promise.all(versions.map(version => store.getPageVersion(id, version.id)));
    const version = snapshots.find(candidate => contentOf(candidate!.data) === wanted)!;
    const save = store.upsertPage({id, name: `page-${n}`, data: version.data}, undefined, {captureMode: 'force'});
    if (before.pages[n]!.stamp !== null || ancestorTrashed(before.pages, n)) await expect(save).rejects.toThrow('page is in trash');
    else await save;
  }
}

test('W1-W4,W7 every graph edge: three pages, depth two, full forest and fresh-store reads', async () => {
  const model = treeModel({pageCount: 3, maxDepth: 2});
  const graph = explore(model);
  expect(graph.complete).toBe(true);
  expect([graph.states, graph.transitions]).toEqual([77, 222]);
  assertHolds(graph);
  type Edge = {action: string; state: TreeState};
  const initial = model.init()[0]!;
  const queue: {state: TreeState; path: Edge[]}[] = [{state: initial, path: []}];
  const visited = new Set([canonicalKey(initial)]);
  let edges = 0;
  const started = performance.now();
  for (let index = 0; index < queue.length; index++) {
    const node = queue[index]!;
    for (const edge of model.next(node.state)) {
      if (performance.now() - started > 40_000) throw new Error('tree replay exceeded its 40s budget');
      await seed(3);
      let before = initial;
      const path = [...node.path, edge];
      for (const step of path) {
        await apply(step.action, before, step.state);
        try { await compare(step.state); } catch (error) {
          console.error(`Failing tree path: ${path.map(s=>s.action).join(' -> ')}`);
          throw error;
        }
        before = step.state;
      }
      edges++;
      const key = canonicalKey(edge.state);
      if (!visited.has(key)) {
        visited.add(key);
        queue.push({state: edge.state, path});
      }
    }
  }
  expect(edges).toBe(graph.transitions);
  expect(visited.size).toBe(graph.states);
  process.stdout.write(`Tree: ${visited.size} states, ${edges} edges replayed at depth two\n`);
}, 55_000);

for (const transport of ['store', 'HTTP'] as const) {
  test(`KNOWN VIOLATION W4-COLLISION PGlite millisecond timestamps across separate ${transport} deletes`, async () => {
    const trials = 80;
    let collisions = 0;
    let wrongRestores = 0;
    const app = createApp(store);
    for (let attempt = 0; attempt < trials; attempt++) {
      await seed(2);
      if (transport === 'store') {
        // Independent calls: no shared enclosing transaction and no injected clock.
        await store.deletePage(ids[1]!);
        await store.deletePage(ids[0]!);
      } else {
        const responses = await Promise.all([ids[1]!, ids[0]!].map(id =>
          app.request(`/api/pages/${id}`, {method: 'DELETE', headers: {[CLIENT_HEADER]: '1'}})));
        expect(responses.map(response => response.status)).toEqual([204, 204]);
      }
      const [row] = await db.query<{same: boolean}>(`
        SELECT (SELECT deleted_at FROM pages WHERE id = $1) =
               (SELECT deleted_at FROM pages WHERE id = $2) AS same`, [ids[0], ids[1]]);
      if (row!.same) collisions++;
      await store.restorePage(ids[0]!);
      if (await new PageStore(db).getPage(ids[1]!)) wrongRestores++;
    }
    const message = `W4-COLLISION ${transport}: ${collisions}/${trials} collisions, `
      + `${wrongRestores}/${trials} wrong restores. No hit: investigate timing or a fix; update the registry.`;
    // Whether two independent deletes share a millisecond depends on the
    // machine (a laptop hits it within 80 trials; a CI runner may never). A
    // probabilistic outcome must not gate CI, so a run without a collision says
    // so loudly and passes. Every collision that does occur must restore the
    // wrong page. The deterministic pin of the mechanism is the next test.
    if (collisions === 0) {
      console.warn(`[W4-COLLISION] NOT DEMONSTRATED on this run (${transport}): ${message}`);
    } else {
      process.stdout.write(`${message}\n`);
    }
    expect(wrongRestores, message).toBe(collisions);
  }, 15_000);
}

test('KNOWN VIOLATION W4-COLLISION mechanism: restore groups independent deletes by equal stamp', async () => {
  await seed(2);
  await store.deletePage(ids[1]!);
  await store.deletePage(ids[0]!);
  // Two separate deletes; only the stamp equality that a shared millisecond
  // produces naturally is forced here, so the restore rule is pinned on every run.
  await db.query(
    'UPDATE pages SET deleted_at = (SELECT deleted_at FROM pages WHERE id = $1) WHERE id = $2',
    [ids[0], ids[1]],
  );
  await store.restorePage(ids[0]!);
  expect(
    await new PageStore(db).getPage(ids[1]!),
    'W4-COLLISION fixed? Assert the independently deleted page stays trashed and remove the registry row.',
  ).toBeTruthy();
});

test('W4 distinct-time nested trash stays trashed', async () => {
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

test('W4-GAP dependent restore is refused; retention purges only the visible middle root', async () => {
  await seed(3);
  await store.deletePage(ids[1]!);
  await db.query('UPDATE pages SET deleted_at = \'2000-01-01\' WHERE deleted_at IS NOT NULL');
  // The UI only lists the middle trash root; restoring this unlisted leaf
  // requires its ID through the API/in-process client.
  expect((await store.listTrash()).map(page => page.id)).toEqual([ids[1]]);
  const app = createApp(store);
  const response = await app.request(`/api/pages/${ids[2]}/restore`, {
    method: 'POST', headers: {[CLIENT_HEADER]: '1'},
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({code: 'trash-blocked', reason: 'ancestor'});
  await store.deletePage(ids[0]!);
  await store.restorePage(ids[0]!);
  const message = 'The prior middle trash batch remains intact and visible.';
  expect(await new PageStore(db).getPage(ids[2]!), message).toBeNull();
  expect(await store.getPage(ids[0]!)).not.toBeNull();
  expect((await store.listTrash()).map(page => page.id), message).not.toContain(ids[2]);
  expect((await store.listTrash()).map(page => page.id)).toEqual([ids[1]]);
  await store.purgeExpired(0);
  expect(await db.query('SELECT id FROM pages WHERE id = ANY($1)', [[ids[1], ids[2]]]), message).toEqual([]);
});
