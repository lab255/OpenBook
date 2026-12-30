import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { accessFixture, snapshot, type AccessFixture } from './testUtils/accessFixture';
let f: AccessFixture;
beforeAll(async () => { f = await accessFixture(); });
afterAll(async () => { await f.close(); });
const routes: Array<{
  method: string;
  path: string;
}> = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8'));
test('A11 characterisation: trash grants nothing beyond the page own read/write decision', async () => {
  for (const route of routes.filter((r) => r.path.startsWith('/api/pages/:') && r.method === 'GET')) {
    const p = await f.page();
    await f.store.upsertPage({
      id: p.id, name: 'changed', data: { ...snapshot, editorjs: { blocks: [{ type: 'paragraph', data: { text: 'version' } }] } }
    });
    const versions = await f.store.listPageVersions(p.id);
    expect(versions.length).toBeGreaterThan(0);
    await f.store.deletePage(p.id);
    const path = route.path.replace(':vid', versions[0]!.id).replace(/:[A-Za-z]+/g, p.id);
    const app = f.app();
    for (const who of ['stranger', 'reader', 'writer']) {
      const abort = new AbortController();
      const response = await app.request(path, { headers: f.headers[who], signal: abort.signal });
      const expected = who === 'stranger' || route.path === '/api/pages/:id'
        ? 404
        : /\/(acl|sharing|move-access)$/.test(route.path) && who === 'reader' ? 403
          : route.path.endsWith('/database') ? 404 : 200;
      if (route.path.endsWith('/stream') && response.status === 200) {
        abort.abort();
        await response.body?.cancel();
      }
      else
        await response.text();
      expect(response.status, `${who} ${route.path}`).toBe(expected);
    }
  }
});
test('A11 trashed pages refuse writer mutations; relay is non-durable', async () => {
  const app = f.app({ serverPersist: true }) as import('./app').AppWithCollab;
  const headers = { 'Content-Type': 'application/json', ...f.headers.writer };
  const cases = [
    { method: 'PUT', suffix: '', body: { data: snapshot }, status: 409 },
    { method: 'PATCH', suffix: '', body: { name: 'renamed-trash' }, status: 409 },
    { method: 'PUT', suffix: '/visibility', body: { visibility: 'public' }, status: 409 },
    { method: 'POST', suffix: '/comments', body: { authorName: 'writer', body: [] }, status: 409 },
    {
      method: 'POST', suffix: '/suggestions', body: {
        authorKind: 'human', authorName: 'writer',
        kind: 'replace-text', target: {}, before: '', after: '', payload: {}
      }, status: 409
    },
  ];
  for (const c of cases) {
    const page = await f.page();
    await f.store.deletePage(page.id);
    const response = await app.request(`/api/pages/${page.id}${c.suffix}`, {
      method: c.method, headers, body: JSON.stringify({ ...c.body, id: page.id }),
    });
    expect(response.status, `${c.method} ${c.suffix}`).toBe(c.status);
    await response.text();
  }
  const page = await f.page();
  await f.store.deletePage(page.id);
  const before = await f.db.query('SELECT data FROM pages WHERE id = $1', [page.id]);
  const doc = new Y.Doc();
  doc.getMap('probe').set('value', 'must-not-persist');
  const update = Y.encodeStateAsUpdate(doc);
  const response = await app.request(`/api/pages/${page.id}/updates`, {
    method: 'POST', headers, body: JSON.stringify({ update: Buffer.from(update).toString('base64') }),
  });
  expect(response.status).toBe(409);
  // Await the same persister ingest path and flush, including its deleted-page guard.
  await app.collabPersist!.ingest(page.id, update, 'writer');
  await app.collabPersist!.flushAll();
  expect(await f.db.query('SELECT data FROM pages WHERE id = $1', [page.id])).toEqual(before);
  const { PageStore } = await import('./store');
  expect(await new PageStore(f.db).getPage(page.id)).toBeNull();
  await app.collabPersist!.close();
  doc.destroy();
});
test('A12 decision: move, trash, restore and purge preserve subtree semantics across an unreadable child', async () => {
  const parent = await f.page();
  const child = await f.store.upsertPage({ name: 'restricted-child', parentId: parent.id, data: snapshot });
  await f.store.setPageVisibility(child.id, 'restricted');
  const app = f.app();
  expect((await app.request(`/api/pages/${child.id}`, { headers: f.headers.writer })).status).toBe(404);
  const destination = await f.page();
  expect((await app.request(`/api/pages/${parent.id}/move`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...f.headers.writer }, body: JSON.stringify({ parentId: destination.id })
  })).status).toBe(200);
  expect((await f.store.getPage(parent.id))?.parentId).toBe(destination.id);
  expect((await f.store.getPage(child.id))?.parentId).toBe(parent.id);
  expect((await app.request(`/api/pages/${child.id}`, { headers: f.headers.writer })).status).toBe(404);
  expect((await app.request(`/api/pages/${parent.id}`, { method: 'DELETE', headers: f.headers.writer })).status).toBe(204);
  expect((await f.store.listTrash()).some((p) => p.id === parent.id)).toBe(true);
  expect(await f.store.getPage(child.id)).toBeNull();
  expect((await app.request(`/api/pages/${parent.id}/restore`, { method: 'POST', headers: f.headers.writer })).status).toBe(200);
  expect(await f.store.getPage(child.id)).not.toBeNull();
  expect((await app.request(`/api/pages/${parent.id}`, { method: 'DELETE', headers: f.headers.writer })).status).toBe(204);
  expect((await app.request(`/api/trash/${parent.id}`, { method: 'DELETE', headers: f.headers.writer })).status).toBe(204);
  expect((await f.store.decidePageAccess({ kind: 'user', verifiedVia: 'local', subject: 'local', issuer: '', name: 'local' }, child.id)).exists).toBe(false);
});
test('A7-DIRECT suggest-mode PAT cannot remove pages or resolve/remove review items', async () => {
  const p = await f.page();
  await f.store.setPageAgentEdits(p.id, 'suggest');
  const headers = { 'Content-Type': 'application/json', ...f.headers['write-pat'] };
  const app = f.app();
  const denied = await app.request(`/api/pages/${p.id}`, { method: 'PUT', headers, body: JSON.stringify({ id: p.id, data: snapshot }) });
  expect(denied.status).toBe(403);
  const deleted = await app.request(`/api/pages/${p.id}`, { method: 'DELETE', headers });
  expect(deleted.status).toBe(403);
  expect(await f.store.getPage(p.id)).not.toBeNull();
  await f.store.deletePage(p.id);
  const restored = await app.request(`/api/pages/${p.id}/restore`, { method: 'POST', headers });
  expect(restored.status).toBe(403);
  expect(await f.store.getPage(p.id)).toBeNull();
  await f.store.restorePage(p.id);
  for (const authorKind of ['human', 'agent'] as const) {
    const commentResponse = await app.request(`/api/pages/${p.id}/comments`, {
      method: 'POST', headers, body: JSON.stringify({authorName: authorKind, body: []}),
    });
    expect(commentResponse.status).toBe(201);
    const comment = await commentResponse.json() as {id: string};
    expect((await app.request(`/api/comments/${comment.id}`, { method: 'DELETE', headers })).status).toBe(403);
    const created = await app.request(`/api/pages/${p.id}/suggestions`, {
      method: 'POST', headers, body: JSON.stringify({
        authorKind, authorName: authorKind,
        kind: 'replace-text', target: {}, before: '', after: '', payload: {}
      }),
    });
    expect(created.status).toBe(201);
    const suggestion = await created.json() as {
      id: string;
    };
    expect((await app.request(`/api/suggestions/${suggestion.id}`, {
      method: 'PATCH', headers, body: JSON.stringify({ status: 'accepted' }),
    })).status).toBe(403);
    expect((await app.request(`/api/suggestions/${suggestion.id}`, { method: 'DELETE', headers })).status).toBe(403);
  }
});
test('KNOWN VIOLATION A7-MANAGED admission only: relay omits the snapshot write guard', async () => {
  const p = await f.page();
  const aiUsage = { isManagedPage: async (id: string) => id === p.id } as unknown as import('./ai/usage').AiUsageLog;
  const app = f.app({ aiUsage });
  const headers = { 'Content-Type': 'application/json', ...f.headers.owner };
  expect((await app.request(`/api/pages/${p.id}`, { method: 'PUT', headers, body: JSON.stringify({ id: p.id, data: snapshot }) })).status).toBe(403);
  const doc = new Y.Doc();
  const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
  doc.destroy();
  const response = await app.request(`/api/pages/${p.id}/updates`, { method: 'POST', headers, body: JSON.stringify({ update }) });
  expect(response.status, 'A7-MANAGED counterexample disappeared: remove registry row and assert denial').toBe(204);
});
test('unclaimed PAT admin fallback is reachable only without the HTTP scope gate', async () => {
  const { Hono } = await import('hono');
  const { PgliteDb } = await import('./db');
  const { PageStore } = await import('./store');
  const { requireInstanceAdmin } = await import('./access');
  const { createApp } = await import('./app');
  const { PageHub } = await import('./hub');
  const { generateAgentToken, agentPrincipal } = await import('./agentTokens');
  const store = new PageStore(await PgliteDb.create('memory://'));
  await store.migrate();
  try {
    await store.setSetting('agentApi', { enabled: true });
    const generated = generateAgentToken();
    const token = await store.createAgentToken({
      name: 'unclaimed', tokenHash: generated.hash, preview: generated.preview, scope: 'write', subject: 'local:owner', issuer: 'local', createdBy: 'test', expiresAt: null
    });
    const principal = agentPrincipal({
      id: token.id, name: token.name, subject: token.subject, issuer: token.issuer, scope: token.scope, remoteOk: false
    });
    const direct = new Hono<import('./appEnv').AppEnv>();
    direct.get('/', async (c) => {
      c.set('principal', principal);
      await requireInstanceAdmin(c, store);
      return c.body(null, 204);
    });
    expect((await direct.request('/')).status).toBe(204);
    const app = createApp(store, undefined, new PageHub());
    const response = await app.request('/api/export', { headers: { Authorization: `Bearer ${generated.token}` } });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('agent token is not permitted');
  }
  finally {
    await store.close();
  }
});

// Token IDs are not persisted on review items: subject/issuer alone cannot prove
// which of several tokens created an item. Withdrawal is therefore gated too.
for (const actor of ['suggest-pat', 'direct-pat', 'human'] as const) {
  test(`A7-DIRECT ${actor}: concurrent review mutations, trash/restore and durable reload`, async () => {
    const page = await f.page();
    await f.store.setPageAgentEdits(page.id, actor === 'direct-pat' ? 'direct' : 'suggest');
    const headers = {'Content-Type': 'application/json', ...f.headers[actor === 'human' ? 'owner' : 'write-pat']};
    const app = f.app();
    const commentResponse = await app.request(`/api/pages/${page.id}/comments`, {
      method: 'POST', headers, body: JSON.stringify({authorName: 'author', body: []}),
    });
    const comment = await commentResponse.json() as {id: string};
    const suggestionResponse = await app.request(`/api/pages/${page.id}/suggestions`, {
      method: 'POST', headers, body: JSON.stringify({authorName: 'author', authorKind: 'agent', kind: 'replace-text', target: {}, payload: {}}),
    });
    const suggestion = await suggestionResponse.json() as {id: string};
    expect(commentResponse.status).toBe(201);
    expect(suggestionResponse.status).toBe(201);
    // Force overlap: both handlers load the same existing suggestion before either
    // can resolve or delete it. These are real concurrent HTTP handler invocations.
    const getSuggestion = f.store.getSuggestion.bind(f.store);
    let arrivals = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((r) => { release = r; });
    const spy = vi.spyOn(f.store, 'getSuggestion').mockImplementation(async (id) => {
      const result = await getSuggestion(id);
      if (id === suggestion.id) {
        if (++arrivals === 2) release();
        await bothRead;
      }
      return result;
    });
    let patch: Response, deletion: Response;
    try {
      [patch, deletion] = await Promise.all([
        app.request(`/api/suggestions/${suggestion.id}`, {method: 'PATCH', headers, body: JSON.stringify({status: 'rejected'})}),
        app.request(`/api/suggestions/${suggestion.id}`, {method: 'DELETE', headers}),
      ]);
    } finally { spy.mockRestore(); }
    const denied = actor === 'suggest-pat';
    expect(deletion.status).toBe(denied ? 403 : 204);
    // An admitted PATCH may race behind the delete and see no item remaining.
    expect(denied ? [403] : [200, 404]).toContain(patch.status);
    expect((await app.request(`/api/comments/${comment.id}`, {method: 'DELETE', headers})).status).toBe(denied ? 403 : 204);
    expect((await app.request(`/api/pages/${page.id}`, {method: 'DELETE', headers})).status).toBe(denied ? 403 : 204);
    const {PageStore} = await import('./store');
    let reload = new PageStore(f.db);
    expect(Boolean(await reload.getPage(page.id))).toBe(denied);
    expect(Boolean(await reload.getComment(comment.id))).toBe(denied);
    expect((await reload.getSuggestion(suggestion.id))?.status ?? null).toBe(denied ? 'open' : null);
    if (denied) await f.store.deletePage(page.id);
    expect((await app.request(`/api/pages/${page.id}/restore`, {method: 'POST', headers})).status).toBe(denied ? 403 : 200);
    reload = new PageStore(f.db);
    expect(Boolean(await reload.getPage(page.id))).toBe(!denied);
  });
}
