/**
 * Search ranks only pages the person may open.
 */
import {rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {buildBeancountMiniBook, gatherLedgerExportSection, guestPrincipal, mintIdentityKeypair, type IdentityKeypair, signIdentity, type AiProvider, type GuestAccess, type InstanceConfig, type PageSnapshot, type PageVisibility, type Principal} from '@book.dev/sdk';
import {AGENT_API_SETTING_KEY, generateAgentToken} from './agentTokens';
import {AgentRunner} from './ai/agent';
import type {AiEngine} from './ai/providers';
import {INDEXABLE_PAGES_SQL} from './ai/search';
import {AiService} from './ai/service';
import {createApp} from './app';
import {PgliteDb} from './db';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';
import {LocalDataClient} from './localClient';
import {seedLedgerFromFixture} from './ledgerFixtureSeed';
import {PageStore} from './store';

const issuer = 'https://account.book.pub';
const subjectOf = (sub: string) => `${issuer}#${sub}`;
const dir = join(tmpdir(), `openbook-search-${randomUUID()}`);
let db: PgliteDb;
let store: PageStore;
let ai: AiService;
let app: ReturnType<typeof createApp>;
let keys: IdentityKeypair;
const headers: Record<string, Record<string, string>> = {guest: {}};

const text = (...paragraphs: string[]): PageSnapshot => ({
  editorjs: {blocks: paragraphs.map((words, at) => ({id: `b${at}`, type: 'paragraph', data: {text: words}}))}, values: [], names: [],
});
const page = async (name: string, visibility: PageVisibility, ...paragraphs: string[]) => {
  const {id} = await store.upsertPage({name, data: text(...paragraphs)});
  await store.setPageVisibility(id, visibility);
  return id;
};

beforeAll(async () => {
  db = await PgliteDb.create(dir);
  store = new PageStore(db);
  await store.migrate();
  keys = await mintIdentityKeypair('k1');
  await store.updateInstanceConfig({ownerSubject: subjectOf('owner'), emailAuthority: issuer});
  await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true});
  await store.addMember({subject: subjectOf('member'), role: 'viewer', status: 'active'});
  await store.addMember({subject: subjectOf('admin'), role: 'admin', status: 'active'});
  const now = Math.floor(Date.now() / 1000);
  for (const sub of ['owner', 'member', 'stranger']) {
    headers[sub] = {[IDENTITY_HEADER]: await signIdentity(keys.privateKey, {iss: issuer, sub, name: sub, iat: now - 30, exp: now + 3600, jti: randomUUID()}, keys.publicJwk.kid)};
  }
  const {token, hash, preview} = generateAgentToken();
  await store.createAgentToken({name: 'Reader', tokenHash: hash, preview, subject: subjectOf('stranger'), issuer, scope: 'read', createdBy: 'test', expiresAt: null});
  headers.agent = {Authorization: `Bearer ${token}`};
  ai = new AiService(db, join(dir, 'models'));
  app = newApp();

  await page('Garden', 'public', 'Tomatoes need water in the morning.', 'Water the beans too, and pick the tomatoes.');
  await page('Recipes', 'public', 'Tomatoes, garlic and basil on toast.');
  await page('Beans', 'public', 'Soak them overnight in water.');
  await page('Journal', 'authenticated', 'A quiet morning with coffee.');
  await page('Rota', 'members', 'Water on Mondays, coffee on Fridays.');
}, 60_000);
afterAll(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

/** A new one also starts its rate limits again. */
const newApp = () => createApp(store, ai, new PageHub(), {identity: new IdentityService(store, accountKeys({keys: [keys.publicJwk]}))});

const request = async (who: string, path: string, body?: unknown) => {
  const response = await app.request(path, {
    method: body ? 'POST' : 'GET',
    headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers[who]},
    ...(body ? {body: JSON.stringify(body)} : {}),
  });
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
};

/** What the assistant's own search shows it. */
const assistant = async (principal: Principal, query: string) => {
  const engine: AiEngine = {
    kind: 'mock',
    ensureReady: async () => {},
    generate: async (prompt, options) => {
      const out = JSON.stringify(prompt.includes('TOOL RESULT') ? {final: 'ok'} : {tool: 'search_notes', args: {query}});
      options.onToken(out);
      return out;
    },
    dispose: async () => {},
  };
  const scripted = Object.assign(Object.create(ai) as AiService, {engineForRequest: async () => ({engine, transient: false})});
  let shown = '';
  await new AgentRunner(scripted, store, {principal, thinking: false}).run([{role: 'user', content: 'go'}], (event) => {
    if (event.type === 'tool_result') shown = event.result;
  });
  return shown;
};
const person = (sub: string, more: Partial<Principal> = {}): Principal => ({kind: 'user', subject: subjectOf(sub), issuer, name: sub, verifiedVia: 'jws', ...more});

// The last is only on pages that nobody here may open.
const QUERIES = ['water', 'tomatoes in the morning', 'coffee', 'garlic basil', 'the', 'submarine'];
const PEOPLE = ['guest', 'member', 'stranger', 'agent'];

const answers = async (provider: AiProvider, guestAccess: GuestAccess = 'write') => {
  await ai.setConfig({provider, providers: {}});
  await store.updateInstanceConfig({guestAccess});
  app = newApp();
  const all: Record<string, string> = {};
  // Guests who may only read can't search; everybody who is signed in still can.
  for (const who of PEOPLE.filter((name) => name !== 'guest' || guestAccess === 'write')) {
    for (const query of QUERIES) {
      for (const limit of [1, 3, 25]) all[`${who}: ${query} (${limit})`] = await request(who, '/api/ai/search', {query, limit});
    }
    if (who === 'member' || who === 'stranger') all[`${who}: status`] = await request(who, '/api/ai/status');
  }
  for (const [who, principal] of [['guest', guestPrincipal()], ['member', person('member')], ['agent', person('stranger', {verifiedVia: 'pat'})]] as const) {
    for (const query of QUERIES) all[`the assistant of ${who}: ${query}`] = await assistant(principal, query);
  }
  return all;
};

describe('search', () => {
  it('depends only on the pages the person may open', async () => {
    const everyAnswer = async () => ({
      off: await answers('off'), mock: await answers('mock'), readOnly: await answers('off', 'read'), readOnlyMock: await answers('mock', 'read'),
    });
    const before = await everyAnswer();
    // Each kind of search found something, or the rest would say little.
    expect(JSON.parse(before.off['guest: water (25)'])).toMatchObject({mode: 'lexical', results: [{title: 'Beans'}, {title: 'Garden'}]});
    expect(JSON.parse(before.mock['member: coffee (25)'])).toMatchObject({mode: 'hybrid'});
    expect(before.mock['the assistant of guest: garlic basil']).toContain('Recipes');
    expect(JSON.parse(before.mock['guest: submarine (25)'])).toEqual({results: [], mode: 'lexical'});
    const stranger = JSON.parse(before.readOnly['stranger: tomatoes in the morning (25)']).results as Array<{title: string; score: number}>;
    expect(stranger.map(({title}) => title)).toEqual(['Garden', 'Journal', 'Beans', 'Recipes']);
    expect(stranger.every(({score}) => score > 0)).toBe(true);
    expect(JSON.parse(before.readOnlyMock['stranger: coffee (25)'])).toMatchObject({mode: 'hybrid', results: [{title: 'Journal'}]});

    for (let n = 0; n < 40; n += 1) {
      await page('Water tomatoes', 'restricted', 'Water water tomatoes coffee garlic basil submarine.', 'The submarine in the morning.');
    }
    await page('Long', 'restricted', 'Something else entirely, and more of it. '.repeat(400));
    const unlisted = await page('Unlisted submarine', 'public', 'Water and coffee.');
    await store.setPageVisibility(unlisted, {listed: false});
    const host = await store.upsertPage({name: 'Fleet', data: text()});
    await store.setPageVisibility(host.id, 'restricted');
    const database = await store.createDatabase({name: 'Fleet', pageId: host.id, schema: {properties: [], views: []}});
    await store.createRow(database.id, {name: 'Submarine water', properties: {}});

    ai.invalidateIndex(); // as a save through the server does
    // The owner does find them.
    expect(JSON.parse(await request('owner', '/api/ai/search', {query: 'submarine', limit: 25})).results).toHaveLength(25);

    // Same pages, scores and order.
    expect(await everyAnswer()).toEqual(before);
  }, 240_000);

  it('uses the pages that listing gives, for everyone and every setting', async () => {
    const shared = await page('Shared', 'restricted', 'For two people.');
    await store.setPageAcl(shared, {subject: subjectOf('stranger'), level: 'read'});
    await store.setPageAcl(shared, {email: 'Kim@Example.com', issuer, level: 'write'});
    const hiddenShare = await page('Shared and unlisted', 'restricted', 'For one.');
    await store.setPageVisibility(hiddenShare, {listed: false});
    await store.setPageAcl(hiddenShare, {subject: subjectOf('stranger'), level: 'write'});
    for (const visibility of ['public', 'inherit', 'restricted'] as const) {
      const host = await page(`Table ${visibility}`, visibility);
      const database = await store.createDatabase({name: 'Rows', pageId: host, schema: {properties: [], views: []}});
      await store.createRow(database.id, {name: 'Follows', properties: {}});
      const own = await store.createRow(database.id, {name: 'Its own', properties: {}});
      await store.setPageVisibility(own.id, 'authenticated');
    }
    await store.deletePage(await page('Gone', 'public', 'Water.'));
    // A section that is shared with the pages under it, one of them with a table.
    for (const visibility of ['public', 'inherit', 'restricted'] as const) {
      const top = await page(`Section ${visibility}`, visibility);
      const under = async (name: string, parentId: string) => (await store.upsertPage({name, parentId, data: text('Water.')})).id;
      const chapter = await under('Chapter', top);
      await under('In it', await under('Part', chapter));
      const members = await under('For members', chapter);
      await store.setPageVisibility(members, 'members');
      await under('Under those', members);
      const [closed, apart, hidden] = [await under('Closed', chapter), await under('Apart', chapter), await under('Not listed', chapter)];
      await store.setPageVisibility(closed, 'restricted');
      await under('In the closed one', closed);
      const tableId = (await store.createDatabase({name: 'Rows', pageId: await under('Table', chapter), schema: {properties: [], views: []}})).id;
      await store.createRow(tableId, {name: 'Follows', properties: {}});
      await store.setPageVisibility(hidden, {listed: false});
      if (visibility !== 'inherit') await store.setPageVisibility(top, {visibility, under: true});
      await store.setPageAcl(top, {subject: subjectOf('stranger'), level: 'read', under: true});
      await store.setPageAcl(top, {email: 'kim@example.com', issuer, level: 'write', under: true});
      await store.setPageVisibility(apart, {ownAccess: true});
      await under('In the separate one', apart);
    }

    const people = [
      guestPrincipal(), person('owner'), person('owner', {verifiedVia: 'pat'}), person('admin'), person('admin', {verifiedVia: 'pat'}), person('member'),
      person('stranger'), person('stranger', {verifiedVia: 'pat'}), person('kim', {email: 'kim@example.com'}),
      person('kim', {email: 'kim@example.com', issuer: 'https://other.example'}), person('kim', {email: 'kim@example.com', verifiedVia: 'unverified'}),
      person('mac', {verifiedVia: 'local'}),
    ];
    const live = await db.query<{id: string}>('SELECT id FROM pages WHERE deleted_at IS NULL');
    const settings = await store.getInstanceConfig();
    const sizes = new Set<number>();
    for (const patch of [{}, {guestAccess: 'off'}, {defaultVisibility: 'public'}, {defaultVisibility: 'restricted'}, {ownerSubject: undefined}, {ownerSubject: undefined, guestAccess: 'off'}] as Partial<InstanceConfig>[]) {
      for (const principal of people) {
        const base = await store.accessBase(principal, {...settings, ...patch});
        const pages = await store.listablePageIds(principal, base);
        const listed: string[] = [];
        for (const {id} of live) if (await store.canListPage(principal, id, base)) listed.push(id);
        expect([...(pages ?? live.map(({id}) => id))].sort(), JSON.stringify([principal, patch])).toEqual(listed.sort());
        sizes.add(listed.length);
      }
    }
    expect(sizes.size).toBeGreaterThan(6);
  }, 120_000);
});

describe('a search while pages change', () => {
  /** What happens around each reading of the pages for the index. */
  let around: {before?: () => Promise<unknown>; after?: () => Promise<unknown>};
  let reads: number;

  beforeEach(async () => {
    await ai.setConfig({provider: 'off', providers: {}});
    await store.updateInstanceConfig({guestAccess: 'write'});
    around = {};
    reads = 0;
    const query = db.query.bind(db);
    vi.spyOn(db, 'query').mockImplementation(async (sql, params) => {
      if (sql !== INDEXABLE_PAGES_SQL) return query(sql, params);
      reads += 1;
      const {before, after} = around;
      around = {};
      await before?.();
      const rows = await query(sql, params);
      await after?.();
      return rows as never;
    });
    ai.invalidateIndex();
  });
  afterEach(() => vi.restoreAllMocks());

  /** As the server does with a save. */
  const save = async (id: string, words: string) => {
    await store.upsertPage({id, name: 'Notice', data: text(words)});
    ai.invalidateIndex();
  };
  const found = async (who: string, query: string): Promise<string[]> =>
    (JSON.parse(await request(who, '/api/ai/search', {query, limit: 25})).results as Array<{pageId: string}>).map(({pageId}) => pageId);

  it('leaves out a page that is closed while the index is built', async () => {
    const id = await page('Notice', 'public', 'Quokka.');
    around.before = async () => {
      await store.setPageVisibility(id, 'restricted');
      await save(id, 'Quokka and wombat.');
    };
    expect(await found('guest', 'quokka wombat')).toEqual([]);
    expect(await found('owner', 'wombat')).toEqual([id]);
  });

  it('leaves out a page that is opened while the index is built, until its text is read again', async () => {
    const id = await page('Notice', 'restricted', 'Numbat.');
    around.after = async () => {
      await save(id, 'Bilby.');
      await store.setPageVisibility(id, 'public');
    };
    expect(await found('guest', 'numbat')).toEqual([]);
    expect(await found('guest', 'numbat')).toEqual([]);
    expect(await found('guest', 'bilby')).toEqual([id]);
  });

  it('leaves out a page that is closed during the model call', async () => {
    const [stays, closes] = [await page('One', 'public', 'Echidna.'), await page('Two', 'public', 'Echidna.')];
    for (const fails of [false, true]) {
      await store.setPageVisibility(closes, 'public');
      await ai.setConfig({provider: 'mock', providers: {}});
      const {engine} = ai as unknown as {engine: Required<Pick<AiEngine, 'embed'>>};
      const embed = engine.embed.bind(engine);
      engine.embed = async (texts, signal) => {
        await store.setPageVisibility(closes, 'restricted');
        if (fails) throw new Error('no model');
        return embed(texts, signal);
      };
      expect(await found('guest', 'echidna')).toEqual([stays]);
      await ai.setConfig({provider: 'mock', providers: {}});
      expect((await found('owner', 'echidna')).sort()).toEqual([stays, closes].sort());
    }
  });

  it('builds the index once for everybody who waits', async () => {
    const id = await page('Notice', 'public', 'Potoroo.');
    ai.invalidateIndex();
    expect(await Promise.all(Array.from({length: 10}, () => found('guest', 'potoroo')))).toEqual(Array(10).fill([id]));
    expect(reads).toBe(1);
    await found('guest', 'potoroo');
    expect(reads).toBe(1);
  });

  it('builds again for a search that comes after a change', async () => {
    const id = await page('Notice', 'public', 'Dugong.');
    let later: Promise<string[]> | undefined;
    around.after = async () => {
      await save(id, 'Bandicoot.');
      later = found('guest', 'dugong');
      await vi.waitFor(() => expect(reads).toBe(2));
    };
    await found('guest', 'dugong');
    expect(await later).toEqual([]);
    expect(await found('guest', 'bandicoot')).toEqual([id]);
    expect(reads).toBe(2);
  });

  it('builds again after a failed build', async () => {
    around.before = async () => {throw new Error('no database');};
    await expect(ai.ensureIndex()).rejects.toThrow('no database');
    expect((await ai.ensureIndex()).docs.length).toBeGreaterThan(0);
  });

  it('reads the pages again after an import and after a page comes back from the trash', async () => {
    const id = await page('Notice', 'public', 'Kookaburra.');
    const send = (method: string, path: string, body?: unknown) => app.request(path, {
      method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers.owner}, ...(body ? {body: JSON.stringify(body)} : {}),
    });
    ai.invalidateIndex();
    expect(await found('owner', 'kookaburra')).toEqual([id]);

    const backup = await store.exportAll();
    const notice = backup.pages.find((one) => one.id === id)!;
    const bundle = {mode: 'overwrite', pages: [{...notice, data: text('Lorikeet.')}], databases: []};
    expect((await send('POST', '/api/import', bundle)).status).toBe(200);
    expect(await found('owner', 'lorikeet')).toEqual([id]);
    expect(await found('owner', 'kookaburra')).toEqual([]);

    expect((await send('DELETE', `/api/pages/${id}`)).status).toBe(204);
    expect(await found('owner', 'lorikeet')).toEqual([]);
    expect((await send('POST', `/api/pages/${id}/restore`)).status).toBe(200);
    expect(await found('owner', 'lorikeet')).toEqual([id]);
  });

  it('reads the entries again after a ledger is restored into one that is set up but empty', async () => {
    const source = new PageStore(await PgliteDb.create('memory://'));
    await source.migrate();
    await seedLedgerFromFixture(source, buildBeancountMiniBook());
    const section = await gatherLedgerExportSection(new LocalDataClient(source, new PageHub()));
    const {name} = (await source.ledger.listAccounts())[0];
    await store.ledger.ensureSetup();
    ai.invalidateIndex();
    const before = (await ai.ensureIndex()).docs.length;
    const response = await app.request('/api/ledger/restore-section', {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers.owner}, body: JSON.stringify(section),
    });
    expect(response.status).toBe(200);
    const {docs} = await ai.ensureIndex();
    expect(docs.length).toBeGreaterThan(before);
    expect(docs.some((doc) => JSON.stringify(doc).includes(name))).toBe(true);
  });

  it('reads a row again when it changes', async () => {
    const host = await page('Animals', 'public');
    const database = await store.createDatabase({name: 'Animals', pageId: host, schema: {properties: [], views: []}});
    const row = await store.createRow(database.id, {name: 'Glider', properties: {}});
    await store.setPageVisibility(row.id, 'restricted');
    ai.invalidateIndex();
    expect(await found('owner', 'glider')).toEqual([row.id]);
    const response = await app.request(`/api/databases/${database.id}/rows/${row.id}`, {
      method: 'PATCH', headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers.owner}, body: JSON.stringify({name: 'Possum'}),
    });
    expect(response.status).toBe(200);
    await store.setPageVisibility(row.id, 'public');
    expect(await found('guest', 'glider')).toEqual([]);
    expect(await found('guest', 'possum')).toEqual([row.id]);
  });
});
