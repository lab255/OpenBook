import {trashEffects} from './testUtils/trashEffects';
import {readFileSync} from 'node:fs';
import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {generateSubmissionKey, localPrincipal, type StoredPage} from '@book.dev/sdk';
import {Awareness, encodeAwarenessUpdate} from 'y-protocols/awareness';
import {accessFixture, snapshot, ISS} from './testUtils/accessFixture';
import type {Route} from './testUtils/accessExpectations';
const inventory: Route[] = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8'));
const decisions: Record<string, {decision: 'refused' | 'exempt' | 'not-behaviourally-exercised'; reason: string; status: Record<'owner' | 'writer', number>}> = JSON.parse(readFileSync(new URL('./access-trash-decisions.json', import.meta.url), 'utf8'));
test('R5 every mutating route has a checked trash-state decision', () => {
  expect(Object.keys(decisions).sort()).toEqual(inventory.filter(r => r.method !== 'GET').map(r => `${r.method} ${r.path}`).sort());
  expect(Object.values(decisions).every(d => d.reason.length > 20)).toBe(true);
});
for (const who of ['owner', 'writer'] as const) {
  test(`R5 every mutating route: ${who}, isolated seeded fixture`, async () => {
    const f = await accessFixture();
    try {
      const app = f.app();
      const awarenessDoc = new Y.Doc();
      const awareness = new Awareness(awarenessDoc);
      awareness.setLocalState({user: {name: 'owner'}});
      const awarenessUpdate = Buffer.from(encodeAwarenessUpdate(awareness, [awarenessDoc.clientID])).toString('base64');
      const ledger = await f.store.ledger.ensureSetup();
      const ledgerIds = await f.store.ledgerIds();
      for (const id of new Set([ledger.hostPageId!, ...Object.values(ledgerIds!.hostPages)])) {
        await f.store.setPageAcl(id, { subject: `${ISS}#reader`, level: 'read' });
        await f.store.setPageAcl(id, { subject: `${ISS}#writer`, level: 'write' });
      }
      const account = await f.store.ledger.createAccount({ name: 'Assets:Fixture', type: 'asset' });
      const doc = new Y.Doc();
      const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
      doc.destroy();

      // All resource families exist before the first request, including denied classes.
      const seed = async (page: StoredPage) => {
        await f.store.setPageAgentEdits(page.id, 'direct');
        const database = await f.store.createDatabase({
          pageId: page.id, schema: {
            properties: [{id: 'files', name: 'Files', type: 'files'}], views: [
              {
                id: 'form', name: 'Fixture', type: 'form', filters: [], sorts: [], visiblePropertyIds: [],
                formConfig: { acceptingResponses: true },
              }
            ]
          }
        });
        const row = await f.store.createRow(database.id, { name: 'fixture-row' });
        await f.store.setPageAgentEdits(row.id, 'direct');
        await f.store.setPageAcl(row.id, {subject: `${ISS}#reader`, level: 'read'});
        await f.store.setPageAcl(row.id, {subject: `${ISS}#writer`, level: 'write'});
        const subpage = await f.store.upsertPage({parentId: row.id, data: snapshot});
        const asset = await f.store.putAssetAndRef(new Uint8Array([1, 2, 3]), 'audio/wav', page.id);
        await f.store.upsertPage({
          id: page.id, name: 'versioned', data: { ...snapshot, editorjs: { blocks: [{ type: 'paragraph', data: { text: 'version' } }] } }
        });
        const key = generateSubmissionKey();
        const props = {formId: 'form', submissionKey: key, enabled: true, databaseId: database.id,
          schema: {formId: 'form', submissionKey: key, enabled: true, databaseId: database.id,
            fields: [{id: 'files', kind: 'files', label: 'Files', required: false, columnId: 'files'}], confirmation: {message: 'Received'}}};
        await f.store.upsertPage({id: page.id, data: {...snapshot, blockdoc: {v: 1, update: '', blocks: [{id: 'form-block', type: 'form', props}]}}});
        const published = await app.request(`/api/databases/${database.id}/views/form/capability`, {
          method: 'POST', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...f.headers.owner}, body: '{}',
        });
        expect(published.status).toBe(201);
        const {url} = await published.json() as {url: string};
        const capability = new URLSearchParams(new URL(url, 'http://localhost').hash.slice(1)).get('capability');
        expect(capability).toBeTruthy();
        const versions = await f.store.listPageVersions(page.id);
        return { database, row, subpage, asset, key, capability, version: versions[0]! };
      };
      await expect(f.store.deletePage(ledger.hostPageId!)).rejects.toThrow();
      for (const route of inventory.filter(r => r.method !== 'GET')) {
        await f.store.setSetting('agentApi', { enabled: true });
        const method = route.method === 'ALL' ? 'POST' : route.method;
        const key = `${route.method} ${route.path}`;
        const page = await f.page();
        const resource = await seed(page);
        let id = page.id;
        if (route.path.startsWith('/api/databases'))
          id = resource.database.id;
        if (route.path.startsWith('/api/assets/'))
          id = resource.asset.id;
        if (route.path.startsWith('/api/ledger/accounts/'))
          id = account.id;
        if (route.path.startsWith('/api/comments')) {
          id = (await f.store.createComment({ pageId: page.id, authorName: 'fixture', body: [] })).id;
        }
        let fingerprint: string | undefined;
        if (route.path.startsWith('/api/proposals')) {
          id = (await f.store.proposals.propose(page.id, {kind: 'page', name: 'fixture'}, localPrincipal())).id;
          fingerprint = (await f.store.proposals.get(id, localPrincipal())).fingerprint;
        }
        if (route.path.startsWith('/api/suggestions')) {
          id = (await f.store.createSuggestion({
            pageId: page.id, authorKind: 'human', authorName: 'fixture',
            kind: 'replace-text', target: {}, before: '', after: '', payload: {}
          })).id;
        }
        const ids: Record<string, string> = {
          id, pageId: page.id, databaseId: resource.database.id,
          viewId: 'form', rowId: resource.row.id, vid: resource.version.id, formId: 'form'
        };
        let path = route.path.replace(/:([A-Za-z]+)/g, (_, name: string) => ids[name] ?? page.id);
        if (path === '/*')
          path = '/';
        if (route.path === '/api/assets') path += `?pageId=${page.id}`;
        if (route.method === 'DELETE' && route.path.endsWith('/acl')) path += `?subject=${encodeURIComponent(`${ISS}#reader`)}`;
        let body: unknown = {
          id: page.id, pageId: page.id, assetId: resource.asset.id,
          name: 'fixture', data: snapshot, update, authorKind: 'human', authorName: 'fixture',
          kind: 'replace-text', target: {}, before: '', after: '', payload: {}, body: [],
          status: 'rejected', query: '', provider: 'off', mode: 'copy', pages: [], databases: [],
          visibility: 'restricted', parentId: null, invitee: `${ISS}#reader`, subject: `${ISS}#reader`, level: 'read',
          properties: {}, rowIds: [resource.row.id], agentEdits: 'direct'
        };
        if (route.path === '/api/assets')
          body = { data: 'AQID', mime: 'audio/wav' };
        if (route.path.endsWith('/proposals')) body = {kind: 'page', name: 'proposed'};
        if (route.path.endsWith('/accept')) body = {fingerprint};
        if (route.path.endsWith('/links')) body = {propertyId: 'any', add: []};
        if (route.path === '/api/pages' && method === 'POST') body = {id: page.id, name: 'targeted upsert', data: snapshot};
        if (route.path === '/api/import') body = {mode: 'overwrite', pages: [page], databases: []};
        if (route.path.endsWith('/awareness')) body = {update: awarenessUpdate, clientId: awarenessDoc.clientID};
        if (/\/forms\/|\/views\/[^/]+\/(form|uploads|submissions)$/.test(route.path)) body = {
          key: resource.key, capability: resource.capability, fieldId: 'files', name: 'answer.png', mime: 'image/png', data: 'AQID',
          fields: {}, values: {}, idempotencyKey: `sweep-${page.id}`,
        };
        if (route.path === '/api/ledger/accounts' && method === 'POST') body = {name: `Assets:New-${page.id}`, type: 'asset'};
        if (route.path === '/api/ledger/accounts/:id') body = {name: `Assets:Renamed-${page.id}`};
        const headers = f.headers[who];
        await f.store.deletePage(page.id);
        const before = await f.db.query('SELECT * FROM pages WHERE id = $1 OR database_id = $2 ORDER BY id', [page.id, resource.database.id]);
        const effects = await trashEffects(f.db);
        const res = await app.request(path, {
          method,
          headers: { 'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers },
          ...(method === 'GET' ? {} : { body: JSON.stringify(body) })
        });
        let text = '';
        if (res.headers.get('content-type')?.includes('text/event-stream')) {
          const reader = res.body!.getReader();
          await reader.read();
          await reader.cancel();
        }
        else
          text = await res.text();
        const decision = decisions[key]!;
        expect(decision, key).toBeDefined();
        expect(res.status, `${who} ${key}: ${text}`).toBe(decision.status[who]);
        if (decision.decision === 'refused') expect(await trashEffects(f.db), key).toEqual(effects);
        if (!['POST /api/pages/:id/restore', 'DELETE /api/trash/:id', 'DELETE /api/trash', 'POST /api/import'].includes(key)) {
          expect(await f.db.query('SELECT * FROM pages WHERE id = $1 OR database_id = $2 ORDER BY id', [page.id, resource.database.id]), key).toEqual(before);
        }
        if (key === 'POST /api/pages/:id/restore' || (key === 'POST /api/import' && who === 'owner')) {
          expect(await f.store.getPage(page.id)).not.toBeNull();
        }
        if (key === 'DELETE /api/trash/:id' || (key === 'DELETE /api/trash' && who === 'owner')) {
          expect(await f.db.query('SELECT id FROM pages WHERE id = $1', [page.id])).toHaveLength(0);
        }
      }
      awareness.destroy();
      awarenessDoc.destroy();
    }
    finally {
      await f.close();
    }
  }, 60000);
}test('W7 an exempt decision must have a successful behavioural exercise', () => {
  for (const [route, decision] of Object.entries(decisions)) {
    if (decision.decision === 'exempt') expect(decision.status.owner, route).toBeLessThan(400);
  }
});
