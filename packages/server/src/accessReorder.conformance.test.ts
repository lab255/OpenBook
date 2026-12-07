import {afterEach, beforeEach, expect, test} from 'vitest';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';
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

test('Y1 sub-millisecond listing order cannot be reversed through a position tie', async () => {
  const {parent, s1, s2, x} = await siblings();
  const [a, b] = [s1, s2].sort((l, r) => l.id.localeCompare(r.id));
  await f.db.query('UPDATE pages SET position = 0, created_at = \'2026-01-01T00:00:00.000600Z\' WHERE id = $1', [a.id]);
  await f.db.query('UPDATE pages SET position = 1, created_at = \'2026-01-01T00:00:00.000100Z\' WHERE id = $1', [b.id]);
  const response = await f.app().request(`/api/pages/${x.id}/move`, {method: 'PUT',
    headers: {'Content-Type': 'application/json', ...f.headers['write-pat']},
    body: JSON.stringify({parentId: parent.id, orderedIds: [b.id, x.id]}),
  });
  expect(response.status).toBe(403);
  expect((await order(parent.id)).filter(id => id !== x.id)).toEqual([a.id, b.id]);
});

test('Y1 generated tied sibling orders preserve the relative listing order of non-direct pages', async () => {
  // Reproducible property generator: position ties, exact timestamp ties,
  // microsecond differences within a millisecond, mixed modes, subsets and
  // permutations. A pair with a non-direct member must keep its listing order.
  let seed = 0x712ab;
  const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
  const app = f.app();
  const seen = {admitted: 0, refused: 0, reordered: 0};
  for (let sample = 0; sample < 120; sample++) {
    const parent = await f.page();
    const pages = [];
    const direct = new Set<string>();
    for (let i = 0, size = 3 + random(4); i < size; i++) {
      const p = await f.store.upsertPage({parentId: parent.id, data: snapshot});
      await f.db.query('UPDATE pages SET position = $2, created_at = \'2026-01-01\'::timestamptz + $3 * interval \'1 microsecond\' WHERE id = $1',
        [p.id, random(4), random(5) * 100]);
      if (random(2) === 0) { await f.store.setPageAgentEdits(p.id, 'direct'); direct.add(p.id); }
      pages.push(p);
    }
    const moved = pages.pop()!;
    await f.store.setPageAgentEdits(moved.id, 'direct');
    const before = (await order(parent.id)).filter(id => id !== moved.id);
    const ids = [...pages.map(p => p.id), moved.id];
    for (let i = ids.length - 1; i > 0; i--) { const j = random(i + 1); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    ids.length = random(ids.length + 1);
    const response = await app.request(`/api/pages/${moved.id}/move`, {method: 'PUT',
      headers: {'Content-Type': 'application/json', ...f.headers['write-pat']}, body: JSON.stringify({parentId: parent.id, orderedIds: ids}),
    });
    expect([200, 403], `sample ${sample}`).toContain(response.status);
    const after = (await order(parent.id)).filter(id => id !== moved.id);
    if (response.status === 200) seen.admitted++; else { seen.refused++; expect(after, `sample ${sample}`).toEqual(before); }
    if (after.join() !== before.join()) seen.reordered++;
    for (const [i, first] of before.entries()) {
      for (const second of before.slice(i + 1)) {
        if (direct.has(first) && direct.has(second)) continue;
        expect(after.indexOf(first), `sample ${sample}: ${first} must stay before ${second}`).toBeLessThan(after.indexOf(second));
      }
    }
  }
  // Not vacuous: the generator reaches admitted moves, refusals, and admitted
  // moves that really reorder direct siblings.
  expect(seen.admitted).toBeGreaterThan(10);
  expect(seen.refused).toBeGreaterThan(10);
  expect(seen.reordered).toBeGreaterThan(0);
});

test('Y3 a root move locks the moved page and rewritten siblings, not stationary roots', async () => {
  const [stationary, shifted, moved] = [await f.page(), await f.page(), await f.page()];
  await f.store.movePage(moved.id, null, [stationary.id, shifted.id, moved.id]);
  await f.store.setPageAgentEdits(moved.id, 'direct');
  type Db = import('./db').Db;
  const locked: string[] = [];
  let advisory = 0;
  const wrap = (db: Db): Db => ({
    query: async (sql, params) => {
      if (sql.startsWith('SELECT id FROM pages WHERE id = ANY') && sql.includes('FOR UPDATE')) locked.push(...params![0] as string[]);
      if (sql.includes('pg_advisory_xact_lock')) advisory++;
      return db.query(sql, params);
    }, begin: (fn, options) => db.begin(tx => fn(wrap(tx)), options), close: () => db.close(),
  });
  // The supplied order names the stationary root at its unchanged index.
  await new PageStore(wrap(f.db)).movePage(moved.id, null, [stationary.id, moved.id, shifted.id], {
    kind: 'user', name: 'agent', subject: 'https://account.book.pub#owner', issuer: 'https://account.book.pub', verifiedVia: 'pat',
  });
  expect([...new Set(locked)].sort()).toEqual([moved.id, shifted.id].sort());
  expect(advisory).toBe(1);
  const roots = (await new PageStore(f.db).listPages()).filter(p => p.parentId == null).map(p => p.id);
  expect(roots.filter(key => [stationary.id, shifted.id, moved.id].includes(key))).toEqual([stationary.id, moved.id, shifted.id]);
});

for (const code of ['40P01', '40001']) {
  for (const persistent of [false, true]) {
    test(`Y4 ${code} from the database is retried, then ends in 409: persistent=${persistent}`, async () => {
      const page = await f.page();
      await f.store.setPageAgentEdits(page.id, 'direct');
      let failures = 0;
      type Db = import('./db').Db;
      const wrap = (db: Db): Db => ({
        query: async (sql, params) => {
          if (sql.includes('FOR SHARE') && (persistent || failures === 0)) {
            failures++; throw Object.assign(new Error('forced transaction conflict'), {code});
          }
          return db.query(sql, params);
        },
        begin: (fn, options) => db.begin(tx => fn(wrap(tx)), options), close: () => db.close(),
      });
      const result = new PageStore(wrap(f.db)).deletePage(page.id, {
        kind: 'user', name: 'agent', subject: 'https://account.book.pub#owner', issuer: 'https://account.book.pub', verifiedVia: 'pat',
      });
      if (persistent) { await expect(result).rejects.toMatchObject({status: 409}); expect(failures).toBe(8); }
      else { expect(await result).toBe(true); expect(failures).toBe(1); }
    });
  }
}

test('Y5 an order id the token cannot read gets one refusal, whether or not it is a live child', async () => {
  const {parent, s1, s2, x} = await siblings();
  await f.store.setPageVisibility(s1.id, 'restricted');
  await f.store.setPageVisibility(s2.id, 'restricted');
  const foreign = await f.page();
  // The writer fixture normally has a grant; remove it for this foreign page.
  await f.db.query('DELETE FROM page_acl WHERE page_id = $1', [foreign.id]);
  const trashed = await f.store.upsertPage({parentId: parent.id, data: snapshot});
  await f.store.setPageVisibility(trashed.id, 'restricted');
  await f.store.deletePage(trashed.id);
  const token = await f.mint('write', 'writer');
  const app = f.app();
  const move = async (orderedIds?: unknown[]) => {
    const response = await app.request(`/api/pages/${x.id}/move`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...token.headers},
      body: JSON.stringify({parentId: parent.id, ...(orderedIds ? {orderedIds} : {})}),
    });
    return {status: response.status, body: await response.text()};
  };
  const before = await order(parent.id);
  // Live unreadable child (unchanged index), unreadable foreign page, unreadable
  // trashed child, an id that names no page, and a string that is not a page id.
  const refusals = [];
  for (const key of [s1.id, foreign.id, trashed.id, '00000000-0000-4000-8000-00000000dead', 'not-a-page-id']) {
    refusals.push(await move(key === s1.id ? [s1.id, x.id] : [x.id, key]));
  }
  for (const refusal of refusals) expect(refusal).toEqual(refusals[0]);
  expect(refusals[0].status).toBe(403);
  expect(refusals[0].body).toContain('omit orderedIds');
  expect(await order(parent.id)).toEqual(before);
  // The remedy the message names works for the same token.
  expect((await move()).status).toBe(200);
  expect(await order(parent.id)).toEqual(before);
});

test('Y5 a readable id that is not a live sibling is still a 400 that says to list again', async () => {
  const {parent, s1, x} = await siblings();
  const elsewhere = await f.page();
  const response = await f.app().request(`/api/pages/${x.id}/move`, {method: 'PUT',
    headers: {'Content-Type': 'application/json', ...f.headers['write-pat']},
    body: JSON.stringify({parentId: parent.id, orderedIds: [s1.id, x.id, elsewhere.id]}),
  });
  expect(response.status).toBe(400);
  // `movePageTool` in the SDK recognises this phrase to list again and retry once.
  expect(await response.text()).toContain('Page order must contain unique live siblings; list pages again');
});

test('Y5 row order ids the token cannot read get one refusal', async () => {
  const host = await f.page();
  await f.store.setPageAgentEdits(host.id, 'direct');
  const db = await f.store.createDatabase({pageId: host.id});
  const row = await f.store.createRow(db.id, {});
  await f.store.setPageAgentEdits(row.id, 'direct');
  const foreign = await f.page();
  await f.db.query('DELETE FROM page_acl WHERE page_id = $1', [foreign.id]);
  const token = await f.mint('write', 'writer');
  const refusals = [];
  for (const key of [foreign.id, '00000000-0000-4000-8000-00000000dead', 'not-a-page-id']) {
    const response = await f.app().request(`/api/databases/${db.id}/rows/order`, {method: 'PUT',
      headers: {'Content-Type': 'application/json', ...token.headers}, body: JSON.stringify({orderedIds: [row.id, key]}),
    });
    refusals.push({status: response.status, body: await response.text()});
  }
  for (const refusal of refusals) expect(refusal).toEqual(refusals[0]);
  expect(refusals[0].status).toBe(403);
  expect(refusals[0].body).toContain('list rows again');
  expect((await new PageStore(f.db).listRows(db.id)).map(r => r.id)).toEqual([row.id]);
});

test('Y4 a deadlock in a page move: the token route retries or answers 409, the human route retries or answers 409', async () => {
  const {parent, s1, s2, x} = await siblings();
  type Db = import('./db').Db;
  const failing = (limit: number) => {
    const state = {failures: 0};
    const wrap = (db: Db): Db => ({
      query: async (sql, params) => {
        if (sql.startsWith('UPDATE pages SET parent_id') && state.failures < limit) {
          state.failures++; throw Object.assign(new Error('deadlock detected'), {code: '40P01'});
        }
        return db.query(sql, params);
      }, begin: (fn, options) => db.begin(tx => fn(wrap(tx)), options), close: () => db.close(),
    });
    return {state, app: createApp(new PageStore(wrap(f.db)), undefined, new PageHub(), {localOwnerSecret: 'fixture-secret'})};
  };
  const move = (app: ReturnType<typeof createApp>, headers: Record<string, string>) => app.request(`/api/pages/${x.id}/move`, {method: 'PUT',
    headers: {'Content-Type': 'application/json', ...headers}, // Every sibling gets a distinct position: on PGlite s1 and s2 can share a
    // millisecond created_at, and a position tie between them would be refused.
    body: JSON.stringify({parentId: parent.id, orderedIds: [x.id, s1.id, s2.id]}),
  });
  const once = failing(1);
  expect((await move(once.app, f.headers['write-pat'])).status).toBe(200);
  expect(once.state.failures).toBe(1);
  const always = failing(Infinity);
  const refused = await move(always.app, f.headers['write-pat']);
  expect(refused.status).toBe(409);
  expect(await refused.text()).toBe(JSON.stringify({error: 'Concurrent page changes prevented the operation; retry the request'}));
  expect(always.state.failures).toBe(8);
  const positions = () => f.db.query('SELECT id, parent_id, position FROM pages ORDER BY id');
  // Start both human runs outside the destination: success must actually move x.
  await f.store.movePage(x.id, null, []);
  const initial = await positions();
  const baseline = failing(0);
  expect((await move(baseline.app, f.headers.local)).status).toBe(200);
  const expected = await positions();
  expect(expected).not.toEqual(initial);
  await f.store.movePage(x.id, null, []);
  expect(await positions()).toEqual(initial);
  const human = failing(1);
  expect((await move(human.app, f.headers.local)).status).toBe(200);
  expect(human.state.failures).toBe(1);
  expect(await positions()).toEqual(expected);
  await f.store.movePage(x.id, null, []);
  expect(await positions()).toEqual(initial);
  const humanAlways = failing(Infinity);
  const humanRefused = await move(humanAlways.app, f.headers.local);
  expect(humanRefused.status).toBe(409);
  expect(await humanRefused.json()).toEqual({error: 'page write conflicted; retry the operation'});
  expect(humanAlways.state.failures).toBe(3);
  expect(await positions()).toEqual(initial);
});

// G1: a malformed order body must be refused before any SQL. Bound to the token
// move plan it made PGlite fail mid-transaction and wedged the only connection.
const malformedOrders: Array<[string, (id: string) => unknown, {token: number; human: number}]> = [
  ['a number', () => 5, {token: 400, human: 200}],
  ['an object', () => ({a: 1}), {token: 400, human: 200}],
  ['a string', () => 'abc', {token: 400, human: 500}],
  ['a nested array', id => [[id]], {token: 400, human: 200}],
  ['an array holding an object', id => [id, {}], {token: 400, human: 500}],
  ['true', () => true, {token: 400, human: 200}],
  ['null', () => null, {token: 200, human: 200}],
];
for (const route of ['page move', 'row order'] as const) {
  for (const [label, make, expected] of malformedOrders) {
    for (const caller of ['token', 'human'] as const) {
      test(`G1 ${route} with orderedIds ${label}: ${caller} gets ${expected[caller]} and the store stays usable`, async () => {
        const {parent, s1, x} = await siblings();
        await f.store.setPageAgentEdits(parent.id, 'direct');
        await f.store.setPageAgentEdits(s1.id, 'direct');
        const db = await f.store.createDatabase({pageId: parent.id});
        const row = await f.store.createRow(db.id, {});
        await f.store.setPageAgentEdits(row.id, 'direct');
        const app = f.app();
        const send = (headers: Record<string, string>, orderedIds: unknown) => route === 'page move'
          ? app.request(`/api/pages/${x.id}/move`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...headers},
            body: JSON.stringify({parentId: parent.id, orderedIds})})
          : app.request(`/api/databases/${db.id}/rows/order`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...headers},
            body: JSON.stringify({orderedIds})});
        const response = await send(caller === 'token' ? f.headers['write-pat'] : f.headers.local, make(route === 'page move' ? s1.id : row.id));
        // Human statuses are main's for the same body, 500s included; they are pinned, not endorsed.
        expect(response.status).toBe(expected[caller]);
        // A following valid request by another principal succeeds.
        const next = await send(caller === 'token' ? f.headers.local : f.headers['write-pat'], route === 'page move' ? [s1.id, x.id] : [row.id]);
        expect(next.status).toBe(200);
        expect((await app.request(`/api/pages/${parent.id}`, {headers: f.headers.owner})).status).toBe(200);
      });
    }
  }
}

test('G1 a token move with a parentId that is not a string or null is a 400', async () => {
  const {parent, x} = await siblings();
  const app = f.app();
  for (const parentId of [5, {a: 1}, [[parent.id]], true]) {
    const response = await app.request(`/api/pages/${x.id}/move`, {method: 'PUT',
      headers: {'Content-Type': 'application/json', ...f.headers['write-pat']}, body: JSON.stringify({parentId, orderedIds: []}),
    });
    expect(response.status, JSON.stringify(parentId)).toBe(400);
  }
  expect((await app.request(`/api/pages/${parent.id}`, {headers: f.headers.local})).status).toBe(200);
});

test('admitted position oracle: an order of readable ids is refused when one would pass a hidden sibling', async () => {
  // Recorded as A7-ORDER-ORACLE in docs/verification/README.md section 8.
  const run = async (withHidden: boolean) => {
    const parent = await f.page();
    const pages = [];
    for (let i = 0; i < 3; i++) pages.push(await f.store.upsertPage({parentId: parent.id, data: snapshot}));
    const [a, hidden, b] = pages;
    const x = await f.page();
    await f.store.movePage(x.id, parent.id, [a.id, hidden.id, b.id, x.id]);
    for (const p of [a, hidden, b, x]) await f.store.setPageAgentEdits(p.id, 'direct');
    for (const p of [a, b]) {
      await f.store.setPageVisibility(p.id, 'restricted');
      await f.store.setPageAcl(p.id, {subject: 'https://account.book.pub#writer', level: 'write'});
    }
    await f.store.setPageVisibility(hidden.id, 'restricted');
    if (!withHidden) await f.store.setPageAcl(hidden.id, {subject: 'https://account.book.pub#writer', level: 'read'});
    const token = await f.mint('write', 'writer');
    const response = await f.app().request(`/api/pages/${x.id}/move`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...token.headers},
      body: JSON.stringify({parentId: parent.id, orderedIds: [b.id, a.id, x.id]}),
    });
    return {status: response.status, body: await response.text()};
  };
  const refused = await run(true);
  expect(refused.status).toBe(403);
  expect(refused.body).toContain('Cannot reorder pages this token cannot read');
  expect((await run(false)).status).toBe(200);
});

// F1: an id that is not UUID-shaped (a NUL character included) never reaches SQL.
// A token gets the same refusal as for any id it cannot read; humans keep main's answer.
for (const route of ['page move', 'row order'] as const) {
  for (const shape of ['alone', 'after a valid id'] as const) {
    test(`F1 ${route} with a NUL-character id ${shape}: token gets the uniform 403`, async () => {
      const {parent, x} = await siblings();
      await f.store.setPageAgentEdits(parent.id, 'direct');
      const db = await f.store.createDatabase({pageId: parent.id});
      const row = await f.store.createRow(db.id, {});
      await f.store.setPageAgentEdits(row.id, 'direct');
      const foreign = await f.page();
      await f.db.query('DELETE FROM page_acl WHERE page_id = $1', [foreign.id]);
      const token = await f.mint('write', 'writer');
      const app = f.app();
      const send = async (orderedIds: string[]) => {
        const response = route === 'page move'
          ? await app.request(`/api/pages/${x.id}/move`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...token.headers},
            body: JSON.stringify({parentId: parent.id, orderedIds})})
          : await app.request(`/api/databases/${db.id}/rows/order`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...token.headers},
            body: JSON.stringify({orderedIds})});
        return {status: response.status, body: await response.text()};
      };
      const valid = route === 'page move' ? x.id : row.id;
      const refused = await send(shape === 'alone' ? ['a\u0000b'] : [valid, 'a\u0000b']);
      expect(refused.status).toBe(403);
      // Byte-identical to the refusal for a real page the token cannot read.
      expect(refused).toEqual(await send([valid, foreign.id]));
      expect((await app.request(`/api/pages/${parent.id}`, {headers: f.headers.local})).status).toBe(200);
    });
  }
}

test('F1 a self-parent move: 409 for a token with a clean order, the uniform 403 with a NUL-character id, 409 for a human either way', async () => {
  const {x} = await siblings();
  const app = f.app();
  const move = async (headers: Record<string, string>, orderedIds: string[]) => (await app.request(`/api/pages/${x.id}/move`, {method: 'PUT',
    headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify({parentId: x.id, orderedIds})})).status;
  expect(await move(f.headers['write-pat'], [])).toBe(409);
  expect(await move(f.headers['write-pat'], ['a\u0000b'])).toBe(403);
  // Human answers are main's: the cycle is refused before the order is read.
  expect(await move(f.headers.local, [])).toBe(409);
  expect(await move(f.headers.local, ['a\u0000b'])).toBe(409);
});

test('F1 a token move with a parentId that is not UUID-shaped is a 400', async () => {
  const {parent, x} = await siblings();
  const app = f.app();
  for (const parentId of ['abc', 'a\u0000b']) {
    const response = await app.request(`/api/pages/${x.id}/move`, {method: 'PUT',
      headers: {'Content-Type': 'application/json', ...f.headers['write-pat']}, body: JSON.stringify({parentId, orderedIds: []}),
    });
    expect(response.status, JSON.stringify(parentId)).toBe(400);
  }
  expect((await app.request(`/api/pages/${parent.id}`, {headers: f.headers.local})).status).toBe(200);
});
