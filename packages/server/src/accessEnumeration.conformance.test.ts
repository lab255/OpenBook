import {readFileSync} from 'node:fs';
import {afterAll, beforeAll, expect, test} from 'vitest';
import {accessFixture, snapshot, type AccessFixture} from './testUtils/accessFixture';
let f: AccessFixture;
beforeAll(async () => {f = await accessFixture();});
afterAll(async () => {await f.close();});
const inventory: Array<{method: string; path: string; enumeration: boolean}> = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8'));
const assertHidden = (text: string, ids: string[]) => {for (const id of ids) expect(text).not.toContain(id);};

test('A9 unlisted pages/rows on every inventory-declared enumeration surface', async () => {
  const target = await f.store.upsertPage({name: 'public target', data: snapshot});
  await f.store.setPageVisibility(target.id, 'public');
  const hidden = await f.store.upsertPage({name: 'ver-unlisted-secret', data: {...snapshot, editorjs: {blocks: [{type: 'paragraph', data: {text: `ver-unlisted-secret <a data-page-id="${target.id}">target</a>`}}]}}});
  await f.store.setPageVisibility(hidden.id, {visibility: 'public', listed: false});
  const trashed = await f.store.upsertPage({name: 'ver-unlisted-trash', data: snapshot});
  await f.store.setPageVisibility(trashed.id, {visibility: 'public', listed: false});
  await f.store.deletePage(trashed.id);
  const database = await f.store.createDatabase({pageId: target.id});
  const row = await f.store.createRow(database.id, {name: 'ver-unlisted-row'});
  await f.store.setPageVisibility(row.id, {visibility: 'public', listed: false});
  const secretIds = [hidden.id, trashed.id, row.id];
  for (const who of ['guest', 'stranger', 'viewer']) {
    const app = f.app();
    // Positive control: the same caller can open the unlisted page directly.
    expect((await app.request(`/api/pages/${hidden.id}`, {headers: f.headers[who]})).status).toBe(200);
    for (const route of inventory.filter((r) => r.enumeration)) {
      const path = route.path.replace(/:id/g, route.path.startsWith('/api/databases') ? database.id : target.id);
      const res = await app.request(path, {method: route.method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...f.headers[who]}, ...(route.method === 'POST' ? {body: JSON.stringify({query: 'ver-unlisted-secret'})} : {})});
      expect(res.status, `${who} ${route.method} ${route.path}`).toBeLessThan(500);
      if (res.headers.get('content-type')?.includes('text/event-stream')) {
        const reader = res.body!.getReader();
        assertHidden(new TextDecoder().decode((await reader.read()).value), secretIds);
        await reader.cancel();
      } else assertHidden(await res.text(), secretIds);
    }
  }
  const ownerList = await (await f.app().request('/api/pages', {headers: f.headers.owner})).text();
  expect(ownerList).toContain(hidden.id);
  expect(() => assertHidden(JSON.stringify({id: hidden.id}), secretIds)).toThrow();
});

test('KNOWN VIOLATION A7-DB-ORACLE database denial text reveals existence (inventory-driven)', async () => {
  const page = await f.page();
  const database = await f.store.createDatabase({pageId: page.id});
  const missing = '00000000-0000-4000-8000-000000000001';
  const differences: string[] = [];
  for (const who of ['guest', 'stranger', 'viewer', 'dormant']) {
    const app = f.app();
    for (const route of inventory.filter((r) => r.path.startsWith('/api/pages/:') || r.path.startsWith('/api/databases/:'))) {
      const path = route.path.replace(/:[A-Za-z]+/g, (param) => param === ':id' && route.path.startsWith('/api/databases') || param === ':databaseId' ? database.id : page.id);
      const absent = route.path.replace(/:[A-Za-z]+/g, missing);
      const request = (url: string) => app.request(url, {method: route.method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...f.headers[who]}, ...(route.method === 'GET' ? {} : {body: '{}'})});
      const a = await request(path);
      const b = await request(absent);
      const present = [a.status, await a.text()];
      const absentResult = [b.status, await b.text()];
      if (JSON.stringify(present) !== JSON.stringify(absentResult)) {
        expect(route.path).toMatch(/^\/api\/databases\//);
        expect(present).toEqual([404, '{"error":"page not found"}']);
        expect(absentResult).toEqual([404, '{"error":"database not found"}']);
        differences.push(`${who} ${route.method} ${route.path}`);
      }
      expect(a.status).toBeGreaterThanOrEqual(400);
    }
  }
  expect(differences, 'A7-DB-ORACLE disappeared: remove registry row and assert identical denials').toContain('guest GET /api/databases/:id');
  console.info('A7 denial differences', differences);
});
