import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  generateSubmissionKey, guestPrincipal, MEMBER_STATUSES, PAGE_VISIBILITIES,
  type AccessSummary, type EffectiveVisibility, type GuestAccess, type Principal,
} from '@book.dev/sdk';
import {accessSummary} from './accessSummary';
import {LocalDataClient} from './localClient';
import {accessFixture, ISS, snapshot, type AccessFixture} from './testUtils/accessFixture';

let f: AccessFixture;
beforeEach(async () => { f = await accessFixture(); });
afterEach(() => f.close());

const user = (name: string): Principal => ({
  kind: 'user', subject: `${ISS}#${name}`, issuer: ISS, name, email: `${name}@example.com`, verifiedVia: 'jws',
});
const page = async (name: string) => f.store.upsertPage({name, data: snapshot});
const read = (headers: Record<string, string>) => f.app().request('/api/access', {headers});
const fetchSummary = async () => (await read(f.headers.owner)).json() as Promise<AccessSummary>;

/** An owner can't be removed through the store, so edit the stored setting. */
const setOwner = async (owned: boolean) => {
  const config = await f.store.getInstanceConfig();
  await f.store.setSetting('instance', {...config, ownerSubject: owned ? `${ISS}#owner` : undefined});
};

/** Whether the summary alone says this person can read the page. */
function saysReadable(s: AccessSummary, who: Principal, id: string, hostId?: string): boolean {
  if (s.ownerSubject === null) return s.guestAccess !== 'off' || who.kind === 'user';
  if (who.subject === s.ownerSubject) return true;
  const member = s.members.find((m) => m.status === 'active' && m.subject === who.subject);
  if (member?.role === 'admin') return true;
  if (s.pageGrants.some((g) => g.page.id === id && (g.subject === who.subject || (who.kind === 'user' && g.email === who.email)))) return true;
  // A row without its own setting follows its database's page.
  const own = (pageId?: string) => s.openPages.find((o) => o.page.id === pageId)?.visibility;
  const scope = own(id) ?? closed.get(id) ?? (hostId && (own(hostId) ?? closed.get(hostId))) ?? s.defaultVisibility;
  if (scope === 'public') return who.kind === 'user' || s.guestAccess !== 'off';
  if (scope === 'authenticated') return who.kind === 'user';
  return scope === 'members' && member !== undefined;
}
/** Settings that close a page to outsiders. The summary leaves those out: they grant nothing. */
let closed: Map<string, EffectiveVisibility>;

describe('the access summary agrees with the access decision', () => {
  const guestAccesses: GuestAccess[] = ['off', 'read', 'write'];
  const defaults = PAGE_VISIBILITIES.filter((v) => v !== 'inherit');

  it('for every person, page setting, share, database row and trashed page', async () => {
    closed = new Map();
    const pages: Array<{id: string; hostId?: string; what: string}> = [];
    const set = async (id: string, visibility: typeof PAGE_VISIBILITIES[number]) => {
      await f.store.setPageVisibility(id, visibility);
      if (visibility === 'members' || visibility === 'restricted') closed.set(id, visibility);
    };
    for (const visibility of PAGE_VISIBILITIES) {
      const host = await page(`host ${visibility}`);
      await set(host.id, visibility);
      pages.push({id: host.id, what: `page ${visibility}`});
      const database = await f.store.createDatabase({pageId: host.id});
      for (const rowVisibility of PAGE_VISIBILITIES) {
        const row = await f.store.createRow(database.id, {});
        await set(row.id, rowVisibility);
        pages.push({id: row.id, hostId: host.id, what: `row ${rowVisibility} in ${visibility}`});
      }
      for (const [what, grant] of Object.entries({
        'shared by subject': {subject: `${ISS}#reader`, level: 'read' as const},
        'shared to edit': {subject: `${ISS}#writer`, level: 'write' as const},
        'shared by email': {email: 'invitee@example.com', level: 'read' as const},
        'shared with a suspended member': {subject: `${ISS}#dormant`, level: 'read' as const},
      })) {
        const shared = await page(what);
        await set(shared.id, visibility);
        await f.store.setPageAcl(shared.id, grant);
        pages.push({id: shared.id, what: `${what}, ${visibility}`});
      }
      const trashed = await page(`trashed ${visibility}`);
      await set(trashed.id, visibility);
      await f.store.setPageAcl(trashed.id, {subject: `${ISS}#reader`, level: 'read'});
      await f.store.deletePage(trashed.id);
      pages.push({id: trashed.id, what: `trashed ${visibility}`});
    }
    for (const status of MEMBER_STATUSES) {
      await f.store.addMember({email: `${status}@example.com`, subject: status === 'invited' ? null : `${ISS}#${status}`, role: 'viewer', status});
    }
    const people = [guestPrincipal('Guest'), ...[
      'stranger', 'viewer', 'dormant', 'reader', 'writer', 'admin', 'owner', 'invitee', ...MEMBER_STATUSES,
    ].map(user)];

    let readable = 0;
    for (const guestAccess of guestAccesses) for (const defaultVisibility of defaults) for (const owned of [true, false]) {
      await f.store.updateInstanceConfig({guestAccess, defaultVisibility});
      await setOwner(owned);
      const summary = await accessSummary(f.store);
      expect(summary.ownerSubject).toBe(owned ? `${ISS}#owner` : null);
      for (const who of people) {
        const base = await f.store.accessBase(who);
        for (const p of pages) {
          const {decision} = await f.store.decidePageAccess(who, p.id, base);
          expect(
            saysReadable(summary, who, p.id, p.hostId),
            `${who.name}: ${p.what}, guests ${guestAccess}, default ${defaultVisibility}, owned ${owned}`,
          ).toBe(decision.canRead);
          if (decision.canRead) readable += 1;
        }
      }
    }
    expect(readable).toBeGreaterThan(1000);
  }, 120_000);

  it('names each shared page with its level, unlisted and trashed pages included', async () => {
    const shared = await page('Shared');
    await f.store.setPageAcl(shared.id, {email: 'Maya@Example.com', level: 'write'});
    const open = await page('Open');
    await f.store.setPageVisibility(open.id, {visibility: 'public', listed: false});
    const gone = await page('Gone');
    await f.store.setPageVisibility(gone.id, 'authenticated');
    await f.store.setPageAcl(gone.id, {subject: `${ISS}#reader`, level: 'read'});
    await f.store.deletePage(gone.id);

    const summary = await fetchSummary();
    expect(summary.pageGrants).toMatchObject([
      {page: {id: gone.id, name: 'Gone', trashed: true}, subject: `${ISS}#reader`, level: 'read'},
      {page: {id: shared.id, name: 'Shared', trashed: false}, email: 'maya@example.com', level: 'write'},
    ]);
    expect(summary.openPages).toEqual([
      {page: {id: gone.id, name: 'Gone', trashed: true}, visibility: 'authenticated', listed: true},
      {page: {id: open.id, name: 'Open', trashed: false}, visibility: 'public', listed: false},
    ]);
  });
});

describe('forms', () => {
  const formBlock = (props: Record<string, unknown>) => ({
    ...snapshot,
    blockdoc: {blocks: [{type: 'columns', children: [{type: 'form', props}]}]},
  });
  const props = (formId: string, databaseId: string, enabled = true) => {
    const submissionKey = generateSubmissionKey();
    return {formId, submissionKey, enabled, databaseId, schema: {formId, fields: [], confirmation: {message: 'Thanks'}}};
  };

  it('lists a published database form for as long as its link works', async () => {
    const host = await f.page();
    const view = {
      id: 'form', name: 'Form', type: 'form' as const, filters: [], sorts: [], visiblePropertyIds: [],
      formConfig: {acceptingResponses: true},
    };
    const database = await f.store.createDatabase({pageId: host.id, schema: {properties: [], views: [view]}});
    const app = f.app();
    const headers = {'Content-Type': 'application/json', ...f.headers.owner};
    const path = `/api/databases/${database.id}/views/form`;
    expect((await fetchSummary()).forms).toEqual([]);

    const published = await app.request(`${path}/capability`, {method: 'POST', headers});
    const capability = ((await published.json()) as {url: string}).url.split('capability=')[1];
    // The page is restricted, and still a guest can open the form.
    const open = () => app.request(`${path}/form`, {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1'}, body: JSON.stringify({capability}),
    });
    expect((await open()).status).toBe(200);
    const listed = {id: 'form', page: {id: host.id, name: 'restricted-fixture', trashed: false}, kind: 'database', accepting: true};
    expect((await fetchSummary()).forms).toEqual([listed]);

    await f.store.updateDatabase(database.id, {schema: {properties: [], views: [{...view, formConfig: {acceptingResponses: false}}]}});
    expect((await fetchSummary()).forms).toEqual([{...listed, accepting: false}]);

    await app.request(`${path}/capability`, {method: 'DELETE', headers});
    expect((await open()).status).toBe(404);
    expect((await fetchSummary()).forms).toEqual([]);
  });

  it('lists a form block that can add entries, nested ones included, and no other', async () => {
    const host = await page('Sign-up');
    const database = await f.store.createDatabase({pageId: host.id});
    const elsewhere = await f.store.createDatabase({pageId: (await page('Elsewhere')).id});
    const save = (p: Record<string, unknown>) => f.store.upsertPage({id: host.id, name: 'Sign-up', data: formBlock(p)});

    const working = props('sign-up', database.id);
    await save(working);
    const summary = await fetchSummary();
    expect(summary.forms).toEqual([
      {id: 'sign-up', page: {id: host.id, name: 'Sign-up', trashed: false}, kind: 'page', accepting: true},
    ]);
    expect(JSON.stringify(summary)).not.toContain(working.submissionKey);

    await save(props('sign-up', database.id, false));
    expect((await fetchSummary()).forms).toEqual([]);
    // The server refuses a form whose database lives on another page.
    await save(props('sign-up', elsewhere.id));
    expect((await fetchSummary()).forms).toEqual([]);
  });
});

describe('agents', () => {
  it('lists the tokens that work, and where agents change pages without review', async () => {
    const before = (await fetchSummary()).agents;
    expect(before).toMatchObject({enabled: true, remote: false, edits: 'suggest', directPages: []});
    expect(before.tokens.map((t) => t.scope).sort()).toEqual(['read', 'write']);

    const revoked = await f.mint('write');
    await f.store.revokeAgentToken(revoked.id);
    const add = (name: string, expiresAt: Date) => f.store.createAgentToken({
      name, tokenHash: name, preview: 'obat_', subject: `${ISS}#admin`, issuer: ISS, scope: 'write', createdBy: 'admin', expiresAt,
    });
    await add('expired', new Date(Date.now() - 1000));
    await add('from an admin', new Date(Date.now() + 60_000));
    const direct = await page('Agent notes');
    await f.store.setPageAgentEdits(direct.id, 'direct');
    await f.store.setSetting('agentApi', {enabled: true, remote: true});
    await f.store.updateInstanceConfig({agentEdits: 'direct'});

    const after = (await fetchSummary()).agents;
    expect(after.tokens.map((t) => t.name).sort()).toEqual(['from an admin', 'verification', 'verification']);
    expect(after).toMatchObject({
      enabled: true, remote: true, edits: 'direct', directPages: [{id: direct.id, name: 'Agent notes', trashed: false}],
    });

    await f.store.setSetting('agentApi', {enabled: false});
    expect((await fetchSummary()).agents).toMatchObject({enabled: false, remote: false, tokens: after.tokens});
  });
});

it('covers a library that lives in the browser, which has no forms or tokens', async () => {
  const shared = await page('Shared');
  await f.store.setPageAcl(shared.id, {email: 'maya@example.com', level: 'read'});
  const summary = await new LocalDataClient(f.store).getAccessSummary();
  expect(summary).toMatchObject({
    ownerSubject: `${ISS}#owner`, forms: [], pageGrants: [{email: 'maya@example.com'}], agents: {enabled: false, tokens: []},
  });
  expect(summary.members).toHaveLength(3);
});

describe('who may read it', () => {
  // With an owner, `accessRoutes.conformance` checks every kind of caller.
  it('is closed to everyone but the machine owner while nobody owns the library', async () => {
    await f.store.updateInstanceConfig({guestAccess: 'write'});
    await setOwner(false);
    for (const who of Object.keys(f.headers).filter((name) => name !== 'local')) {
      expect((await read(f.headers[who])).status, who).toBe(403);
    }
    expect((await read(f.headers.local)).status).toBe(200);
  });
});

it('every table is either in the summary or grants nothing', async () => {
  // A new table fails here: decide whether it lets anyone in before adding it below.
  const summarised = ['agent_tokens', 'database_form_capabilities', 'databases', 'members', 'page_acl', 'pages', 'settings'];
  const grantNothing = [
    '_migrations', 'asset_refs', 'assets', 'comments', 'edit_log', 'form_uploads', 'idempotency_responses', 'import_log',
    'ledger_audit', 'page_revision_watermarks', 'page_versions', 'plugins', 'purged_database_revisions', 'suggestions', 'write_keys',
    // Sign-in state. It proves who somebody is; the tables above decide what they can open.
    'able_oidc_bridge_keys', 'able_oidc_refresh_tokens', 'able_oidc_states',
  ];
  const rows = await f.db.query<{table_name: string}>(
    'SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name', ['public'],
  );
  expect(rows.map((r) => r.table_name)).toEqual([...summarised, ...grantNothing].sort());
});
