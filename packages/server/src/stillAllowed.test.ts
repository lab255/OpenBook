/** Somebody loses their rights while their request waits. It is refused, as it would be if they
 *  asked now, and nothing of it is stored. */
import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {emptyPageSnapshot, mintIdentityKeypair, signIdentity, type Member, type Principal, type StoredPage} from '@book.dev/sdk';
import {ACCESS_TREE_LOCK} from './accessTree';
import {AGENT_API_SETTING_KEY, generateAgentToken} from './agentTokens';
import {createApp} from './app';
import {PgliteDb} from './db';
import type {Db} from './dbCore';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';
import {PageStore} from './store';

const issuer = 'https://account.book.pub';
const subjectOf = (sub: string) => `${issuer}#${sub}`;
const owner: Principal = {kind: 'user', subject: subjectOf('owner'), issuer, name: 'owner', verifiedVia: 'jws'};

/** What another person does while the next request waits at the statement named. */
let meanwhile: {at: (sql: string, params?: unknown[]) => boolean; change: (tx: Db) => Promise<unknown>} | null = null;
const waiting = (db: Db): Db => ({
  query: async (sql, params) => {
    if (meanwhile?.at(sql, params)) {
      const {change} = meanwhile;
      meanwhile = null;
      await change(db);
    }
    return db.query(sql, params);
  },
  begin: (fn, options) => db.begin((tx) => fn(waiting(tx)), options),
  close: () => db.close(),
});
const turn = (sql: string, params?: unknown[]) => sql.includes('pg_advisory_xact_lock') && params?.[0] === ACCESS_TREE_LOCK;
const members = (sql: string) => sql.includes('FROM members ORDER BY id FOR UPDATE');
const settings = (sql: string) => sql.includes('FROM settings') && sql.includes('FOR UPDATE');
const table = (sql: string) => sql.includes('FROM databases WHERE id = $1 FOR UPDATE');

let db: PgliteDb;
let store: PageStore;
let app: ReturnType<typeof createApp>;
let tables: string;
const tokens: Record<string, string> = {};
const headers: Record<string, Record<string, string>> = {};
const keys = mintIdentityKeypair('k1');
beforeAll(async () => {
  db = await PgliteDb.create('memory://');
  await new PageStore(db).migrate();
  tables = (await db.query<{name: string}>('SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = \'public\' AND tablename <> \'_migrations\'')).map(({name}) => name).join(', ');
}, 60_000);
beforeEach(async () => {
  meanwhile = null;
  await db.query(`TRUNCATE ${tables} CASCADE`);
  store = new PageStore(waiting(db));
  const {publicJwk, privateKey} = await keys;
  await store.updateInstanceConfig({ownerSubject: owner.subject, emailAuthority: issuer, agentEdits: 'direct'});
  const now = Math.floor(Date.now() / 1000);
  for (const sub of ['owner', 'bo']) {
    headers[sub] = {[IDENTITY_HEADER]: await signIdentity(privateKey, {iss: issuer, sub, name: sub, iat: now - 30, exp: now + 3600, jti: randomUUID()}, publicJwk.kid)};
  }
  await store.ensureInstanceId();
  await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true});
  for (const sub of ['owner', 'bo']) {
    const {token, hash, preview} = generateAgentToken();
    ({id: tokens[sub]} = await store.createAgentToken({name: sub, tokenHash: hash, preview, subject: subjectOf(sub), issuer, scope: 'write', createdBy: 'test', expiresAt: null}));
    headers[`${sub}'s agent`] = {Authorization: `Bearer ${token}`};
  }
  app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store, accountKeys({keys: [publicJwk]}))});
}, 60_000);
afterAll(() => db.close());

const send = async (who: string, method: string, path: string, body?: unknown) => {
  const response = await app.request(path, {
    method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers[who]}, ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  });
  const text = await response.text();
  return {status: response.status, text};
};
const page = async (name: string, parentId?: string) => (await store.upsertPage({name, data: emptyPageSnapshot(), ...(parentId ? {parentId} : {})})).id;
const share = (id: string, sub: string, level: 'read' | 'write') => store.setPageAcl(id, {subject: subjectOf(sub), level}, owner);
/** All that such a request could change. */
const stored = async () => ({
  pages: await db.query('SELECT id, name, parent_id, position, visibility, visibility_under, own_access, listed, deleted_at, properties FROM pages ORDER BY id'),
  acl: await db.query('SELECT page_id, subject, email, level, under FROM page_acl ORDER BY page_id, subject, email'),
  members: await db.query('SELECT id, subject, email, role, status FROM members ORDER BY id'),
  settings: await db.query('SELECT key, value FROM settings WHERE key = \'instance\''),
  forms: await db.query('SELECT database_id, view_id, capability_hash FROM database_form_capabilities'),
});

interface Library {x: string; under: string; other: string; database: string; rows: string[]; cy: string; bo: string}
/** Bo may change X, or manages the library as well. */
const library = async (role?: 'admin'): Promise<Library> => {
  const x = await page('X');
  const [under, other, elsewhere] = [await page('Under', x), await page('Other'), await page('Elsewhere')];
  const {id: database} = await store.createDatabase({pageId: x, name: 'Table', schema: {properties: [
    {id: 'before', name: 'Before', type: 'dependency', syncedPropertyId: 'after'},
    {id: 'after', name: 'After', type: 'dependency', syncedPropertyId: 'before'},
  ], views: [{id: 'form', name: 'Form', type: 'form'}]}} as never);
  const rows = [(await store.createRow(database, {name: 'One'})).id, (await store.createRow(database, {name: 'Two'})).id];
  await store.setPageVisibility(x, 'restricted');
  await store.setPageAcl(x, {subject: subjectOf('bo'), level: 'write', under: true}, owner);
  await share(other, 'bo', 'read');
  await share(x, 'cy', 'read');
  const cy = await store.addMember({subject: subjectOf('cy'), role: 'viewer', status: 'active'});
  const bo: Member | null = role ? await store.addMember({subject: subjectOf('bo'), role, status: 'active'}) : null;
  return {x, under, other: elsewhere, database, rows, cy: cy.id, bo: bo?.id ?? ''};
};

type Request = (one: Library) => [method: string, path: string, body?: unknown];
const ON_PAGE: Array<[says: string, request: Request, at?: typeof turn]> = [
  ['adds an email address', ({x}) => ['POST', `/api/pages/${x}/acl`, {invitee: 'bo2@example.com', level: 'write'}]],
  ['adds an account to the page and those under it', ({x}) => ['POST', `/api/pages/${x}/acl`, {invitee: subjectOf('dee'), under: true}]],
  ['removes somebody', ({x}) => ['DELETE', `/api/pages/${x}/acl?subject=${encodeURIComponent(subjectOf('cy'))}`]],
  ['opens the page', ({x}) => ['PUT', `/api/pages/${x}/visibility`, {visibility: 'public'}]],
  ['opens the pages under it as well', ({x}) => ['PUT', `/api/pages/${x}/visibility`, {visibility: 'members', under: true}]],
  ['shares the pages under it with everybody added', ({x}) => ['PUT', `/api/pages/${x}/visibility`, {underForAll: true}]],
  ['makes the page separate', ({x}) => ['PUT', `/api/pages/${x}/visibility`, {ownAccess: true}]],
  ['stops sharing the page', ({x}) => ['POST', `/api/pages/${x}/sharing/stop`, {}]],
  ['leaves the page out of lists', ({x}) => ['PUT', `/api/pages/${x}/visibility`, {listed: false}]],
  ['moves the page', ({x, other}) => ['PUT', `/api/pages/${x}/move`, {parentId: other, orderedIds: [x]}]],
  ['adds a row that stays closed', ({database}) => ['POST', `/api/databases/${database}/rows`, {name: 'New', restrictIfPublic: true}]],
  ['copies a row', ({x, database}) => ['POST', `/api/databases/${database}/rows`, {name: 'Copy', copyOf: x}]],
  ['links two rows', ({database, rows: [one, two]}) => ['POST', `/api/databases/${database}/rows/${one}/links`, {propertyId: 'before', add: [two]}]],
  ['publishes a form', ({database}) => ['POST', `/api/databases/${database}/views/form/capability`], table],
];

describe('somebody who may change a page', () => {
  for (const [says, request, at = turn] of ON_PAGE) {
    it(`${says}, and still may`, async () => {
      const one = await library();
      let asked = false;
      const before = await stored();
      meanwhile = {at, change: async () => {asked = true;}};
      const {status, text} = await send('bo', ...request(one));
      expect([200, 201, 204], text).toContain(status);
      expect(asked).toBe(true);
      expect(await stored()).not.toEqual(before);
    });
    for (const [now, change, refusal] of [
      ['is removed', 'DELETE FROM page_acl WHERE page_id = $1 AND subject = $2', {status: 404, text: 'page not found'}],
      ['may only read it', 'UPDATE page_acl SET level = \'read\', under = \'read\' WHERE page_id = $1 AND subject = $2', {status: 403, text: 'you do not have write access to this page'}],
    ] as const) it(`${says}, and ${now} while that waits`, async () => {
      const one = await library();
      const before = await stored();
      meanwhile = {at, change: (tx) => tx.query(change, [one.x, subjectOf('bo')])};
      const {status, text} = await send('bo', ...request(one));
      expect(meanwhile).toBeNull();
      expect(status).toBe(refusal.status);
      expect(text).toContain(refusal.text);
      expect(await stored()).toEqual(before);
      // The answer is the one that they get from now on.
      await db.query(change, [one.x, subjectOf('bo')]);
      expect(await send('bo', ...request(one))).toEqual({status, text});
    });
  }

  it('their agent moves the page', async () => {
    const one = await library();
    await store.setPageVisibility(one.other, 'public');
    const before = await stored();
    meanwhile = {at: turn, change: (tx) => tx.query('DELETE FROM page_acl WHERE subject = $1', [subjectOf('bo')])};
    expect((await send('bo\'s agent', 'PUT', `/api/pages/${one.x}/move`, {parentId: one.other, orderedIds: [one.x]})).status).toBe(404);
    expect(meanwhile).toBeNull();
    expect(await stored()).toEqual(before);
  });

  it('refuses the same with a key for trying again', async () => {
    const one = await library();
    const before = await stored();
    meanwhile = {at: turn, change: (tx) => tx.query('DELETE FROM page_acl WHERE subject = $1', [subjectOf('bo')])};
    headers.bo['Idempotency-Key'] = randomUUID();
    expect((await send('bo', 'PUT', `/api/pages/${one.x}/visibility`, {visibility: 'public'})).status).toBe(404);
    expect(await stored()).toEqual(before);
  });
});

const ON_LIBRARY: Array<[says: string, request: Request, at: typeof turn]> = [
  ['adds a member', () => ['POST', '/api/members', {invitee: 'bo2@example.com', role: 'admin'}], members],
  ['changes a member', ({cy}) => ['PATCH', `/api/members/${cy}`, {role: 'admin'}], members],
  ['keeps their own role', ({bo}) => ['PATCH', `/api/members/${bo}`, {role: 'admin', status: 'active'}], members],
  ['removes a member', ({cy}) => ['DELETE', `/api/members/${cy}`], members],
  ['copies a page', ({x}) => ['POST', '/api/pages', {name: 'Copy', data: emptyPageSnapshot(), copyOf: x}], turn],
  ['adds a page that stays separate', ({x}) => ['POST', '/api/pages', {name: 'New', data: emptyPageSnapshot(), parentId: x, ownAccess: true}], turn],
  ['imports a library', () => ['POST', '/api/import', {mode: 'copy', pages: [{...imported}], databases: []}], turn],
];
const imported = {id: randomUUID(), name: 'Imported', data: emptyPageSnapshot(), databaseId: null, parentId: null, properties: {}, position: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z'};

describe('an agent', () => {
  const suggests = (id: string) => db.query('UPDATE pages SET agent_edits = \'suggest\' WHERE id = $1', [id]);
  const order = (sql: string) => sql.includes('FROM members WHERE subject = $1');
  const ON_TOKEN: Array<[says: string, request: Request, at: typeof turn, before?: (one: Library) => Promise<unknown>]> = [
    ['moves a page', ({x, other}) => ['PUT', `/api/pages/${x}/move`, {parentId: other, orderedIds: [x]}], turn],
    ['changes the order of pages', ({x, other}) => ['PUT', `/api/pages/${x}/move`, {parentId: null, orderedIds: [other, x]}], order],
    ['adds a page under one whose changes are reviewed', ({x}) => ['POST', '/api/pages', {name: 'New', data: emptyPageSnapshot(), parentId: x}], turn, ({x}) => suggests(x)],
    ['adds a row to a table whose changes are reviewed', ({database}) => ['POST', `/api/databases/${database}/rows`, {name: 'New'}], turn, ({x}) => suggests(x)],
    ['copies a page', ({x}) => ['POST', '/api/pages', {name: 'Copy', data: emptyPageSnapshot(), copyOf: x}], turn],
    ['links two rows', ({database, rows: [one, two]}) => ['POST', `/api/databases/${database}/rows/${one}/links`, {propertyId: 'before', add: [two]}], turn],
  ];
  const live = async () => ({...await stored(), settings: null});
  for (const [says, request, at, first] of ON_TOKEN) {
    it(`${says}`, async () => {
      const one = await library();
      await first?.(one);
      const before = await live();
      meanwhile = {at, change: async () => {}};
      const {status, text} = await send('owner\'s agent', ...request(one));
      expect([200, 201], text).toContain(status);
      expect(meanwhile).toBeNull();
      expect(await live()).not.toEqual(before);
    });
    for (const [now, change] of [
      ['its key is taken back', 'UPDATE agent_tokens SET revoked_at = now() WHERE id = $1'],
      ['its key runs out', 'UPDATE agent_tokens SET expires_at = clock_timestamp() WHERE id = $1'],
      ['its key may only read', 'UPDATE agent_tokens SET scope = \'read\' WHERE id = $1'],
      ['agents are turned off', `UPDATE settings SET value = '{"enabled": false}'::jsonb WHERE key = '${AGENT_API_SETTING_KEY}' AND $1::text IS NOT NULL`],
    ] as const) it(`${says}, and ${now} while that waits`, async () => {
      const one = await library();
      await first?.(one);
      const before = await live();
      meanwhile = {at, change: (tx) => tx.query(change, [tokens.owner])};
      expect(await send('owner\'s agent', ...request(one))).toMatchObject({status: 401});
      expect(meanwhile).toBeNull();
      expect(await live()).toEqual(before);
    });
  }
});

it('takes the answers to a form from people who can\'t write there', async () => {
  const {x, database} = await library();
  await store.setPageVisibility(x, 'public');
  const row = await store.createRow(database, {name: 'Answer'}, {kind: 'guest', subject: 'guest', name: 'Guest', verifiedVia: 'guest'} as Principal,
    {idempotency: {scope: 'form', key: 'one'}});
  expect(row).toMatchObject({created: true});
});

describe('an admin', () => {
  for (const [says, request, at] of ON_LIBRARY) {
    it(`${says}, and still may`, async () => {
      const one = await library('admin');
      let asked = false;
      meanwhile = {at, change: async () => {asked = true;}};
      const {status, text} = await send('bo', ...request(one));
      expect([200, 201, 204], text).toContain(status);
      expect(asked).toBe(true);
    });
    it(`${says}, and is no admin any more when it is their turn`, async () => {
      const one = await library('admin');
      const before = await stored();
      meanwhile = {at, change: (tx) => tx.query('UPDATE members SET role = \'viewer\' WHERE id = $1', [one.bo])};
      expect((await send('bo', ...request(one))).status).toBe(403);
      expect(meanwhile).toBeNull();
      expect(await stored()).toEqual(before);
    });
  }
});

it('lets only the owner of that moment change the library\'s settings', async () => {
  await library();
  const change = (tx: Db) => tx.query('UPDATE settings SET value = jsonb_set(value, \'{ownerSubject}\', to_jsonb($1::text)) WHERE key = \'instance\'', [subjectOf('dee')]);
  const before = await stored();
  meanwhile = {at: settings, change};
  expect((await send('owner', 'PUT', '/api/instance', {defaultVisibility: 'public'})).status).toBe(403);
  expect(meanwhile).toBeNull();
  expect(await stored()).toEqual(before);
  expect((await send('owner', 'PUT', '/api/instance', {defaultVisibility: 'public'})).status).toBe(200);
});

it('asks nobody about changes that the library makes itself', async () => {
  const {x} = await library();
  const added: StoredPage | null = await store.getPage(x);
  await store.setPageAcl(x, {email: 'dee@example.com', level: 'read'});
  await store.setPageVisibility(x, 'members');
  expect(await store.removePageAcl(x, {email: 'dee@example.com'})).toBe(true);
  expect(added?.id).toBe(x);
});
