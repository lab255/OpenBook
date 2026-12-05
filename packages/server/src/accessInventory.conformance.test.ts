import {readFileSync, writeFileSync} from 'node:fs';
import {expect, test} from 'vitest';
import {createApp} from './app';
import {PageStore} from './store';
import {PageHub} from './hub';
import {AiService} from './ai/service';

// Registration only: construction does no I/O. Optional routers are enabled.
const store = {} as PageStore;
const app = createApp(store, {} as AiService, new PageHub(), {
  ableOidc: {clientId: 'fixture', clientSecret: 'fixture'}, uiDir: '/nonexistent-verification-ui',
});
const routes = [...new Map(app.routes.filter((r) => r.method !== 'ALL' || !['*', '/*', '/api/*'].includes(r.path)).map((r) => [`${r.method} ${r.path}`, r])).values()];

test('A7 inventory equals every registered method/path, including optional routers', () => {
  if (process.env.DUMP_ACCESS_ROUTES === '1') writeFileSync('/tmp/access-handler-dump.json', JSON.stringify(routes.map((r) => ({method: r.method, path: r.path, source: String(r.handler)})), null, 2));
  const inventory = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8')) as Array<{method: string; path: string; gate: string}>;
  const registered = routes.map((r) => `${r.method} ${r.path}`).sort();
  const declared = inventory.map((r) => `${r.method} ${r.path}`).sort();
  expect(declared).toEqual(registered);
  expect(new Set(declared).size).toBe(declared.length);
  expect(inventory.every((r) => r.gate.length > 0)).toBe(true);
  // Mutation probes: an undeclared route and a removed entry both break equality.
  expect([...declared, 'POST /api/unguarded']).not.toEqual(registered);
  expect(declared.slice(1)).not.toEqual(registered);
});
