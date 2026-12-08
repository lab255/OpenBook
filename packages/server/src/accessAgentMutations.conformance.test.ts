import {afterAll, beforeAll, expect, test} from 'vitest';
import {PageStore} from './store';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';
let f: AccessFixture;
beforeAll(async () => { f = await accessFixture(); });
afterAll(async () => { await f.close(); });

for (const shape of ['child', 'database-row', 'row-descendant'] as const) {
  test(`R1 PAT trash and restore cannot bypass a suggest ${shape}`, async () => {
    const parent = await f.page();
    await f.store.setPageAgentEdits(parent.id, 'direct');
    const firstChild = shape === 'child'
      ? await f.store.upsertPage({parentId: parent.id, data: snapshot})
      : await f.store.createRow((await f.store.createDatabase({pageId: parent.id})).id, {});
    const child = shape === 'row-descendant'
      ? await f.store.upsertPage({parentId: firstChild.id, data: snapshot}) : firstChild;
    if (shape === 'row-descendant') await f.store.setPageAgentEdits(firstChild.id, 'direct');
    await f.store.setPageAgentEdits(child.id, 'suggest');
    const app = f.app();
    const headers = f.headers['write-pat'];
    expect((await app.request(`/api/pages/${child.id}`, {method: 'DELETE', headers})).status).toBe(403);
    expect((await app.request(`/api/pages/${parent.id}`, {method: 'DELETE', headers})).status).toBe(403);
    expect(await new PageStore(f.db).getPage(parent.id)).not.toBeNull();
    expect(await new PageStore(f.db).getPage(child.id)).not.toBeNull();
    await f.store.deletePage(parent.id);
    expect((await app.request(`/api/pages/${parent.id}/restore`, {method: 'POST', headers})).status).toBe(403);
    expect(await new PageStore(f.db).getPage(parent.id)).toBeNull();
    // The same affected set is admitted when every page allows direct edits.
    // Legacy policy state, also reachable when a policy change wins a trash race.
    await f.db.query('UPDATE pages SET agent_edits = \'direct\' WHERE id = $1', [child.id]);
    expect((await app.request(`/api/pages/${parent.id}/restore`, {method: 'POST', headers})).status).toBe(200);
    expect((await app.request(`/api/pages/${parent.id}`, {method: 'DELETE', headers})).status).toBe(204);
  });
}

test('R3 row ordering is atomic and checks all rows whose positions change', async () => {
  const page = await f.page();
  await f.store.setPageAgentEdits(page.id, 'direct');
  const database = await f.store.createDatabase({pageId: page.id});
  const a = await f.store.createRow(database.id, {});
  const b = await f.store.createRow(database.id, {});
  await f.store.setPageAgentEdits(a.id, 'direct');
  await f.store.setPageAgentEdits(b.id, 'suggest');
  const request = () => f.app().request(`/api/databases/${database.id}/rows/order`, {
    method: 'PUT', headers: {'Content-Type': 'application/json', ...f.headers['write-pat']},
    body: JSON.stringify({orderedIds: [b.id, a.id]}),
  });
  expect((await request()).status).toBe(403);
  expect((await new PageStore(f.db).listRows(database.id)).map((r) => r.id)).toEqual([a.id, b.id]);
  await f.store.setPageAgentEdits(b.id, 'direct');
  expect((await request()).status).toBe(200);
  expect((await new PageStore(f.db).listRows(database.id)).map((r) => r.id)).toEqual([b.id, a.id]);
});

// PGlite's transaction mutex supplies the same writer exclusion as the SQL
// affected-row locks on Postgres. Hold the real transaction after its policy read, not
// merely at the HTTP authorization gate.
for (const operation of ['trash', 'restore', 'order'] as const) {
  for (const changeFirst of [false, true]) {
    for (const change of ['page-mode', 'instance-mode', 'reparent'] as const) {
      if (operation === 'order' && change === 'reparent') continue;
      test(`R1/R3 ${operation} races ${change}, changeFirst=${changeFirst}`, async () => {
        const {vi} = await import('vitest');
        const fixture = await accessFixture();
        let release!: () => void;
        const held = new Promise<void>((r) => { release = r; });
        let entered!: () => void;
        const ready = new Promise<void>((r) => { entered = r; });
        try {
          const parent = await fixture.page();
          await fixture.store.setPageAgentEdits(parent.id, 'direct');
          await fixture.store.updateInstanceConfig({agentEdits: 'direct'});
          const database = operation === 'order' ? await fixture.store.createDatabase({pageId: parent.id}) : null;
          const child = database
            ? await fixture.store.createRow(database.id, {})
            : await fixture.store.upsertPage({parentId: change === 'reparent' ? null : parent.id, data: snapshot});
          const second = database ? await fixture.store.createRow(database.id, {}) : null;
          if (change === 'reparent') await fixture.store.setPageAgentEdits(child.id, 'suggest');
          if (operation === 'restore') {
            await fixture.store.deletePage(parent.id);
            // To participate in restore, the concurrently attached child must
            // belong to the root's trash batch, exactly as the operation defines it.
            if (change === 'reparent') await fixture.db.query(
              'UPDATE pages SET (deleted_at, trash_batch_id) = (SELECT deleted_at, trash_batch_id FROM pages WHERE id = $1) WHERE id = $2', [parent.id, child.id],
            );
          }
          let policyRead = false;
          let mutationApplied = false;
          let changeFinished = false;
          const originalBegin = fixture.db.begin.bind(fixture.db);
          type Db = import('./dbCore').Db;
          const wrap = (db: Db): Db => ({
            query: async <T>(sql: string, params?: unknown[]) => {
              const rows = await db.query<T>(sql, params);
              if (sql.includes('SELECT id, agent_edits FROM affected')) {
                policyRead = true;
                if (!changeFirst) { entered(); await held; }
              }
              if (policyRead && (sql.includes('UPDATE pages SET deleted_at') || sql.startsWith('UPDATE pages SET position'))) mutationApplied = true;
              return rows;
            },
            begin: (fn, options) => db.begin((tx) => fn(wrap(tx)), options),
            close: () => db.close(),
          });
          let first = true;
          vi.spyOn(fixture.db, 'begin').mockImplementation(async (fn) => {
            if (first) {
              first = false;
              if (changeFirst) { entered(); await held; }
            }
            return originalBegin((tx) => fn(wrap(tx)));
          });
          const app = fixture.app();
          const path = operation === 'order' ? `/api/databases/${database!.id}/rows/order`
            : `/api/pages/${parent.id}${operation === 'restore' ? '/restore' : ''}`;
          const pending = app.request(path, {
            method: operation === 'order' ? 'PUT' : operation === 'trash' ? 'DELETE' : 'POST',
            headers: {'Content-Type': 'application/json', ...fixture.headers['write-pat']},
            ...(operation === 'order' ? {body: JSON.stringify({orderedIds: [second!.id, child.id]})} : {}),
          });
          await ready;
          const changing = (async () => {
            // Inject legacy/racing policy state even if trash won; route assertions stay unchanged.
            if (change === 'page-mode') await fixture.db.query('UPDATE pages SET agent_edits = \'suggest\' WHERE id = $1', [child.id]);
            if (change === 'instance-mode') await fixture.store.updateInstanceConfig({agentEdits: 'suggest'});
            if (change === 'reparent') await fixture.db.query('UPDATE pages SET parent_id = $1 WHERE id = $2', [parent.id, child.id]);
            changeFinished = true;
            if (!changeFirst) expect(mutationApplied).toBe(true);
          })();
          if (changeFirst) await changing;
          else {
            await new Promise<void>((r) => setImmediate(r));
            expect(changeFinished).toBe(false);
          }
          release();
          const [response] = await Promise.all([pending, changing]);
          expect(response.status).toBe(changeFirst ? 403 : operation === 'trash' ? 204 : 200);
          const reload = new PageStore(fixture.db);
          if (operation === 'order') {
            expect((await reload.listRows(database!.id)).map((r) => r.id)).toEqual(changeFirst ? [child.id, second!.id] : [second!.id, child.id]);
          } else {
            expect(Boolean(await reload.getPage(parent.id))).toBe(operation === 'trash' ? changeFirst : !changeFirst);
          }
        } finally {
          release();
          vi.restoreAllMocks();
          await fixture.close();
        }
      });
    }
  }
}

test('R1 bulk refusal does not disclose an unreadable descendant ID', async () => {
  const parent = await f.page();
  await f.store.setPageAgentEdits(parent.id, 'direct');
  const child = await f.store.upsertPage({parentId: parent.id, data: snapshot});
  await f.store.setPageVisibility(child.id, 'restricted');
  await f.store.setPageAgentEdits(child.id, 'suggest');
  const token = await f.mint('write', 'writer');
  const app = f.app();
  expect((await app.request(`/api/pages/${child.id}`, {headers: token.headers})).status).toBe(404);
  const response = await app.request(`/api/pages/${parent.id}`, {method: 'DELETE', headers: token.headers});
  expect(response.status).toBe(403);
  expect(await response.text()).not.toContain(child.id);
});
