import {readFileSync, writeFileSync} from 'node:fs';
import {afterAll, beforeAll, expect, test} from 'vitest';
import {accessFixture, classes, snapshot, type AccessFixture} from './testUtils/accessFixture';

interface Route {method: string; path: string; gate: string; enumeration: boolean; patScopes: string[]}
const inventory: Route[] = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8'));
let f: AccessFixture;
beforeAll(async () => {f = await accessFixture();});
afterAll(async () => {await f.close();});
const observations: Record<string, Record<string, number>> = {};
const goldenPath = new URL('./access-route-statuses.json', import.meta.url);
const expected = process.env.REGENERATE_ACCESS_STATUSES === '1' ? null : JSON.parse(readFileSync(goldenPath, 'utf8'));

afterAll(() => {
  if (!expected) {
    expect(Object.keys(observations)).toHaveLength(classes.length);
    writeFileSync(goldenPath, JSON.stringify(observations, null, 2) + '\n');
  }
});

for (const who of classes) test(`A7 registered-route sweep: ${who} (real methods, restricted fixtures)`, async () => {
  await f.store.setSetting('agentApi', {enabled: true});
  const statuses: Record<string, number> = {};
  const sharedPage = await f.page();
  for (const route of inventory) {
    const {method: registeredMethod, path: template, gate} = route;
    // ALL is a Hono registration, exercised with POST (the MCP transport method).
    const method = registeredMethod === 'ALL' ? 'POST' : registeredMethod;
    const key = `${registeredMethod} ${template}`;
    // Mutating content routes get fresh pages; read-only routes share a restricted fixture.
    const page = /\/api\/(pages|databases|comments|suggestions|trash)/.test(template) && method !== 'GET' ? await f.page() : sharedPage;
    let id = page.id;
    let databaseId = page.id;
    if (template.startsWith('/api/databases')) {
      const database = await f.store.getDatabaseByPage(page.id) ?? await f.store.createDatabase({pageId: page.id});
      databaseId = database.id;
      id = database.id;
    }
    if (template.startsWith('/api/comments')) id = (await f.store.createComment({pageId: page.id, authorName: 'fixture', body: []})).id;
    if (template.startsWith('/api/suggestions')) id = (await f.store.createSuggestion({pageId: page.id, authorKind: 'human', authorName: 'fixture', kind: 'replace-text', target: {}, before: '', after: '', payload: {}})).id;
    let path = template.replace(/:([A-Za-z]+)/g, (_, name: string) => name === 'id' ? id : name === 'databaseId' ? databaseId : page.id);
    if (template === '/*') path = '/';
    if (template.includes('/authorize/able')) path += '?probe=1';
    const body = {pageId: page.id, name: 'fixture', data: snapshot, authorKind: 'human', authorName: 'fixture', kind: 'replace-text', target: {}, before: '', after: '', payload: {}, body: [], status: 'rejected', query: '', provider: 'off', mode: 'copy', pages: [], databases: []};
    const app = f.app(); // reset rate-limit buckets; no rate-limit response can mask a gate
    const res = await app.request(path, {method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...f.headers[who]}, ...(method === 'GET' ? {} : {body: JSON.stringify(body)})});
    statuses[key] = res.status;
    let responseBody = '';
    if (res.headers.get('content-type')?.includes('text/event-stream')) {
      // Finish the initial async store read before cancellation/fixture shutdown.
      const reader = res.body!.getReader();
      await reader.read();
      await reader.cancel();
    } else responseBody = await res.text();
    const unprivileged = ['guest', 'stranger', 'viewer', 'dormant'].includes(who);
    const protectedGate = ['page-read', 'page-write', 'database-read', 'database-write', 'asset-read', 'create', 'admin', 'owner', 'ledger', 'capability', 'PAT-only'].includes(gate);
    if (unprivileged && protectedGate) expect(res.status, `${who} ${key} (${gate})`).toBeGreaterThanOrEqual(400);
    if (who.endsWith('-pat') && !route.patScopes.includes(who === 'read-pat' ? 'read' : 'write')) {
      expect(res.status, `A8 actual ${method} ${path}`).toBe(403);
      expect(responseBody).toBe('{"error":"this agent token is not permitted to access this resource"}');
    }
    expect(res.status, `${who} ${key}: rate limiting cannot substitute for authorization`).not.toBe(429);
    expect(res.status, `${who} ${key}: unexpected server failure`).not.toBe(500);
    if (expected) expect(res.status, `${who} ${key}`).toBe(expected[who][key]);
  }
  observations[who] = statuses;
}, 30_000);

test('A7 denial assertion mutation probe rejects a seeded 2xx', () => {
  expect(() => expect(200).toBeGreaterThanOrEqual(400)).toThrow();
});
