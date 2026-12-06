import {afterEach, beforeEach, expect, test} from 'vitest';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';
import {PageStore} from './store';
let f: AccessFixture;
beforeEach(async () => { f = await accessFixture(); });
afterEach(async () => { await f.close(); });

async function siblings() {
  const parent = await f.page();
  const s1 = await f.store.upsertPage({parentId: parent.id, data: snapshot});
  const s2 = await f.store.upsertPage({parentId: parent.id, data: snapshot});
  const x = await f.page();
  await f.store.movePage(x.id, parent.id, [s1.id, s2.id, x.id]);
  await f.store.setPageAgentEdits(x.id, 'direct');
  return {parent, s1, s2, x};
}
async function order(parent: string) {
  return (await new PageStore(f.db).listPages()).filter((p) => p.parentId === parent).map((p) => p.id);
}

test('U1 moving a direct page cannot swap suggest siblings', async () => {
  const {parent, s1, s2, x} = await siblings();
  const response = await f.app().request(`/api/pages/${x.id}/move`, {method: 'PUT',
    headers: {'Content-Type': 'application/json', ...f.headers['write-pat']},
    body: JSON.stringify({parentId: parent.id, orderedIds: [s2.id, s1.id, x.id]}),
  });
  expect(response.status).toBe(403);
  expect(await order(parent.id)).toEqual([s1.id, s2.id, x.id]);
});

test('U1 placement among suggest siblings preserves their relative order', async () => {
  const {parent, s1, s2, x} = await siblings();
  const response = await f.app().request(`/api/pages/${x.id}/move`, {method: 'PUT',
    headers: {'Content-Type': 'application/json', ...f.headers['write-pat']},
    body: JSON.stringify({parentId: parent.id, orderedIds: [s1.id, x.id, s2.id]}),
  });
  expect(response.status).toBe(200);
  expect(await order(parent.id)).toEqual([s1.id, x.id, s2.id]);
});

test('U1 unreadable direct siblings cannot be reordered by a token', async () => {
  const {parent, s1, s2, x} = await siblings();
  for (const p of [s1, s2]) {
    await f.store.setPageAgentEdits(p.id, 'direct');
    await f.store.setPageVisibility(p.id, 'restricted');
  }
  const token = await f.mint('write', 'writer');
  const response = await f.app().request(`/api/pages/${x.id}/move`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...token.headers},
    body: JSON.stringify({parentId: parent.id, orderedIds: [s2.id, s1.id, x.id]}),
  });
  expect(response.status).toBe(403);
  expect(await order(parent.id)).toEqual([s1.id, s2.id, x.id]);
});

for (const variant of ['middle', 'padding', 'host'] as const) {
  test(`U2 row reorder rejects ${variant} bypass`, async () => {
    const host = await f.page();
    await f.store.setPageAgentEdits(host.id, variant === 'host' ? 'suggest' : 'direct');
    const db = await f.store.createDatabase({pageId: host.id});
    const rows = await Promise.all([0, 1, 2].map(() => f.store.createRow(db.id, {})));
    for (const [i, row] of rows.entries()) await f.store.setPageAgentEdits(row.id, i === 1 && variant !== 'host' ? 'suggest' : 'direct');
    const pad = await f.page();
    const ids = variant === 'padding' ? [pad.id, pad.id, rows[0]!.id, rows[2]!.id] : rows.map((r) => r.id).reverse();
    const response = await f.app().request(`/api/databases/${db.id}/rows/order`, {method: 'PUT',
      headers: {'Content-Type': 'application/json', ...f.headers['write-pat']}, body: JSON.stringify({orderedIds: ids}),
    });
    expect([400, 403]).toContain(response.status);
    expect((await new PageStore(f.db).listRows(db.id)).map((r) => r.id)).toEqual(rows.map((r) => r.id));
  });
}

for (const variant of ['unknown', 'duplicate'] as const) {
  test(`U2 ${variant} IDs are rejected even when host and all rows are direct`, async () => {
    const host = await f.page();
    await f.store.setPageAgentEdits(host.id, 'direct');
    const db = await f.store.createDatabase({pageId: host.id});
    const row = await f.store.createRow(db.id, {});
    await f.store.setPageAgentEdits(row.id, 'direct');
    const ids = variant === 'unknown' ? [row.id, (await f.page()).id] : [row.id, row.id];
    const response = await f.app().request(`/api/databases/${db.id}/rows/order`, {method: 'PUT',
      headers: {'Content-Type': 'application/json', ...f.headers['write-pat']}, body: JSON.stringify({orderedIds: ids}),
    });
    expect(response.status).toBe(400);
    expect((await new PageStore(f.db).listRows(db.id)).map(r => r.id)).toEqual([row.id]);
  });
}
