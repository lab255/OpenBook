import {readFileSync} from 'node:fs';
import {expect, test} from 'vitest';
import {agentScopeAllows} from './agentTokens';
import {createApp} from './app';
import type {PageStore} from './store';
import type {AiService} from './ai/service';
import {PageHub} from './hub';

type Case = {decision: 'gated' | 'exempt'; reason: string; fixture: string};
type Route = {method: string; path: string; agentEditCases?: Case[]};
const inventory: Route[] = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8'));
const admittedMutation = (r: Route) => !['GET', 'HEAD', 'OPTIONS'].includes(r.method)
  && agentScopeAllows('write', r.method === 'ALL' ? 'POST' : r.method, r.path);
const registered = () => {
  const app = createApp({} as PageStore, {} as AiService, new PageHub(), {
    ableOidc: {clientId: 'fixture', clientSecret: 'fixture'}, uiDir: '/nonexistent-verification-ui',
  });
  return [...new Map(app.routes.filter((r) => r.method !== 'ALL' || !['*', '/*', '/api/*'].includes(r.path))
    .map((r) => [`${r.method} ${r.path}`, r])).values()];
};
function assertDecisions(routes: Route[], declarations = inventory) {
  for (const route of routes.filter(admittedMutation)) {
    const declaration = declarations.find((r) => r.method === route.method && r.path === route.path);
    expect(declaration?.agentEditCases?.length, `${route.method} ${route.path}: explicit decision required`).toBeGreaterThan(0);
    for (const decision of declaration!.agentEditCases!) {
      expect(['gated', 'exempt']).toContain(decision.decision);
      expect(decision.reason.length).toBeGreaterThan(15);
    }
  }
}
test('R2 every write-PAT-admitted unsafe route has an explicit decision', () => {
  assertDecisions(registered());
});

import * as Y from 'yjs';
import {Awareness, encodeAwarenessUpdate} from 'y-protocols/awareness';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';

// Every case gets real resources and a valid payload. Refusal must be the policy
// error itself, not validation, missing-resource, or another authorization error.
async function exercise(f: AccessFixture, route: Route, decision: Case, app = f.app({uiDir: undefined})) {
  const page = await f.page();
  await f.store.setPageAgentEdits(page.id, 'suggest');
  const db = await f.store.createDatabase({pageId: page.id});
  const a = await f.store.createRow(db.id, {});
  const b = await f.store.createRow(db.id, {});
  const comment = await f.store.createComment({pageId: page.id, authorName: 'human', body: []});
  const suggestion = await f.store.createSuggestion({pageId: page.id, authorKind: 'human', authorName: 'human', kind: 'replace-text', target: {}, before: '', after: '', payload: {}});
  await f.store.upsertPage({id: page.id, data: {...snapshot, editorjs: {blocks: [{type: 'paragraph', data: {text: 'version'}}]}}});
  const version = (await f.store.listPageVersions(page.id))[0]!;
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.setLocalState({user: {name: 'agent'}});
  const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
  const presence = Buffer.from(encodeAwarenessUpdate(awareness, [doc.clientID])).toString('base64');
  const clientId = doc.clientID;
  awareness.destroy();
  doc.destroy();
  const id = route.path.startsWith('/api/databases') ? db.id : route.path.startsWith('/api/comments') ? comment.id
    : route.path.startsWith('/api/suggestions') ? suggestion.id : page.id;
  const ids: Record<string, string> = {id, pageId: page.id, rowId: a.id, vid: version.id, formId: 'contact'};
  let path = route.path.replace(/:([A-Za-z]+)/g, (_, name: string) => ids[name]!);
  let body: Record<string, unknown> = {
    id: page.id, name: 'edited', data: snapshot, properties: {probe: 'new'},
    status: 'accepted', authorName: 'agent', authorKind: 'agent', kind: 'replace-text', target: {}, before: '', after: '', payload: {}, body: [],
    update, clientId, parentId: null, orderedIds: [b.id, a.id], query: '', sv: 'AA==',
  };
  if (route.path.endsWith('/awareness')) body.update = presence;
  let priorTrashStamp: string | undefined;
  let descendant: Awaited<ReturnType<typeof f.page>> | undefined;
  if (['move-suggest-descendants', 'previously-trashed-child', 'non-direct-descendant'].includes(decision.fixture)) {
    await f.store.setPageAgentEdits(page.id, 'direct');
    await f.store.setPageAgentEdits(a.id, 'direct');
    await f.store.setPageAgentEdits(b.id, 'direct');
    descendant = await f.store.upsertPage({parentId: page.id, data: snapshot});
    await f.store.setPageAgentEdits(descendant.id, 'suggest');
    if (decision.fixture === 'previously-trashed-child') {
      await f.store.deletePage(descendant.id);
      // Make the earlier batch unambiguous even on millisecond-clock PGlite.
      await f.db.query('UPDATE pages SET deleted_at = deleted_at - interval \'1 second\' WHERE id = $1', [descendant.id]);
      priorTrashStamp = (await f.db.query<{stamp: string}>('SELECT deleted_at::text AS stamp FROM pages WHERE id = $1', [descendant.id]))[0].stamp;
    }
    if (decision.fixture === 'move-suggest-descendants') {
      const parent = await f.page();
      body = {parentId: parent.id, orderedIds: [page.id]};
    }
  }
  if (route.path.endsWith('/:id/restore')) await f.store.deletePage(page.id);
  if (decision.fixture === 'new-under-suggest') body = {name: 'child', parentId: page.id, data: snapshot};
  if (decision.fixture === 'direct-under-suggest') {
    const parent = await f.page();
    await f.store.setPageAgentEdits(parent.id, 'suggest');
    await f.store.setPageAgentEdits(page.id, 'direct');
    body = {parentId: parent.id, orderedIds: [page.id]};
  }
  if (route.path.endsWith('/proposals')) body = {kind: 'page', name: 'proposed'};
  if (route.path === '/api/assets') {
    path += `?pageId=${page.id}`;
    body = {data: 'AQID', mime: 'image/png'};
  }
  if (route.path.includes('/forms/')) {
    const props = {formId: 'contact', submissionKey: 'inventory-capability', enabled: true, databaseId: db.id,
      schema: {fields: [{id: 'files', kind: 'files', label: 'Files'}], confirmation: {message: 'Received'}}};
    await f.store.upsertPage({id: page.id, data: {...snapshot, editor: 'blocks', blockdoc: {v: 1, update: '', blocks: [{id: 'form', type: 'form', props}]}}});
    await f.store.setPageVisibility(page.id, 'public');
    body = route.path.endsWith('/uploads')
      ? {key: props.submissionKey, fieldId: 'files', name: 'file.png', mime: 'image/png', data: 'AQID'}
      : {key: props.submissionKey, idempotencyKey: `inventory-${page.id}`, values: {}};
  }
  if (decision.fixture === 'mcp-initialize') body = {
    jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'inventory', version: '1'}},
  };
  const response = await app.request(path, {
    method: route.method === 'ALL' ? 'POST' : route.method,
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...f.headers['write-pat']},
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const label = `${route.method} ${route.path}: ${decision.fixture}: ${text}`;
  if (descendant) {
    if (decision.fixture === 'non-direct-descendant') expect(text).not.toContain(descendant.id);
    if (decision.fixture === 'previously-trashed-child') {
      expect(await f.store.getPage(descendant.id)).toBeNull();
      const [row] = await f.db.query<{stamp: string}>('SELECT deleted_at::text AS stamp FROM pages WHERE id = $1', [descendant.id]);
      expect(priorTrashStamp).toBeDefined();
      expect(row.stamp).toBe(priorTrashStamp);
    }
    if (decision.fixture === 'move-suggest-descendants') {
      const reloaded = await f.store.getPage(descendant.id);
      expect(reloaded?.parentId).toBe(page.id);
      expect(reloaded?.data).toEqual(descendant.data);
      const [row] = await f.db.query<{position: number}>('SELECT position FROM pages WHERE id = $1', [descendant.id]);
      expect(row.position).toBe(0);
    }
  }

  if (decision.decision === 'gated') {
    expect(response.status, label).toBe(403);
    expect(text, label).toContain('Direct edits are disabled');
  } else {
    expect(response.status, label).toBeGreaterThanOrEqual(200);
    expect(response.status, label).toBeLessThan(300);
  }
}

for (const route of inventory.filter(admittedMutation)) {
  for (const decision of route.agentEditCases ?? []) {
    test(`R2/R4 ${route.method} ${route.path} ${decision.fixture}: ${decision.decision}`, async () => {
      const f = await accessFixture();
      try { await exercise(f, route, decision); } finally { await f.close(); }
    });
  }
}

test('R2 a label cannot hide an unguarded handler, and a refused exemption fails too', async () => {
  const f = await accessFixture();
  try {
    const app = f.app({uiDir: undefined});
    app.post('/api/assets/:id/unguarded', (c) => c.body(null, 204));
    app.post('/api/assets/:id/refused-exemption', (c) => c.json({error: 'Direct edits are disabled'}, 403));
    const route = {method: 'POST', path: '/api/assets/:id/unguarded'};
    const guarded: Case = {decision: 'gated', reason: 'Seeded direct-write declaration without an actual guard.', fixture: 'default'};
    assertDecisions([route], [{...route, agentEditCases: [guarded]}]);
    await expect(exercise(f, route, guarded, app)).rejects.toThrow('expected 204 to be 403');
    await expect(exercise(f, {...route, path: '/api/assets/:id/refused-exemption'}, {...guarded, decision: 'exempt'}, app)).rejects.toThrow();
    expect(() => assertDecisions([route])).toThrow();
  } finally { await f.close(); }
});
