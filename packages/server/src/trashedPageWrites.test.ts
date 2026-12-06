import {afterAll, beforeAll, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {accessFixture, ISS, snapshot, type AccessFixture} from './testUtils/accessFixture';
import {PageStore} from './store';

let f: AccessFixture;
beforeAll(async () => { f = await accessFixture(); });
afterAll(async () => { await f.close(); });
// Every non-GET page/review route needs an explicit trash-state decision.
const decisions: Record<string, number | string> = {
  'POST /api/pages': 409,
  'POST /api/databases': 409,
  'PUT /api/pages/:id': 409,
  'PATCH /api/pages/:id': 409,
  'PATCH /api/pages/:id/properties': 409,
  'POST /api/pages/:id/updates': 409,
  'POST /api/pages/:id/updates/apply': 404,
  'POST /api/pages/:id/versions/:vid/restore': 404,
  'PUT /api/pages/:id/move': 404,
  'DELETE /api/pages/:id': 404,
  'POST /api/pages/:id/acl': 409,
  'DELETE /api/pages/:id/acl': 409,
  'PUT /api/pages/:id/visibility': 409,
  'PUT /api/pages/:id/agent-edits': 409,
  'POST /api/pages/:id/suggestions': 409,
  'PATCH /api/suggestions/:id': 409,
  'DELETE /api/suggestions/:id': 409,
  'POST /api/pages/:id/comments': 409,
  'DELETE /api/comments/:id': 409,
  'POST /api/pages/:id/restore': 'exempt: intentional trash restore (accessTrash A12)',
  'POST /api/pages/:id/sync': 'exempt: read-only synchronization handshake',
  'POST /api/pages/:id/awareness': 'exempt: ephemeral reader presence, no page mutation',
  'POST /api/pages/:pageId/forms/:formId/submissions': 'refused: existing form gate; databaseFormSubmissions.test.ts',
  'POST /api/pages/:pageId/forms/:formId/uploads': 'refused: same form gate; databaseFormUploads.test.ts',
};
test('A11 route inventory requires a trash-state decision for every page/review mutation', () => {
  const routes: Array<{method: string; path: string}> = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8'));
  expect(routes.filter(r => r.method !== 'GET' && (/^\/api\/(pages|comments|suggestions)(\/|$)/.test(r.path) || r.method === 'POST' && r.path === '/api/databases'))
    .map(r => `${r.method} ${r.path}`).sort()).toEqual(Object.keys(decisions).sort());
});
for (const who of ['owner', 'writer', 'write-pat', 'stranger']) {
  test(`A11 mutation sweep: ${who}, persistent reload and hidden existence`, async () => {
    const app = f.app();
    for (const [route, expected] of Object.entries(decisions)) {
      if (typeof expected !== 'number') continue;
      const [method, template] = route.split(' ');
      const page = await f.page();
      await f.store.setPageAgentEdits(page.id, 'direct');
      const comment = await f.store.createComment({pageId: page.id, authorName: 'seed', body: []});
      const suggestion = await f.store.createSuggestion({pageId: page.id, authorName: 'seed', authorKind: 'human', kind: 'replace-text', target: {}, before: '', after: '', payload: {}});
      await f.store.upsertPage({id: page.id, name: 'version', data: snapshot});
      // Force a content version (name-only saves intentionally do not capture).
      await f.store.upsertPage({id: page.id, data: {...snapshot, editorjs: {blocks: [{type: 'paragraph', data: {text: 'changed'}}]}}});
      const version = (await f.store.listPageVersions(page.id))[0]!;
      await f.store.deletePage(page.id);
      const before = await f.db.query('SELECT * FROM pages WHERE id = $1', [page.id]);
      const versions = await f.store.listPageVersions(page.id);
      const id = template!.startsWith('/api/comments') ? comment.id : template!.startsWith('/api/suggestions') ? suggestion.id : page.id;
      const path = template!.replace(':vid', version.id).replace(':id', id) + (method === 'DELETE' && template!.endsWith('/acl') ? `?subject=${encodeURIComponent(`${ISS}#reader`)}` : '');
      const body = {id: page.id, pageId: page.id, data: snapshot, name: 'must-not-land', properties: {x: 1}, visibility: 'public', agentEdits: 'direct', subject: `${ISS}#reader`, invitee: `${ISS}#reader`, level: 'write', authorName: 'writer', authorKind: 'human', kind: 'replace-text', body: [], status: 'accepted', parentId: null, orderedIds: [page.id], update: 'AAA='};
      const request = {method, headers: {'Content-Type': 'application/json', ...f.headers[who]}, body: JSON.stringify(body)};
      const response = await app.request(path, request);
      const policyPat = who === 'write-pat' && (/\/(acl|visibility|agent-edits)$/.test(template!) || template === '/api/databases');
      if (who === 'stranger') {
        const missing = await app.request(path.replace(id, randomUUID()), {...request, body: JSON.stringify({...body, id: randomUUID(), pageId: randomUUID()})});
        if (/^\/api\/(comments|suggestions)/.test(template!)) {
          // Pre-existing A7-DB-ORACLE review-item envelopes are a separate fix card.
          expect(response.status, route).toBe(missing.status);
          expect(await response.json()).toEqual({error: 'page not found'});
        } else {
          expect([response.status, await response.text()], route).toEqual([missing.status, await missing.text()]);
        }
      } else {
        expect(response.status, `${who} ${route}: ${await response.text()}`).toBe(policyPat ? 403 : expected);
      }
      const fresh = new PageStore(f.db);
      expect(await fresh.getDatabaseByPage(page.id)).toBeNull();
      expect(await fresh.getPage(page.id)).toBeNull();
      expect(await f.db.query('SELECT * FROM pages WHERE id = $1', [page.id])).toEqual(before);
      expect(await fresh.listPageVersions(page.id)).toEqual(versions);
      expect(await fresh.listComments(page.id)).toEqual([comment]);
      expect(await fresh.listSuggestions(page.id)).toEqual([suggestion]);
    }
  }, 30000);
}

test('A11 local client refuses saves, while explicit backup restore and trash restore remain allowed', async () => {
  const {LocalDataClient} = await import('./localClient');
  const local = new LocalDataClient(f.store);
  const page = await f.page();
  await f.store.deletePage(page.id);
  await expect(local.savePage({id: page.id, name: 'late', data: snapshot})).rejects.toThrow('page is in trash');
  await expect(local.createDatabase({pageId: page.id})).rejects.toThrow('page is in trash');
  await expect(local.renamePage(page.id, 'late')).rejects.toThrow('page is in trash');
  await expect(local.putAsset(new Uint8Array([8, 9]), 'image/png', page.id)).rejects.toThrow('page is in trash');
  expect(await f.db.query('SELECT asset_id FROM asset_refs WHERE page_id = $1', [page.id])).toEqual([]);
  await expect(local.createComment({pageId: page.id, authorName: 'late', body: []})).rejects.toThrow('page is in trash');
  const fresh = new PageStore(f.db);
  expect(await fresh.getPage(page.id)).toBeNull();
  await fresh.importBundle({mode: 'overwrite', pages: [page], databases: []});
  expect((await new PageStore(f.db).getPage(page.id))?.data).toEqual(page.data);
  await fresh.deletePage(page.id);
  expect(await fresh.restorePage(page.id)).not.toBeNull();
});
