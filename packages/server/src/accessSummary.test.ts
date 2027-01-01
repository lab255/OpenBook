import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  generateSubmissionKey, guestPrincipal, MEMBER_STATUSES, PAGE_VISIBILITIES,
  type AccessSummary, type EffectiveVisibility, type GuestAccess, type InstanceConfig, type Principal,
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
function saysReadable(s: AccessSummary, who: Principal, id: string, hostId?: string, trashed = false): boolean {
  if (s.ownerSubject === null) return (trashed ? s.guestAccess === 'write' : s.guestAccess !== 'off') || who.kind === 'user';
  if (who.subject === s.ownerSubject) return true;
  const member = s.members.find((m) => m.status === 'active' && m.subject === who.subject);
  if (member?.role === 'admin') return true;
  if (s.pageGrants.some((g) => g.page.id === id && (g.subject === who.subject || (who.kind === 'user' && g.email === who.email)))) return true;
  // In the trash, a setting opens a page only to members.
  if (trashed && !member) return false;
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
    const others = (await accessSummary(f.store)).closedPages; // of the fixture itself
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

    // The counts say how many pages a visitor can open, too.
    const visitor = guestPrincipal('Guest');
    for (const defaultVisibility of ['public', 'members'] as const) {
      await f.store.updateInstanceConfig({guestAccess: 'read', defaultVisibility});
      await setOwner(true);
      const base = await f.store.accessBase(visitor);
      const kept = await Promise.all(pages.filter((p) => !p.what.startsWith('trashed')).map(async (p) => (await f.store.decidePageAccess(visitor, p.id, base)).decision.canRead));
      const {openPages, closedPages, pagesBy} = await accessSummary(f.store);
      const open = openPages.filter((o) => o.visibility === 'public' && !o.page.trashed && pages.some((p) => p.id === o.page.id));
      const all = (by: 'usual' | 'public') => pagesBy![by].pages + pagesBy![by].rows;
      expect(all('public') + (defaultVisibility === 'public' ? all('usual') : 0)).toBe(kept.filter(Boolean).length);
      if (defaultVisibility === 'public') expect(closedPages).toBe(kept.filter((read) => !read).length + others);
      else expect(open.length + open.reduce((n, o) => n + o.rows, 0)).toBe(kept.filter(Boolean).length);
    }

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
            saysReadable(summary, who, p.id, p.hostId, p.what.startsWith('trashed')),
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
      {page: {id: gone.id, name: 'Gone', trashed: true}, visibility: 'authenticated', listed: true, pages: 0, rows: 0},
      {page: {id: open.id, name: 'Open', trashed: false}, visibility: 'public', listed: false, pages: 0, rows: 0},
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

it('names the trusted sign-ins, the one that decides about emails, and a linked library', async () => {
  const other = 'https://login.example';
  const {trustedIssuers} = await f.store.getInstanceConfig();
  await f.store.updateInstanceConfig({trustedIssuers: [...trustedIssuers, {issuer: other, jwks: {keys: []}}]});
  const before = await fetchSummary();
  expect(before.trustedIssuers).toEqual([...trustedIssuers.map((i) => i.issuer), other]);
  expect(before.emailAuthority).toBe((await f.store.getInstanceConfig()).emailAuthority);
  expect(before.membersFollowLibrary).toBe(false);
  // Names only: the keys stay on the server.
  expect(JSON.stringify(before)).not.toContain('jwks');

  await f.store.updateInstanceConfig({emailAuthority: other, libraryBinding: {libraryId: 'lib'}});
  expect(await fetchSummary()).toMatchObject({emailAuthority: other, membersFollowLibrary: true});
});

it('takes as many queries for many databases as for one, and loads only pages with a form', async () => {
  const props = {formId: 'f', submissionKey: generateSubmissionKey(), enabled: true, schema: {formId: 'f', fields: [], confirmation: {message: 'Thanks'}}};
  const add = async (name: string, form: boolean) => {
    const {id} = await page(name);
    const {id: databaseId} = await f.store.createDatabase({pageId: id});
    // Text about a form is not a form block.
    const block = form ? {type: 'form', props: {...props, databaseId}} : {type: 'paragraph', props: {text: '"type": "form"'}};
    await f.store.upsertPage({id, name, data: {...snapshot, blockdoc: {blocks: [block]}} as never});
  };
  await add('First', true);
  const query = vi.spyOn(f.db, 'query');
  const queries = async () => {
    query.mockClear();
    const {forms} = await accessSummary(f.store);
    return {forms: forms.length, queries: query.mock.calls.length};
  };
  const one = await queries();
  expect(one.forms).toBe(1);
  for (let i = 0; i < 12; i += 1) await add(`Form ${i}`, i < 4);
  expect(await queries()).toEqual({forms: 5, queries: one.queries});
  expect((await f.store.listFormHosts()).map((h) => h.page.name)).toEqual(['First', 'Form 0', 'Form 1', 'Form 2', 'Form 3']);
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
  const summarised = ['agent_tokens', 'database_form_capabilities', 'databases', 'devices', 'members', 'page_acl', 'pages', 'settings'];
  const grantNothing = [
    '_migrations', 'asset_refs', 'assets', 'comments', 'edit_log', 'form_uploads', 'idempotency_responses', 'import_log',
    'ledger_audit', 'page_revision_watermarks', 'page_versions', 'plugins', 'proposals', 'purged_database_revisions', 'suggestions', 'write_keys',
    // Sign-in state. It proves who somebody is; the tables above decide what they can open.
    'able_oidc_bridge_keys', 'able_oidc_refresh_tokens', 'able_oidc_states',
  ];
  const rows = await f.db.query<{table_name: string}>(
    'SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name', ['public'],
  );
  expect(rows.map((r) => r.table_name)).toEqual([...summarised, ...grantNothing].sort());
});

it('every column of those tables is either in the summary or grants nothing', async () => {
  // `settings` holds a value per key; the test below covers those.
  const known = {
    agent_tokens: 'created_at created_by expires_at id issuer last_used_at name preview remote_ok revoked_at scope subject token_hash web_pages',
    database_form_capabilities: 'capability_hash created_at database_id updated_at view_id',
    databases: 'created_at id name page_id rev schema updated_at',
    members: 'created_at email id invited_by issuer role source status subject',
    page_acl: 'created_at email invited_by issuer level page_id subject under',
    pages: 'agent_edits content_epoch created_at data database_id deleted_at id listed name own_access parent_id position properties rev trash_batch_id updated_at visibility visibility_under',
  };
  const rows = await f.db.query<{table_name: string; columns: string}>(
    `SELECT table_name, string_agg(column_name, ' ' ORDER BY column_name) AS columns FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = ANY($2) GROUP BY table_name`, ['public', Object.keys(known)],
  );
  expect(Object.fromEntries(rows.map((r) => [r.table_name, r.columns]))).toEqual(known);
});

describe('the version of who can open what', () => {
  it('stays for new rows, and changes with whatever changes who can open a page', async () => {
    const [host, other] = [await page('host'), await page('other')];
    const database = await f.store.createDatabase({pageId: host.id});
    let last = await fetchSummary();
    expect(last.accessVersion).toEqual(expect.any(String));
    const after = async (change: () => Promise<unknown>) => {
      await change();
      const now = await fetchSummary();
      const is = {same: now.accessVersion === last.accessVersion, rows: now.pagesBy!.usual.rows - last.pagesBy!.usual.rows};
      last = now;
      return is;
    };
    let row!: {id: string};
    expect(await after(async () => {row = await f.store.createRow(database.id, {});})).toEqual({same: true, rows: 1});
    expect(await after(() => f.store.updateRow(database.id, row.id, {name: 'Another name'}))).toEqual({same: true, rows: 0});
    // The copy of an open row is as open as any new row there. That of a closed one is closed too.
    for (const [visibility, is] of [['public', {same: true, rows: 1}], ['restricted', {same: false, rows: 0}]] as const) {
      const original = await f.store.createRow(database.id, {});
      await f.store.setPageVisibility(original.id, visibility);
      last = await fetchSummary();
      expect(await after(() => f.store.createRow(database.id, {copyOf: original.id}))).toEqual(is);
    }
    // Even while a new entry makes up for the row that went.
    expect(await after(async () => {
      await f.store.setPageVisibility(row.id, 'public');
      await f.store.createRow(database.id, {});
    })).toEqual({same: false, rows: 0});
    for (const change of [
      () => f.store.setPageVisibility(host.id, 'members'),
      () => f.store.setPageAcl(host.id, {subject: `${ISS}#reader`, level: 'read'}),
      () => f.store.updateInstanceConfig({defaultVisibility: 'public'}),
      () => page('new'),
      () => f.store.movePage(host.id, other.id, [host.id]),
      () => f.store.deletePage(other.id),
    ]) expect([String(change), (await after(change)).same]).toEqual([String(change), false]);
  });
});

it('says everything but the version where a browser has no way to make one', async () => {
  const {accessVersion, ...all} = await accessSummary(f.store);
  expect(accessVersion).toEqual(expect.any(String));
  const {crypto} = globalThis;
  vi.stubGlobal('crypto', {randomUUID: () => crypto.randomUUID()});
  try {
    expect(await accessSummary(f.store)).toEqual(all);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('every instance setting is either in the summary or grants nothing', () => {
  // The compiler asks for a new one here. Settings under other keys have no such list: today only
  // `agentApi` lets something in, and a second one like it would not fail a test.
  const settings: Record<keyof InstanceConfig, 'summary' | 'grants nothing'> = {
    guestAccess: 'summary', ownerSubject: 'summary', trustedIssuers: 'summary', emailAuthority: 'summary',
    defaultVisibility: 'summary', libraryBinding: 'summary', agentEdits: 'summary',
    // These two only narrow whose sign-ins count.
    audience: 'grants nothing', requireAudience: 'grants nothing',
    // Only says what to go back to.
    usualBefore: 'grants nothing',
    // Takes the library off the web.
    webAddressOff: 'grants nothing',
    // Turns people away at the web address who aren't signed in.
    webAddressSignIn: 'grants nothing', webAddressSignInTurn: 'grants nothing',
    // What the library calls itself.
    name: 'grants nothing',
    ledgerAutoExportPath: 'grants nothing', instanceId: 'grants nothing', requireJsonRevision: 'grants nothing',
  };
  expect(Object.values(settings)).toContain('summary');
});
