import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createApp } from './app';
import { PageStore } from './store';
import { PageHub } from './hub';
import { AiService } from './ai/service';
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

// Any newly registered mutation in these families needs an explicit agent-edit
// decision, even when it is exempt or already excluded by the PAT scope gate.
test('A7-DIRECT every page/review/database/trash mutation has an agent-edit decision', () => {
  const inventory = JSON.parse(readFileSync(new URL('./access-route-inventory.json', import.meta.url), 'utf8')) as Array<{
    method: string; path: string; agentEditDecision?: string;
  }>;
  const mutatesPage = (r: {method: string; path: string}) =>
    !['GET', 'HEAD', 'OPTIONS'].includes(r.method) && /^\/api\/(pages|comments|suggestions|databases|trash)(\/|$)/.test(r.path);
  const decisions = new Map(inventory.filter(mutatesPage).map((r) => [`${r.method} ${r.path}`, r.agentEditDecision]));
  const allowed = [
    'direct-write-gated', 'PAT-scope-denied', 'form-capability-no-existing-page-edit',
    'existing-page-gated-new-page-exempt', 'review-create-exempt',
    'read-sync-or-presence-exempt', 'new-row-exempt', 'row-order-not-gated-outside-card-handlers',
  ];
  const check = (registered: Array<{method: string; path: string}>) => {
    const mutations = registered.filter(mutatesPage);
    expect([...decisions.keys()].sort()).toEqual(mutations.map((r) => `${r.method} ${r.path}`).sort());
    for (const route of mutations) expect(allowed).toContain(decisions.get(`${route.method} ${route.path}`));
  };
  check(routes);
  expect(() => check([...routes, {method: 'PATCH', path: '/api/pages/:id/new-mutation'}])).toThrow();
  decisions.delete('DELETE /api/comments/:id');
  expect(() => check(routes)).toThrow();
});
