import {readFileSync} from 'node:fs';
import {afterAll, beforeAll, expect, test} from 'vitest';
import * as Y from 'yjs';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';
let f: AccessFixture;
beforeAll(async () => {f = await accessFixture();});
afterAll(async () => {await f.close();});
const routes: Array<{method: string; path: string}> = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8'));

test('KNOWN VIOLATION A11 trashed page sub-routes remain reachable (inventory-driven)', async () => {
  const outcomes: Record<string, number> = {};
  const doc = new Y.Doc();
  const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
  doc.destroy();
  for (const route of routes.filter((r) => r.path.startsWith('/api/pages/:'))) {
    const p = await f.page();
    await f.store.upsertPage({id: p.id, name: 'changed', data: {...snapshot, editorjs: {blocks: [{type: 'paragraph', data: {text: 'prior version'}}]}}});
    const versions = await f.store.listPageVersions(p.id);
    expect(versions.length).toBeGreaterThan(0);
    await f.store.deletePage(p.id);
    const path = route.path.replace(':vid', versions[0]!.id).replace(/:[A-Za-z]+/g, p.id);
    const res = await f.app().request(path, {method: route.method, headers: {'Content-Type': 'application/json', ...f.headers.owner}, ...(route.method === 'GET' ? {} : {body: JSON.stringify({id: p.id, name: 'changed', data: snapshot, update, visibility: 'restricted', parentId: null, authorKind: 'human', authorName: 'fixture', kind: 'replace-text', target: {}, before: '', after: '', payload: {}, body: []})})});
    outcomes[`${route.method} ${route.path}`] = res.status;
    if (res.headers.get('content-type')?.includes('text/event-stream')) await res.body?.cancel();
    else await res.text();
  }
  // Ordinary main read is gone, but metadata/history remain exposed to a former reader.
  expect(outcomes['GET /api/pages/:id']).toBe(404);
  for (const path of ['versions', 'comments', 'edits', 'acl', 'visibility', 'agent-edits', 'suggestions', 'awareness']) {
    expect(outcomes[`GET /api/pages/:id/${path}`], 'A11 counterexample disappeared: update registry and promote to guard').toBe(200);
  }
  expect(outcomes['GET /api/pages/:id/versions/:vid'], 'A11 stored version is still disclosed').toBe(200);
  expect(outcomes['POST /api/pages/:id/updates'], 'A11 deleted page still accepts relay updates').toBe(204);
  // Restore is deliberately supported; do not label that operation itself a defect.
  expect(outcomes['POST /api/pages/:id/restore']).toBe(200);
  console.info('A11 complete sub-route observations', outcomes);
});

test('A12 decision: move, trash, restore and purge preserve subtree semantics across an unreadable child', async () => {
  const parent = await f.page();
  const child = await f.store.upsertPage({name: 'restricted-child', parentId: parent.id, data: snapshot});
  await f.store.setPageVisibility(child.id, 'restricted');
  const app = f.app();
  expect((await app.request(`/api/pages/${child.id}`, {headers: f.headers.writer})).status).toBe(404);
  const destination = await f.page();
  expect((await app.request(`/api/pages/${parent.id}/move`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...f.headers.writer}, body: JSON.stringify({parentId: destination.id})})).status).toBe(200);
  expect((await f.store.getPage(parent.id))?.parentId).toBe(destination.id);
  expect((await f.store.getPage(child.id))?.parentId).toBe(parent.id);
  expect((await app.request(`/api/pages/${child.id}`, {headers: f.headers.writer})).status).toBe(404);
  expect((await app.request(`/api/pages/${parent.id}`, {method: 'DELETE', headers: f.headers.writer})).status).toBe(204);
  expect((await f.store.listTrash()).some((p) => p.id === parent.id)).toBe(true);
  expect(await f.store.getPage(child.id)).toBeNull();
  expect((await app.request(`/api/pages/${parent.id}/restore`, {method: 'POST', headers: f.headers.writer})).status).toBe(200);
  expect(await f.store.getPage(child.id)).not.toBeNull();
  expect((await app.request(`/api/pages/${parent.id}`, {method: 'DELETE', headers: f.headers.writer})).status).toBe(204);
  expect((await app.request(`/api/trash/${parent.id}`, {method: 'DELETE', headers: f.headers.writer})).status).toBe(204);
  expect((await f.store.decidePageAccess({kind: 'user', verifiedVia: 'local', subject: 'local', issuer: '', name: 'local'}, child.id)).exists).toBe(false);
});

test('KNOWN VIOLATION A7-DIRECT suggest-mode PAT can delete and restore a page', async () => {
  const p = await f.page();
  await f.store.setPageAgentEdits(p.id, 'suggest');
  const headers = {'Content-Type': 'application/json', ...f.headers['write-pat']};
  const app = f.app();
  const denied = await app.request(`/api/pages/${p.id}`, {method: 'PUT', headers, body: JSON.stringify({id: p.id, data: snapshot})});
  expect(denied.status).toBe(403);
  const deleted = await app.request(`/api/pages/${p.id}`, {method: 'DELETE', headers});
  expect(deleted.status, 'A7-DIRECT counterexample disappeared: remove registry row and assert denial').toBe(204);
  expect(await f.store.getPage(p.id)).toBeNull();
  const restored = await app.request(`/api/pages/${p.id}/restore`, {method: 'POST', headers});
  expect(restored.status, 'A7-DIRECT restore bypass disappeared: update registry').toBe(200);
  expect(await f.store.getPage(p.id)).not.toBeNull();
});

test('KNOWN VIOLATION A7-MANAGED managed-page relay omits the snapshot write guard', async () => {
  const p = await f.page();
  const aiUsage = {isManagedPage: async (id: string) => id === p.id} as unknown as import('./ai/usage').AiUsageLog;
  const app = f.app({aiUsage});
  const headers = {'Content-Type': 'application/json', ...f.headers.owner};
  expect((await app.request(`/api/pages/${p.id}`, {method: 'PUT', headers, body: JSON.stringify({id: p.id, data: snapshot})})).status).toBe(403);
  const doc = new Y.Doc();
  const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
  doc.destroy();
  const response = await app.request(`/api/pages/${p.id}/updates`, {method: 'POST', headers, body: JSON.stringify({update})});
  expect(response.status, 'A7-MANAGED counterexample disappeared: remove registry row and assert denial').toBe(204);
});

test('unclaimed PAT admin fallback is reachable only without the HTTP scope gate', async () => {
  const {Hono} = await import('hono');
  const {PgliteDb} = await import('./db');
  const {PageStore} = await import('./store');
  const {requireInstanceAdmin} = await import('./access');
  const {createApp} = await import('./app');
  const {PageHub} = await import('./hub');
  const {generateAgentToken, agentPrincipal} = await import('./agentTokens');
  const store = new PageStore(await PgliteDb.create('memory://'));
  await store.migrate();
  try {
    await store.setSetting('agentApi', {enabled: true});
    const generated = generateAgentToken();
    const token = await store.createAgentToken({name: 'unclaimed', tokenHash: generated.hash, preview: generated.preview, scope: 'write', subject: 'local:owner', issuer: 'local', createdBy: 'test', expiresAt: null});
    const principal = agentPrincipal({id: token.id, name: token.name, subject: token.subject, issuer: token.issuer, scope: token.scope, remoteOk: false});
    const direct = new Hono<import('./appEnv').AppEnv>();
    direct.get('/', async (c) => {
      c.set('principal', principal);
      await requireInstanceAdmin(c, store);
      return c.body(null, 204);
    });
    expect((await direct.request('/')).status).toBe(204);
    const app = createApp(store, undefined, new PageHub());
    const response = await app.request('/api/export', {headers: {Authorization: `Bearer ${generated.token}`}});
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('agent token is not permitted');
  } finally {await store.close();}
});
