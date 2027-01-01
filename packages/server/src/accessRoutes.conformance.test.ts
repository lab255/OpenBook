import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, expect, test } from 'vitest';
import * as Y from 'yjs';
import { localPrincipal } from '@book.dev/sdk';
import { accessFixture, classes, snapshot, ISS, type PrincipalClass } from './testUtils/accessFixture';
import { expectedOutcome, type Route } from './testUtils/accessExpectations';
import { DOOR_SECRET, deviceClasses, letDevicesIn, type DeviceClass } from './testUtils/deviceFixture';
const inventory: Route[] = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8'));
const goldenPath = new URL('./access-route-statuses.json', import.meta.url);
const expected = process.env.REGENERATE_ACCESS_STATUSES === '1' ? null : JSON.parse(readFileSync(goldenPath, 'utf8'));
const observations: Record<string, Record<string, number>> = {};
const covered = new Map<string, Set<string>>();
const assertDenial = (status: number, body: string, outcome: ReturnType<typeof expectedOutcome>) => {
  if (outcome.kind !== 'gate-denied')
    throw new Error('expected a denial declaration');
  expect(status).toBe(outcome.status);
  expect(body).toBe(JSON.stringify({ error: outcome.error, code: outcome.code }));
};
const everyone = [...classes, ...Object.keys(deviceClasses) as DeviceClass[]];
for (const who of everyone) {
  test(`A7 declared gates: ${who}, isolated seeded fixture`, async () => {
    const f = await accessFixture();
    try {
      const app = f.app({ doorSecret: DOOR_SECRET });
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
      const statuses: Record<string, number> = {};
      const failures: string[] = [];
      const sharedPage = await f.page();
      // All resource families exist before the first request, including denied classes.
      const seed = async (page: typeof sharedPage) => {
        await f.store.setPageAgentEdits(page.id, 'direct');
        const database = await f.store.createDatabase({
          pageId: page.id, schema: {
            properties: [
              {id: 'before', name: 'Before', type: 'dependency', syncedPropertyId: 'after'},
              {id: 'after', name: 'After', type: 'dependency', syncedPropertyId: 'before'},
            ], views: [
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
        const asset = await f.store.putAssetAndRef(new Uint8Array([1, 2, 3]), 'audio/wav', page.id);
        await f.store.upsertPage({
          id: page.id, name: 'versioned', data: { ...snapshot, editorjs: { blocks: [{ type: 'paragraph', data: { text: 'version' } }] } }
        });
        const versions = await f.store.listPageVersions(page.id);
        return { database, row, asset, version: versions[0]! };
      };
      const shared = await seed(sharedPage);
      const device = who in deviceClasses ? (await letDevicesIn(f.store, app))[who as DeviceClass] : null;
      const trash = await f.page();
      await f.store.deletePage(trash.id);
      for (const [index, route] of inventory.entries()) {
        await f.store.setSetting('agentApi', { enabled: true });
        const method = route.method === 'ALL' ? 'POST' : route.method;
        const key = `${route.method} ${route.path}`;
        const mutableContent = method !== 'GET' && /^\/api\/(pages|databases|comments|suggestions|proposals)/.test(route.path);
        const page = mutableContent ? await f.page() : sharedPage;
        const resource = mutableContent ? await seed(page) : shared;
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
        if (route.path === '/api/trash/:id' || route.path.endsWith('/:id/restore')) {
          id = (await f.page()).id;
          // Admission fixture: this replacement must keep seed()'s direct policy.
          await f.store.setPageAgentEdits(id, 'direct');
          await f.store.deletePage(id);
        }
        const ids: Record<string, string> = {
          id, pageId: page.id, databaseId: resource.database.id,
          viewId: 'form', rowId: resource.row.id, vid: resource.version.id, formId: 'form'
        };
        let path = route.path.replace(/:([A-Za-z]+)/g, (_, name: string) => ids[name] ?? page.id);
        if (path === '/*')
          path = '/';
        if (route.path === '/api/assets')
          path += `?pageId=${page.id}`;
        let body: unknown = {
          id: page.id, pageId: page.id, assetId: resource.asset.id,
          name: 'fixture', data: snapshot, update, authorKind: 'human', authorName: 'fixture',
          kind: 'replace-text', target: {}, before: '', after: '', payload: {}, body: [],
          status: 'rejected', query: '', provider: 'off', mode: 'copy', pages: [], databases: [],
          visibility: 'restricted', parentId: null, subject: `${ISS}#reader`, level: 'read',
          properties: {}, rowIds: [resource.row.id], agentEdits: 'direct'
        };
        if (route.path === '/api/assets')
          body = { data: 'AQID', mime: 'audio/wav' };
        if (route.path.endsWith('/proposals')) body = {kind: 'page', name: 'proposed'};
        if (route.path.endsWith('/accept')) body = {fingerprint};
        if (route.path.endsWith('/links')) body = {propertyId: 'before', add: [resource.row.id]};
        if (route.path === '/api/pages' && method === 'POST') body = {name: 'created', data: snapshot};
        let headers = f.headers[who];
        // Keep one app; rotate PAT credentials before the per-token rate ceiling.
        if (who.endsWith('-pat') && index % 80 === 0) {
          f.headers[who] = (await f.mint(who === 'read-pat' ? 'read' : 'write')).headers;
          headers = f.headers[who];
        }
        const res = await (device?.request ?? app.request)(path, {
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
        statuses[key] = res.status;
        expect(res.status, `${who} ${key}`).not.toBe(429);
        expect(res.status, `${who} ${key}`).not.toBe(500);
        const outcome = expectedOutcome(route, who);
        const evidence = covered.get(key) ?? new Set<string>();
        // Explicitly unexercised routes still check PAT exclusion and change detection.
        if ((!route.unexercised && !['public', 'public-oidc', 'enumeration'].includes(route.gate)) || outcome.kind === 'gate-denied') {
          if (outcome.kind === 'gate-denied') {
            try {
              assertDenial(res.status, text, outcome);
            }
            catch (error) {
              failures.push(`${who} ${key}: ${res.status} ${text.slice(0, 180)}; ${String(error).slice(0, 150)}`);
            }
            evidence.add('gate-denied');
          }
          else {
            if (res.status < 200 || res.status >= 300) failures.push(`${who} ${key}: admitted ${res.status} ${text.slice(0, 180)}`);
            evidence.add('admitted');
          }
        }
        covered.set(key, evidence);
        if (expected)
          expect(res.status, `${who} ${key}: change detector`).toBe(expected[who][key]);
      }
      expect(failures, failures.join('\n')).toEqual([]);
      observations[who] = statuses;
    }
    finally {
      await f.close();
    }
  }, 60000);
}
afterAll(() => {
  expect(Object.keys(observations)).toHaveLength(everyone.length);
  const protectedRoutes = inventory.filter((r) => !['public', 'public-oidc', 'enumeration'].includes(r.gate));
  expect(protectedRoutes).toHaveLength(146);
  expect(protectedRoutes.filter((r) => r.unexercised)).toHaveLength(60);
  for (const route of protectedRoutes) {
    if (route.unexercised) {
      expect(route.unexercised.length).toBeGreaterThan(20);
    }
    else
      expect(covered.get(`${route.method} ${route.path}`)).toEqual(new Set(['admitted', 'gate-denied']));
  }
  console.info('A7 explicitly unexercised protected routes', protectedRoutes.filter((r) => r.unexercised).length);
  if (!expected)
    writeFileSync(goldenPath, JSON.stringify(observations, null, 2) + '\n');
});
test('A7 gate checker detects a seeded admission and an unrelated validation refusal', () => {
  const route = inventory.find((r) => r.path === '/api/pages/:id' && r.method === 'GET')!;
  const outcome = expectedOutcome(route, 'stranger' satisfies PrincipalClass);
  expect(() => assertDenial(200, '{}', outcome)).toThrow();
  expect(() => assertDenial(400, '{"error":"invalid payload"}', outcome)).toThrow();
});
