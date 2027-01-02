import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createApp } from './app';
import { PageStore } from './store';
import { PageHub } from './hub';
import { AiService } from './ai/service';
import { DEVICE_ROUTES } from './devices';
// Registration only: construction does no I/O. Optional routers are enabled.
const store = {} as PageStore;
const app = createApp(store, {} as AiService, new PageHub(), {
  ableOidc: { clientId: 'fixture', clientSecret: 'fixture' }, uiDir: '/nonexistent-verification-ui',
});
const routes = [
  ...new Map(app.routes.filter((r) => r.method !== 'ALL' || !['*', '/*', '/api/*'].includes(r.path)).map((r) => [`${r.method} ${r.path}`, r])).values()
];
test('A7 inventory equals every registered method/path, including optional routers', () => {
  const inventory = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8')) as Array<{
    method: string;
    path: string;
    gate: string;
  }>;
  const registered = routes.map((r) => `${r.method} ${r.path}`).sort();
  const declared = inventory.map((r) => `${r.method} ${r.path}`).sort();
  expect(declared).toEqual(registered);
  expect(new Set(declared).size).toBe(declared.length);
  expect(inventory.every((r) => r.gate.length > 0)).toBe(true);
  // Mutation probes: an undeclared route and a removed entry both break equality.
  expect([...declared, 'POST /api/unguarded']).not.toEqual(registered);
  expect(declared.slice(1)).not.toEqual(registered);
});

test('every route says whether another computer may ask for it, and a new one has to', () => {
  const inventory = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8')) as Array<{
    method: string; path: string; gate: string; device?: string;
  }>;
  const undecided = (registered: Array<{method: string; path: string}>) => registered
    .filter((r) => !['yes', 'no'].includes(inventory.find((i) => i.method === r.method && i.path === r.path)?.device ?? ''))
    .map((r) => `${r.method} ${r.path}`);
  expect(undecided(routes)).toEqual([]);
  expect(undecided([...routes, {method: 'GET', path: '/api/new'}])).toEqual(['GET /api/new']);
  const allowed = inventory.filter((r) => r.device === 'yes');
  expect(allowed.map((r) => `${r.method} ${r.path}`).sort()).toEqual([...DEVICE_ROUTES].sort());
  // Managing the library stays on the computer that keeps it.
  expect(allowed.filter((r) => ['admin', 'owner', 'owner-here', 'door', 'roster', 'AI', 'AI status', 'PAT-only', 'ledger'].includes(r.gate))).toEqual([]);
});

// Scope eligibility, not a path-family regex, determines the behavioural sweep.
test('A7-DIRECT new write-PAT routes cannot omit a policy decision', async () => {
  const {agentScopeAllows} = await import('./agentTokens');
  const inventory = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8')) as Array<{
    method: string; path: string; agentEditCases?: Array<{decision: string; reason: string}>;
  }>;
  const check = (registered: Array<{method: string; path: string}>) => {
    for (const route of registered) {
      if (['GET', 'HEAD', 'OPTIONS'].includes(route.method)
        || !agentScopeAllows('write', route.method === 'ALL' ? 'POST' : route.method, route.path)) continue;
      const cases = inventory.find((r) => r.method === route.method && r.path === route.path)?.agentEditCases;
      expect(cases?.length, `${route.method} ${route.path}`).toBeGreaterThan(0);
    }
  };
  check(routes);
  expect(() => check([...routes, {method: 'POST', path: '/api/assets/unguarded'}])).toThrow();
  const comments = inventory.find((r) => r.method === 'DELETE' && r.path === '/api/comments/:id')!;
  delete comments.agentEditCases;
  expect(() => check(routes)).toThrow();
});
