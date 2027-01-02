/** Sharing a page together with the pages under it: over HTTP, and in a backup. */
import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  emptyPageSnapshot, guestPrincipal, mintIdentityKeypair, signIdentity,
  type PageMoveAccess, type PageSharing, type PageVisibility, type PageVisibilitySettings, type PageVisibilityUpdate, type Principal, type StoredPage,
} from '@book.dev/sdk';
import {accessWithin, idsWithin, readAccessNodes} from './accessTree';
import {AGENT_API_SETTING_KEY, generateAgentToken} from './agentTokens';
import {createApp} from './app';
import {PgliteDb} from './db';
import type {Db} from './dbCore';
import {PageHub} from './hub';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';
import {foldAccess} from './pageAccess';
import {PageStore} from './store';

const issuer = 'https://account.book.pub';
const subjectOf = (sub: string) => `${issuer}#${sub}`;
const PEOPLE = ['owner', 'ann', 'bo', 'cy', 'stranger'];
const principal = (sub: string): Principal =>
  sub === 'guest' ? guestPrincipal() : {kind: 'user', subject: subjectOf(sub), issuer, name: sub, verifiedVia: 'jws'};

let db: PgliteDb;
let store: PageStore;
let app: ReturnType<typeof createApp>;
const headers: Record<string, Record<string, string>> = {guest: {}};
const keys = mintIdentityKeypair('k1');

// One database for all of them, emptied before each: to start one takes longer than most tests.
let tables: string;
beforeAll(async () => {
  db = await PgliteDb.create('memory://');
  await new PageStore(db).migrate();
  tables = (await db.query<{name: string}>('SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = \'public\' AND tablename <> \'_migrations\'')).map(({name}) => name).join(', ');
}, 60_000);
beforeEach(async () => {
  await db.query(`TRUNCATE ${tables} CASCADE`);
  store = new PageStore(db);
  const {publicJwk, privateKey} = await keys;
  await store.updateInstanceConfig({ownerSubject: subjectOf('owner'), emailAuthority: issuer});
  const now = Math.floor(Date.now() / 1000);
  for (const sub of PEOPLE) {
    headers[sub] = {[IDENTITY_HEADER]: await signIdentity(privateKey, {iss: issuer, sub, name: sub, iat: now - 30, exp: now + 3600, jti: randomUUID()}, publicJwk.kid)};
  }
  await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true});
  for (const sub of ['owner', 'bo']) {
    const {token, hash, preview} = generateAgentToken();
    await store.createAgentToken({name: sub, tokenHash: hash, preview, subject: subjectOf(sub), issuer, scope: 'write', createdBy: 'test', expiresAt: null});
    headers[`${sub}'s agent`] = {Authorization: `Bearer ${token}`};
  }
  app = createApp(store, undefined, new PageHub(), {identity: new IdentityService(store, accountKeys({keys: [publicJwk]}))});
}, 60_000);
afterAll(() => store.close());

const send = async <T = unknown>(who: string, method: string, path: string, body?: unknown): Promise<{status: number; body: T}> => {
  const response = await app.request(path, {
    method, headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...headers[who]}, ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  });
  const text = await response.text();
  return {status: response.status, body: (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text) as T};
};
const page = async (name: string, parentId: string | null = null, visibility?: PageVisibility): Promise<string> => {
  const {id} = await store.upsertPage({name, data: emptyPageSnapshot(), ...(parentId ? {parentId} : {})});
  if (visibility) await store.setPageVisibility(id, visibility);
  return id;
};
const table = async (pageId: string) => (await store.createDatabase({pageId, name: 'Table', schema: {properties: [], views: []}})).id;
const row = async (databaseId: string, name: string) => (await store.createRow(databaseId, {name})).id;
const share = (pageId: string, sub: string, over: {level?: 'read' | 'write'; under?: boolean} = {under: true}, by?: Principal) =>
  store.setPageAcl(pageId, {subject: subjectOf(sub), level: 'read', ...over}, by);
/** Who can read, and with a star who can change, a page. */
const readers = async (id: string): Promise<string[]> => {
  const out: string[] = [];
  for (const who of ['ann', 'bo', 'cy', 'stranger', 'guest']) {
    const {decision} = await store.decidePageAccess(principal(who), id);
    if (decision.canRead) out.push(decision.canWrite ? `${who}*` : who);
  }
  return out;
};
const move = (who: string, id: string, parentId: string | null, confirm?: string) =>
  send<{error?: string}>(who, 'PUT', `/api/pages/${id}/move`, {parentId, orderedIds: [id], ...(confirm ? {confirm} : {})});
const ask = async (who: string, id: string, parentId: string | null) =>
  (await send<PageMoveAccess>(who, 'GET', `/api/pages/${id}/move-access${parentId ? `?parentId=${parentId}` : ''}`)).body;

it('reads what is above the pages under one, also for a row that hangs under another page', async () => {
  const top = await page('Section');
  await share(top, 'ann');
  const inner = await page('Notes', top);
  const elsewhere = await page('Tables', await page('Shared', null, 'public'));
  const one = await row(await table(elsewhere), 'A row');
  const read = async () => {
    const whole = await readAccessNodes(db, await idsWithin(db, [inner]));
    const {nodes, access} = await accessWithin(db, [inner], 'members');
    expect(nodes).toEqual(new Map([...nodes.keys()].map((id) => [id, whole.get(id)])));
    expect(nodes.size).toBe(whole.size);
    return [...access.keys()];
  };
  expect(await read()).toEqual([inner]);
  await db.query('UPDATE pages SET parent_id = $2 WHERE id = $1', [one, inner]);
  expect(await read()).toEqual([inner, one]);
});

describe('sharing a page with those under it', () => {
  it('leaves shares as they are until somebody includes the pages under them', async () => {
    const top = await page('Handbook');
    const under = await page('Chapter', top);
    await db.query('INSERT INTO page_acl (page_id, subject, level) VALUES ($1, $2, \'write\')', [top, subjectOf('ann')]);
    await store.setPageVisibility(top, 'public');
    expect(await readers(top)).toEqual(['ann*', 'bo', 'cy', 'stranger', 'guest']);
    expect(await readers(under)).toEqual([]);
    expect(await readers(await page('Later', top))).toEqual([]);
    expect((await store.getPageAcl(top))[0].under).toBe(false);
  });

  it('includes every page and row under it, also those added or moved there later', async () => {
    const top = await page('Handbook');
    const under = await page('Chapter', top);
    const inTable = await row(await table(under), 'Entry');
    const beside = await page('Diary');
    expect((await send('owner', 'POST', `/api/pages/${top}/acl`, {invitee: subjectOf('ann'), level: 'write', under: true})).status).toBe(201);
    const later = (await send<StoredPage>('owner', 'POST', '/api/pages', {name: 'Later', data: emptyPageSnapshot(), parentId: under})).body.id;
    for (const id of [top, under, inTable, later]) expect(await readers(id)).toEqual(['ann*']);
    expect(await readers(beside)).toEqual([]);

    // Without a word on the pages under it, a change of level leaves that as it is.
    expect((await send('owner', 'POST', `/api/pages/${top}/acl`, {invitee: subjectOf('ann'), level: 'read'})).body).toMatchObject({level: 'read', under: true});
    expect(await readers(later)).toEqual(['ann']);
    expect((await send('owner', 'DELETE', `/api/pages/${top}/acl?subject=${encodeURIComponent(subjectOf('ann'))}`)).status).toBe(204);
    for (const id of [top, under, inTable, later]) expect(await readers(id)).toEqual([]);
  });

  it('does the same for a page that anyone with the link can open', async () => {
    const top = await page('Handbook');
    const under = await page('Chapter', top);
    const everyone = ['ann', 'bo', 'cy', 'stranger', 'guest'];
    expect((await send('owner', 'PUT', `/api/pages/${top}/visibility`, {visibility: 'public', under: true})).body).toMatchObject({visibility: 'public', under: true});
    expect(await readers(under)).toEqual(everyone);
    expect((await send<PageVisibilitySettings>('owner', 'GET', `/api/pages/${under}/visibility`)).body).toEqual({
      visibility: 'inherit', listed: true, under: false, ownAccess: false, above: {visibility: 'public', page: {id: top, name: 'Handbook'}},
    });
    // Closing it again closes those under it.
    await send('owner', 'PUT', `/api/pages/${top}/visibility`, {visibility: 'inherit'});
    expect(await readers(under)).toEqual([]);
    expect(await store.getPageVisibility(top)).toMatchObject({under: false});
    expect((await send('owner', 'PUT', `/api/pages/${top}/visibility`, {under: true})).status).toBe(400);
    expect((await send('owner', 'PUT', `/api/pages/${top}/visibility`, {visibility: 'public', under: 'yes'})).status).toBe(400);
  });

  it('includes the pages under it for everybody at once, or for nobody', async () => {
    const top = await page('Handbook');
    const under = await page('Chapter', top);
    await share(top, 'ann', {under: false});
    await share(top, 'bo', {level: 'write', under: false});
    const set = (who: string, underForAll: boolean) => send<PageVisibilitySettings>(who, 'PUT', `/api/pages/${top}/visibility`, {underForAll});
    expect((await set('bo', true)).status).toBe(403);
    expect(await readers(under)).toEqual([]);
    // Without a general setting there is none to extend.
    expect((await set('owner', true)).body).toMatchObject({visibility: 'inherit', under: false});
    expect(await readers(under)).toEqual(['ann', 'bo*']);
    await store.setPageVisibility(top, 'public');
    expect((await set('owner', true)).body).toMatchObject({visibility: 'public', under: true});
    expect(await readers(under)).toContain('guest');
    await set('owner', false);
    expect(await readers(under)).toEqual([]);
    expect(await readers(top)).toHaveLength(5);
  });

  it('leaves out a page for the people added there, and one that is kept out', async () => {
    const top = await page('Handbook');
    const closed = await page('Salaries', top, 'restricted');
    const inside = await page('2026', closed);
    const apart = await page('Notes', top);
    await store.setPageVisibility(apart, {ownAccess: true});
    await share(top, 'ann');
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    for (const id of [closed, inside, apart]) expect(await readers(id)).toEqual([]);
    await send('owner', 'PUT', `/api/pages/${apart}/visibility`, {ownAccess: false});
    expect(await readers(apart)).toContain('guest');
  });

  it('decides a list of pages as it decides each of them', async () => {
    const top = await page('Handbook');
    const database = await table(await page('Chapter', top));
    for (const name of ['One', 'Two']) await row(database, name);
    await store.setPageVisibility(await page('Salaries', top, 'restricted'), {listed: false});
    await page('Diary');
    await share(top, 'ann');
    await share(await page('Post', top), 'bo', {level: 'write', under: true});
    for (const who of ['owner', 'ann', 'bo', 'guest']) {
      const listed = (await store.listPagesFor(principal(who))).map(({id}) => id).sort();
      const each: string[] = [];
      for (const {id} of await store.listPages()) if (await store.canListPage(principal(who), id)) each.push(id);
      expect(listed, who).toEqual(each.sort());
      const rows = (await store.listRowsFor(principal(who), database)).length;
      expect(rows, who).toBe(['owner', 'ann'].includes(who) ? 2 : 0);
    }
  });
});

describe('a copy', () => {
  // What the app sends for Duplicate.
  const copy = async (who: string, of: string, parentId: string | null) =>
    (await send<StoredPage>(who, 'POST', '/api/pages', {id: randomUUID(), name: 'Copy', data: emptyPageSnapshot(), parentId, copyOf: of})).body.id;

  it('of a page starts as closed as the page', async () => {
    const top = await page('Site');
    const [team, closed, apart, open] = [await page('Team', top, 'members'), await page('Salaries', top, 'restricted'), await page('Notes', top), await page('Post', top)];
    await store.setPageVisibility(apart, {ownAccess: true});
    await share(top, 'ann');
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    expect(await readers(await copy('owner', team, top))).toEqual(['ann']);
    expect(await readers(await copy('owner', closed, top))).toEqual([]);
    expect(await readers(await copy('owner', apart, top))).toEqual([]);
    expect(await readers(await copy('owner', open, top))).toContain('guest');
  });

  it('of a page that is on no list is on none either', async () => {
    const post = await page('Post', null, 'public');
    const database = await table(post);
    const entry = await row(database, 'Entry');
    for (const id of [post, entry]) await store.setPageVisibility(id, {listed: false});
    const made = (await send<StoredPage>('owner', 'POST', '/api/pages', {name: 'Copy', data: emptyPageSnapshot(), listed: true, copyOf: post})).body.id;
    const again = (await send<StoredPage>('owner', 'POST', `/api/databases/${database}/rows`, {name: 'Copy', copyOf: entry})).body.id;
    for (const id of [made, again]) expect(await store.getPageVisibility(id)).toMatchObject({listed: false});
    await store.setPageVisibility(post, {listed: true});
    expect(await store.getPageVisibility(await copy('owner', post, null))).toMatchObject({listed: true});
  });

  it('of a public page is not public by itself', async () => {
    const post = await page('Post', null, 'public');
    const made = await copy('owner', post, null);
    expect(await store.getPageVisibility(made)).toMatchObject({visibility: 'inherit'});
    expect(await readers(made)).toEqual([]);
  });

  it('of a row starts as closed as the row', async () => {
    const top = await page('Site', null, 'public');
    const database = await table(top);
    const [closed, team, open] = [await row(database, 'Secret'), await row(database, 'Team'), await row(database, 'Open')];
    await store.setPageVisibility(closed, 'restricted');
    await store.setPageVisibility(team, 'members');
    const again = async (of: string) => (await send<StoredPage>('owner', 'POST', `/api/databases/${database}/rows`, {name: 'Copy', copyOf: of})).body.id;
    expect(await readers(await again(closed))).toEqual([]);
    expect(await readers(await again(team))).toEqual([]);
    expect(await readers(await again(open))).toContain('guest');
  });

  it('of a row that is kept separate is kept separate', async () => {
    const again = async (database: string, of: string) =>
      (await send<StoredPage>('owner', 'POST', `/api/databases/${database}/rows`, {name: 'Copy', copyOf: of})).body.id;
    const [site, later] = [await page('Site', null, 'public'), await page('Later')];
    const [first, second] = [await table(site), await table(later)];
    const byHand = await row(first, 'Secret');
    await store.setPageVisibility(byHand, {ownAccess: true});
    // The other one was in the trash when its table was opened.
    const restored = await row(second, 'Secret');
    await store.deletePage(restored);
    await store.setPageVisibility(later, 'public');
    await store.restorePage(restored);
    for (const [database, of] of [[first, byHand], [second, restored]]) {
      expect(await readers(of)).toEqual([]);
      const made = await again(database, of);
      expect(await readers(made)).toEqual([]);
      expect(await readers(await again(database, made))).toEqual([]);
    }
  });

  it('stays with the person who made it', async () => {
    const top = await page('Site', null, 'public');
    const database = await table(top);
    const closed = await row(database, 'Secret');
    await store.setPageVisibility(closed, 'restricted');
    for (const id of [top, closed]) for (const who of ['ann', 'bo']) await share(id, who, {level: 'write', under: false});
    const made = (await send<StoredPage>('bo', 'POST', `/api/databases/${database}/rows`, {name: 'Copy', copyOf: closed})).body.id;
    expect(await readers(made)).toEqual(['bo*']);
  });

  it('can only be made of a page that one can open', async () => {
    const top = await page('Table');
    const database = await table(top);
    await share(top, 'bo', {level: 'write', under: false});
    const secret = await page('Diary', null, 'restricted');
    for (const of of [secret, randomUUID(), 'no id', 7]) {
      expect((await send('bo', 'POST', `/api/databases/${database}/rows`, {name: 'Copy', copyOf: of})).status, String(of)).toBe(404);
      if (of !== secret) expect((await send('owner', 'POST', '/api/pages', {name: 'Copy', data: emptyPageSnapshot(), copyOf: of})).status, String(of)).toBe(404);
    }
    expect(await store.listRows(database)).toEqual([]);
  });
});

describe('a change that says nothing of the pages under a page', () => {
  it('leaves them as they were when the page is opened', async () => {
    await store.updateInstanceConfig({defaultVisibility: 'public'});
    const top = await page('Section', null, 'restricted');
    const child = await page('Inside', top);
    const deep = await page('Further in', child);
    await store.setPageVisibility(top, {under: true});
    await share(top, 'ann');
    for (const visibility of ['public', 'inherit', 'members', 'authenticated']) {
      expect((await send('owner', 'PUT', `/api/pages/${top}/visibility`, {visibility})).status).toBe(200);
      for (const id of [child, deep]) expect(await readers(id), visibility).toEqual(['ann']);
    }
    expect(await readers(top)).toContain('stranger');
    // The page is shown as shared alone, and where the setting under it comes from.
    expect(await store.getPageVisibility(top)).toMatchObject({visibility: 'authenticated', under: false});
    expect(await store.getPageVisibility(child)).toMatchObject({above: {visibility: 'restricted', page: {id: top}, differs: true}});
    // It also says what the pages under it have, which is what "this page only" ends. They
    // don't open by that: each has the setting itself now, and only its own people.
    expect(await store.getPageVisibility(top)).toMatchObject({underVisibility: 'restricted'});
    await store.setPageVisibility(top, {under: false});
    expect(await store.getPageVisibility(top)).not.toHaveProperty('underVisibility');
    expect(await store.getPageVisibility(child)).toMatchObject({visibility: 'restricted'});
    for (const id of [child, deep]) expect(await readers(id)).toEqual([]);
    await store.setPageVisibility(child, {visibility: 'inherit', under: true});
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    expect(await readers(deep)).toContain('guest');
  });

  it('closes them with the page, and does not open them again', async () => {
    const top = await page('Site');
    const child = await page('Post', top);
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    for (const closed of ['members', 'inherit'] as const) {
      await store.setPageVisibility(top, {visibility: 'public', under: true});
      await store.setPageVisibility(top, closed);
      expect(await readers(child)).toEqual([]);
      await store.setPageVisibility(top, 'public');
      expect(await readers(child), closed).toEqual([]);
    }
  });

  it('gives a person no more on them than before', async () => {
    const top = await page('Handbook');
    const child = await page('Chapter', top);
    await share(top, 'ann');
    expect((await send('owner', 'POST', `/api/pages/${top}/acl`, {invitee: subjectOf('ann'), level: 'write'})).body).toMatchObject({level: 'write', under: true, underLevel: 'read'});
    expect([await readers(top), await readers(child)]).toEqual([['ann*'], ['ann']]);
    await share(top, 'ann', {level: 'write', under: true});
    expect(await readers(child)).toEqual(['ann*']);
    expect((await store.getPageAcl(top))[0]).not.toHaveProperty('underLevel');
  });

  it('opens nothing when it was made in an older version', async () => {
    await store.updateInstanceConfig({defaultVisibility: 'public'});
    const top = await page('Section', null, 'restricted');
    const child = await page('Inside', top);
    await store.setPageVisibility(top, {under: true});
    await share(top, 'ann');
    // What that version writes: it knows of neither column.
    await db.query('UPDATE pages SET visibility = \'public\' WHERE id = $1', [top]);
    await db.query('UPDATE page_acl SET level = \'write\' WHERE page_id = $1', [top]);
    expect(await readers(top)).toContain('guest');
    expect(await readers(child)).toEqual(['ann']);
    await db.query('UPDATE pages SET visibility = \'inherit\' WHERE id = $1', [top]);
    expect(await readers(child)).toEqual(['ann']);
    const backup = await store.exportAll();
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    await store.importBundle({...backup, mode: 'overwrite'});
    expect(await readers(child)).toEqual(['ann']);
  });
});

describe('a closed page inside a shared section', () => {
  // Both of them have a page under the closed one. What reaches the section must stop there.
  const build = async (closed: PageVisibilityUpdate, section: PageVisibility = 'inherit') => {
    const top = await page('Section');
    const inner = await page('Pay', top);
    const deep = await page('Salaries', inner);
    const table1 = await table(deep);
    const entry = await row(table1, 'Entry');
    await store.setPageVisibility(inner, closed);
    await share(top, 'ann', {level: 'write', under: true});
    if (section !== 'inherit') await store.setPageVisibility(top, {visibility: section, under: true});
    for (const id of [inner, deep, entry]) expect(await readers(id)).toEqual([]);
    return {top, inner, under: [deep, entry]};
  };

  it.each(['public', 'inherit', 'members', 'authenticated'] as const)('opens alone when it is set to %s', async (visibility) => {
    for (const closed of [{visibility: 'restricted', under: true}, {visibility: 'restricted'}, {ownAccess: true}] as PageVisibilityUpdate[]) {
      for (const section of ['inherit', 'restricted', 'public'] as const) {
        for (const said of [{}, {under: false}, {underForAll: false}]) {
          const {inner, under} = await build(closed, section);
          const update = {visibility, ...said, ...(closed.ownAccess ? {ownAccess: false} : {})};
          expect((await send('owner', 'PUT', `/api/pages/${inner}/visibility`, update)).status).toBe(200);
          const note = JSON.stringify({closed, section, update});
          expect(await readers(inner), note).toContain('ann*');
          for (const id of under) expect(await readers(id), note).toEqual([]);
        }
      }
    }
  });

  it('opens with the pages under it when the change says so', async () => {
    for (const update of [{visibility: 'public', under: true}, {visibility: 'inherit', under: true}, {visibility: 'inherit', underForAll: true}]) {
      const {inner, under} = await build({visibility: 'restricted', under: true});
      await store.setPageVisibility(inner, update as PageVisibilityUpdate);
      for (const id of [inner, ...under]) expect(await readers(id), JSON.stringify(update)).toContain('ann*');
    }
    const {inner, under} = await build({ownAccess: true});
    await store.setPageVisibility(inner, {ownAccess: false});
    for (const id of [inner, ...under]) expect(await readers(id)).toEqual(['ann*']);
  });

  it('stays closed below when an older version opens it, also for pages added there later', async () => {
    const {inner, under} = await build({visibility: 'restricted', under: true});
    await db.query('UPDATE pages SET visibility = \'members\' WHERE id = $1', [inner]);
    expect(await readers(inner)).toEqual(['ann*']);
    for (const id of [...under, await page('Later', inner)]) expect(await readers(id)).toEqual([]);
  });

  it('stays closed below for pages added later, when it goes back to the setting of its place', async () => {
    const {inner} = await build({visibility: 'restricted', under: true}, 'restricted');
    await store.setPageVisibility(inner, 'inherit');
    expect(await readers(inner)).toEqual(['ann*']);
    expect(await store.getPageVisibility(inner)).toMatchObject({visibility: 'inherit', underVisibility: 'restricted'});
    expect(await readers(await page('Later', inner))).toEqual([]);
  });

  it('takes the rows of its table with it, unless they were closed as well', async () => {
    for (const closed of [false, true]) {
      const top = await page('Section');
      const inner = await page('Table', top);
      const database = await table(inner);
      const [plain, own] = [await row(database, 'Plain'), await row(database, 'Own')];
      await store.setPageVisibility(own, 'members');
      await store.setPageVisibility(inner, {visibility: 'restricted', under: closed});
      await share(top, 'ann');
      const was = await readers(own);
      await store.setPageVisibility(inner, {visibility: 'authenticated', under: false});
      expect(await readers(plain)).toEqual(closed ? [] : ['ann', 'bo', 'cy', 'stranger']);
      expect(await readers(own)).toEqual(was);
    }
  });
});

describe('a page under one that is opened alone', () => {
  it('keeps the people it has from above, and the setting it had', async () => {
    const top = await page('Section');
    const middle = await page('Guide', top);
    const under = await page('Chapter', middle);
    await store.setPageVisibility(middle, 'members');
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    await share(top, 'ann');
    await share(top, 'bo', {level: 'write', under: true});
    const {keeps} = (await send<PageSharing>('bo', 'GET', `/api/pages/${middle}/sharing`)).body;
    expect(keeps).toMatchObject({public: {separate: 0, setting: 1, atLeast: false}});
    expect((await send('bo', 'PUT', `/api/pages/${middle}/visibility`, {visibility: 'public'})).status).toBe(200);
    expect(await readers(middle)).toContain('guest');
    expect(await store.getPageVisibility(under)).toMatchObject({visibility: 'members', ownAccess: false});
    expect(await readers(under)).toEqual(['ann', 'bo*']);
  });

  it('says so to somebody who loses it that way', async () => {
    const top = await page('Section');
    await share(top, 'ann');
    const middle = await page('Pay', top, 'restricted');
    const under = [await page('Notes', middle), await page('More notes', middle), await page('Later', middle)];
    await share(middle, 'bo', {level: 'write', under: true}, principal('owner'));
    await share(under[1], 'bo', {level: 'read'});
    const keeps = async (who: string) => (await send<PageSharing>(who, 'GET', `/api/pages/${middle}/sharing`)).body.keeps!.public;
    // They see one of the three in its own right, and the others only through this page.
    expect(await keeps('bo')).toEqual({separate: 3, same: false, setting: 0, atLeast: false, lose: 2});
    expect(await keeps('owner')).toEqual({separate: 3, same: false, setting: 0, atLeast: false});
    expect((await send('bo', 'PUT', `/api/pages/${middle}/visibility`, {visibility: 'public'})).status).toBe(200);
    expect(await Promise.all(under.map(readers))).toEqual([[], ['bo'], []]);
  });

  it('says so too where no page needs anything to stay closed', async () => {
    await store.updateInstanceConfig({defaultVisibility: 'public'});
    const top = await page('Section');
    await share(top, 'bo', {level: 'write', under: true});
    const middle = await page('Pay', top);
    const [one, two] = [await page('Notes', middle), await page('More notes', middle)];
    const listed = await row(await table(middle), 'A row');
    await share(two, 'bo', {level: 'read'});
    await store.setPageVisibility(middle, {visibility: 'members', under: true});
    await store.setPageVisibility(middle, 'inherit');
    await store.updateInstanceConfig({defaultVisibility: 'restricted'});
    const before = await Promise.all([one, two, listed].map(readers));
    expect(before).toEqual([['bo*'], ['bo*'], ['bo*']]);
    const keeps = async (who: string) => (await send<PageSharing>(who, 'GET', `/api/pages/${middle}/sharing`)).body.keeps;
    expect((await keeps('bo'))!.members).toEqual({separate: 0, same: true, setting: 0, atLeast: false, lose: 2});
    expect(await keeps('owner')).not.toHaveProperty('members');
    expect((await send('bo', 'PUT', `/api/pages/${middle}/visibility`, {visibility: 'members'})).status).toBe(200);
    expect(await Promise.all([one, two, listed].map(readers))).toEqual([[], ['bo'], []]);
  });

  it('hands on no more than before to pages that are added later', async () => {
    // Stored while the library was open: now the page hands on what the library has.
    const top = await page('Guide', null, 'public');
    await store.setPageVisibility(top, {underForAll: true});
    await store.updateInstanceConfig({defaultVisibility: 'restricted'});
    await db.query('UPDATE pages SET visibility = \'inherit\' WHERE id = $1', [top]);
    await store.setPageVisibility(top, 'authenticated');
    expect(await readers(top)).toEqual(['ann', 'bo', 'cy', 'stranger']);
    expect(await readers(await page('Later', top))).toEqual([]);

    // The same for a person whose level here was lower than the one stored for the pages under it.
    await db.query('INSERT INTO page_acl (page_id, subject, level, under) VALUES ($1, $2, \'read\', \'write\')', [top, subjectOf('ann')]);
    const before = await page('Before', top);
    expect(await readers(before)).toEqual(['ann']);
    await share(top, 'ann', {level: 'write'});
    expect(await readers(top)).toContain('ann*');
    for (const id of [before, await page('Later', top)]) expect(await readers(id)).toEqual(['ann']);
  });

  it('goes on following the library, so that a stricter default closes it', async () => {
    await store.updateInstanceConfig({defaultVisibility: 'authenticated'});
    const top = await page('Section');
    const middle = await page('Pay', top, 'restricted');
    const under = await page('Notes', middle);
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    await share(middle, 'ann');
    expect((await send<PageSharing>('owner', 'GET', `/api/pages/${middle}/sharing`)).body.keeps).toMatchObject({public: {separate: 1, same: false, setting: 0}});
    await store.setPageVisibility(middle, 'public');
    expect(await store.getPageVisibility(under)).toMatchObject({visibility: 'inherit', ownAccess: true});
    expect(await readers(under)).toEqual(['ann', 'bo', 'cy', 'stranger']);
    await store.updateInstanceConfig({defaultVisibility: 'restricted'});
    expect(await readers(under)).toEqual([]);
  });

  it('can be made more closed by somebody who can’t change the pages under it', async () => {
    const top = await page('Section');
    const middle = await page('Guide', top);
    const under = await page('Chapter', middle);
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    await share(middle, 'bo', {level: 'write', under: false});
    for (const visibility of ['authenticated', 'members', 'restricted']) {
      expect((await send('bo', 'PUT', `/api/pages/${middle}/visibility`, {visibility})).status, visibility).toBe(200);
    }
    expect((await send('bo', 'PUT', `/api/pages/${middle}/visibility`, {visibility: 'public', under: true})).status).toBe(403);
    expect(await readers(under)).toEqual([]);
  });

  it('leaves a row in the trash as closed as it was', async () => {
    const top = await page('Table');
    const database = await table(top);
    const [live, gone] = [await row(database, 'Live'), await row(database, 'Gone')];
    await store.deletePage(gone);
    await store.setPageVisibility(top, 'public');
    expect(await readers(live)).toContain('guest');
    expect((await store.decidePageAccess(principal('guest'), gone)).decision.canRead).toBe(false);
    await store.restorePage(gone);
    expect(await readers(gone)).toEqual([]);
    expect(await store.getPageVisibility(gone)).toMatchObject({ownAccess: true});
  });

  it.each([
    // The library's default, the setting of the page above, and what should come of it.
    ['restricted', null, {from: 'library', visibility: 'restricted', than: 'narrower'}],
    ['members', null, {from: 'library', visibility: 'members', than: 'narrower'}],
    ['authenticated', null, {from: 'library', visibility: 'authenticated', than: 'equal'}],
    ['public', null, {from: 'library', visibility: 'public', than: 'wider'}],
    ['public', 'members', {from: 'above', visibility: 'members', than: 'narrower'}],
    ['public', 'restricted', {from: 'above', visibility: 'restricted', than: 'narrower'}],
    ['members', 'authenticated', {from: 'above', visibility: 'authenticated', than: 'equal'}],
    ['members', 'public', {from: 'above', visibility: 'authenticated', than: 'equal'}],
  ] as const)('is told what it has once that ends: library %s, page above %s', async (library, above, expected) => {
    await store.updateInstanceConfig({defaultVisibility: library});
    const top = await page('Section');
    const middle = await page('Guide', top);
    const under = await page('Chapter', middle);
    if (above) await store.setPageVisibility(top, {visibility: above, under: true});
    await store.setPageVisibility(middle, {visibility: 'authenticated', under: true});
    await share(middle, 'bo', {level: 'write', under: false});
    const told = async (who: string) => (await send<PageSharing>(who, 'GET', `/api/pages/${middle}/sharing`)).body.underAfter;
    expect(await told('owner')).toEqual({...expected, page: above ? {id: top, name: 'Section'} : null});
    // The page above is named only to somebody who can open it.
    if (above === 'restricted') expect(await told('bo')).toEqual({...expected, page: null});
    const was = await readers(under);
    await store.setPageVisibility(middle, {underForAll: false});
    expect(foldAccess(await readAccessNodes(db, null), library)(under)!.visibility).toBe(expected.than === 'narrower' ? expected.visibility : 'authenticated');
    if (expected.than !== 'narrower') expect(await readers(under)).toEqual(was);
    expect(await told('owner')).toBeUndefined();
  });

  it('keeps the setting it has where a wider one would come from the page above', async () => {
    const top = await page('Section');
    const middle = await page('Guide', top);
    const under = await page('Chapter', middle);
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    await store.setPageVisibility(middle, {visibility: 'members', under: true});
    await store.setPageVisibility(middle, {visibility: 'public'});
    const {underAfter, keeps} = (await send<PageSharing>('owner', 'GET', `/api/pages/${middle}/sharing`)).body;
    expect(underAfter).toEqual({from: 'above', page: {id: top, name: 'Section'}, visibility: 'public', than: 'wider'});
    expect(keeps).toEqual({only: {separate: 0, same: true, setting: 1, atLeast: false}});
    await store.setPageVisibility(middle, {underForAll: false});
    expect(await store.getPageVisibility(under)).toMatchObject({visibility: 'members', ownAccess: false});
  });

  it('is counted beforehand if that keeps it separate', async () => {
    const top = await page('Section');
    const middle = await page('Pay', top);
    const under = [await page('One', middle), await page('Two', middle)];
    await page('Further in', under[0]);
    await store.deletePage(await page('Gone', middle));
    await store.setPageVisibility(middle, {visibility: 'restricted', under: true});
    await share(top, 'ann');
    await share(middle, 'bo', {level: 'write', under: false});
    const apart = async () => {
      const out: boolean[] = [];
      for (const id of under) out.push((await store.getPageVisibility(id))!.ownAccess === true);
      return out;
    };
    const keeps = async (who: string) => (await send<PageSharing>(who, 'GET', `/api/pages/${middle}/sharing`)).body.keeps;
    // Another setting leaves the pages under it to the people invited there. To end that
    // would open them to the library.
    expect(await keeps('owner')).toEqual({only: {separate: 2, same: true, setting: 0, atLeast: false}});
    // Pages somebody can't open aren't counted, only that there are some.
    expect(await keeps('bo')).toEqual({});
    await share(under[0], 'bo', {level: 'read', under: false});
    expect(await keeps('bo')).toEqual({only: {separate: 1, same: true, setting: 0, atLeast: true}});
    await store.setPageVisibility(middle, {underForAll: false});
    expect(await apart()).toEqual([true, true]);
    expect(await keeps('owner')).toEqual({});

    // Closed alone: whoever comes in from above with a new setting stops at the page.
    await store.setPageVisibility(middle, {visibility: 'inherit', under: true});
    await store.setPageVisibility(middle, 'restricted');
    for (const id of under) await store.setPageVisibility(id, {visibility: 'inherit', ownAccess: false});
    expect(await apart()).toEqual([false, false]);
    expect(await keeps('owner')).toEqual(
      Object.fromEntries(['inherit', 'public', 'authenticated', 'members'].map((to) => [to, {separate: 2, same: true, setting: 0, atLeast: false}])),
    );
    // Somebody added here with the pages under it would lose them.
    await share(middle, 'cy');
    expect((await keeps('owner'))!.members).toEqual({separate: 2, same: false, setting: 0, atLeast: false});
    await store.setPageVisibility(middle, 'members');
    expect(await apart()).toEqual([true, true]);
  });
});

describe('somebody added by account and by address', () => {
  it('keeps the most of both when they sign in', async () => {
    const top = await page('Handbook');
    const child = await page('Chapter', top);
    const kim = {...principal('kim'), email: 'kim@example.com', emailVerified: true} as Principal;
    await share(top, 'kim', {level: 'read', under: false});
    await store.setPageAcl(top, {email: 'kim@example.com', level: 'write', under: true});
    await store.claimMemberships(kim);
    expect(await store.getPageAcl(top)).toMatchObject([{subject: subjectOf('kim'), email: null, level: 'write', under: true}]);
    expect((await store.decidePageAccess(kim, child)).decision.canWrite).toBe(true);
    // The account's own is not made less by an address that has less.
    await store.setPageAcl(top, {email: 'kim@example.com', level: 'read'});
    await store.claimMemberships(kim);
    expect(await store.getPageAcl(top)).toMatchObject([{subject: subjectOf('kim'), level: 'write', under: true}]);
    expect(await store.getPageAcl(top)).toHaveLength(1);
  });
});

describe('before sharing', () => {
  it('names the pages that are included, and those that are not', async () => {
    const top = await page('Handbook');
    const chapter = await page('Chapter', top);
    await row(await table(chapter), 'Entry');
    const section = await page('Section', chapter);
    const closed = await page('Salaries', top, 'restricted');
    await page('2026', closed);
    const members = await page('Team', top, 'members');
    const apart = await page('Notes', top);
    await store.setPageVisibility(apart, {ownAccess: true});
    await store.deletePage(await page('Gone', top));
    const {status, body} = await send<PageSharing>('owner', 'GET', `/api/pages/${top}/sharing`);
    expect(status).toBe(200);
    const out = (id: string, name: string, why: string, under = 0) => ({id, name, row: false, why, under});
    expect(body.people).toEqual({
      pages: 3, rows: 1, allowed: true,
      names: [{id: chapter, name: 'Chapter', row: false}, {id: section, name: 'Section', row: false}, {id: members, name: 'Team', row: false}],
      leftOut: [out(closed, 'Salaries', 'restricted', 1), out(apart, 'Notes', 'apart')],
    });
    expect(body.visibility).toMatchObject({
      pages: 2, rows: 1, leftOut: [out(closed, 'Salaries', 'restricted', 1), out(members, 'Team', 'own'), out(apart, 'Notes', 'apart')],
    });

    // It is what then happens.
    await share(top, 'ann');
    for (const id of [chapter, section, members]) expect(await readers(id)).toEqual(['ann']);
    for (const id of [closed, apart]) expect(await readers(id)).toEqual([]);
  });

  it('names people from above to somebody who manages the page they were added to, and counts them for others', async () => {
    const top = await page('Handbook');
    const under = await page('Chapter', top);
    await share(top, 'ann');
    await store.setPageAcl(top, {email: 'kim@example.com', level: 'write', under: true});
    await share(top, 'cy', {level: 'read', under: false});
    await share(under, 'bo', {level: 'write'});
    const sharing = async (who: string) => (await send<PageSharing>(who, 'GET', `/api/pages/${under}/sharing`)).body;
    const from = {page: {id: top, name: 'Handbook'}};
    expect(await sharing('owner')).toMatchObject({
      above: [{subject: subjectOf('ann'), email: null, level: 'read', ...from}, {subject: null, email: 'kim@example.com', level: 'write', ...from}], moreAbove: 0,
    });
    const hidden = async () => {
      const body = await sharing('bo');
      expect(JSON.stringify(body)).not.toMatch(/ann|kim|Handbook/);
      return body;
    };
    expect(await hidden()).toMatchObject({above: [], moreAbove: 2});
    // To open the page above, or to be able to change it, are two things.
    await share(top, 'bo', {level: 'read', under: false});
    expect(await hidden()).toMatchObject({above: [], moreAbove: 2});

    await store.setPageVisibility(under, {ownAccess: true});
    expect(await hidden()).toMatchObject({above: [], moreAbove: 0, apartFrom: {names: [], more: 2}});
    expect(await sharing('owner')).toMatchObject({above: [], moreAbove: 0, apartFrom: {names: [subjectOf('ann'), 'kim@example.com'], more: 0}});
    await store.setPageVisibility(under, {visibility: 'restricted', ownAccess: false});
    for (const who of ['owner', 'bo']) {
      const body = await sharing(who);
      expect(body).toMatchObject({above: [], moreAbove: 0});
      expect(body).not.toHaveProperty('apartFrom');
    }
    // Who could open it as well without that setting, by the same rule on names.
    expect((await sharing('owner')).wouldReach).toEqual({names: [subjectOf('ann'), 'kim@example.com'], more: 0});
    expect((await hidden()).wouldReach).toEqual({names: [], more: 2});
    await store.setPageVisibility(under, {ownAccess: true});
    expect(await sharing('owner')).not.toHaveProperty('wouldReach');
  });

  it('names the page a setting comes from only to somebody who can open it', async () => {
    const top = await page('Handbook');
    const under = await page('Chapter', top);
    await share(under, 'bo', {level: 'write'});
    await store.setPageVisibility(top, {visibility: 'members', under: true});
    expect((await send<PageVisibilitySettings>('bo', 'GET', `/api/pages/${under}/visibility`)).body.above).toEqual({visibility: 'members', page: null});
  });
});

describe('who may include the pages under one', () => {
  it('takes somebody who can change every one of them', async () => {
    const top = await page('Handbook');
    const [mine, theirs] = [await page('Mine', top), await page('Theirs', top)];
    await share(top, 'bo', {level: 'write'});
    await share(mine, 'bo', {level: 'write'});
    const sharing = async () => (await send<PageSharing>('bo', 'GET', `/api/pages/${top}/sharing`)).body.people;
    // The page they can't open is not mentioned, only that they can't share it.
    expect(await sharing()).toEqual({pages: 1, rows: 0, names: [{id: mine, name: 'Mine', row: false}], leftOut: [], allowed: false});
    const add = (under: boolean) => send('bo', 'POST', `/api/pages/${top}/acl`, {invitee: subjectOf('ann'), under});
    expect((await add(true)).status).toBe(403);
    expect((await send('bo', 'PUT', `/api/pages/${top}/visibility`, {visibility: 'public', under: true})).status).toBe(403);
    expect(await store.getPageVisibility(top)).toMatchObject({visibility: 'inherit', under: false});
    expect((await add(false)).status).toBe(201);
    expect(await readers(theirs)).toEqual([]);

    await share(theirs, 'bo', {level: 'write'});
    expect((await sharing()).allowed).toBe(true);
    expect((await add(true)).status).toBe(201);
    expect(await readers(theirs)).toEqual(['ann', 'bo*']);
  });

  it('puts them back with the pages above only for somebody who can change them all', async () => {
    const top = await page('Handbook');
    const middle = await page('Guide', top);
    const under = await page('Chapter', middle);
    await share(top, 'ann');
    await store.setPageVisibility(middle, {ownAccess: true});
    await share(middle, 'bo', {level: 'write', under: false});
    const back = [{ownAccess: false}, {ownAccess: false, visibility: 'inherit', under: true}];
    for (const update of back) expect((await send('bo', 'PUT', `/api/pages/${middle}/visibility`, update)).status).toBe(403);
    expect(await readers(under)).toEqual([]);
    await share(under, 'bo', {level: 'write', under: false});
    expect((await send('bo', 'PUT', `/api/pages/${middle}/visibility`, back[1])).status).toBe(200);
    expect(await readers(under)).toEqual(['ann', 'bo*']);
  });

  it('refuses a change that opens a page under it in another way', async () => {
    // Private with everything under it, so leaving that opens the pages under it to the library.
    await store.updateInstanceConfig({defaultVisibility: 'public'});
    const top = await page('Section', null, 'restricted');
    const under = await page('Inside', top);
    await store.setPageVisibility(top, {under: true});
    await share(top, 'bo', {level: 'write', under: false});
    expect(await readers(under)).toEqual([]);
    const change = async (update: object) => (await send('bo', 'PUT', `/api/pages/${top}/visibility`, update)).status;
    for (const update of [{visibility: 'inherit', under: true}, {visibility: 'inherit', underForAll: true}, {visibility: 'public', under: true}]) {
      expect(await change(update), JSON.stringify(update)).toBe(403);
    }
    expect(await store.getPageVisibility(top)).toMatchObject({visibility: 'restricted', under: true});
    // Without them it goes, and they stay closed.
    expect(await change({visibility: 'inherit', under: false})).toBe(200);
    expect(await readers(top)).toContain('guest');
    expect(await readers(under)).toEqual([]);
    // To take somebody away, or to make less of a share, is always possible.
    await share(top, 'ann');
    expect((await send('bo', 'POST', `/api/pages/${top}/acl`, {invitee: subjectOf('ann'), under: false})).status).toBe(201);
    expect(await readers(under)).toEqual([]);
  });

  it('still lets an editor of a page with a table open the table', async () => {
    const top = await page('Table');
    const entry = await row(await table(top), 'Entry');
    await share(top, 'bo', {level: 'write'});
    expect((await send('bo', 'PUT', `/api/pages/${top}/visibility`, {visibility: 'public'})).status).toBe(200);
    expect(await readers(entry)).toContain('guest');
    // But not to give somebody its entries to change.
    expect((await send('bo', 'POST', `/api/pages/${top}/acl`, {invitee: subjectOf('ann'), level: 'write', under: true})).status).toBe(403);
  });

  it('never takes an agent token', async () => {
    const top = await page('Handbook');
    await store.updateInstanceConfig({agentEdits: 'direct'});
    for (const [method, path, body] of [
      ['POST', 'acl', {invitee: subjectOf('ann'), under: true}], ['PUT', 'visibility', {visibility: 'public', under: true}],
      ['GET', 'sharing', undefined], ['POST', 'sharing/stop', {}], ['GET', 'move-access', undefined],
    ] as const) expect((await send('owner\'s agent', method, `/api/pages/${top}/${path}`, body)).status, path).toBe(403);
  });
});

describe('pages that are added later', () => {
  it('keeps an agent\'s new pages and rows out, unless agents may change the page right away', async () => {
    const top = await page('Handbook');
    const database = await table(await page('Tasks', top));
    await share(top, 'ann');
    const add = async (parentId: string) => (await send<StoredPage>('owner\'s agent', 'POST', '/api/pages', {name: 'New', data: emptyPageSnapshot(), parentId})).body.id;
    const addRow = async () => (await send<StoredPage>('owner\'s agent', 'POST', `/api/databases/${database}/rows`, {name: 'New'})).body;
    for (const id of [top, top.toUpperCase(), `{${top}}`, top.replaceAll('-', '')]) expect(await readers(await add(id)), id).toEqual([]);
    const added = await addRow();
    expect(added).toMatchObject({restricted: true});
    expect(await readers(added.id)).toEqual([]);

    await store.updateInstanceConfig({agentEdits: 'direct'});
    expect(await readers(await add(top))).toEqual(['ann']);
    // It has no other way to add a page.
    expect((await send('owner\'s agent', 'POST', '/api/databases', {pageId: randomUUID(), name: 'New', newPage: {name: 'New', parentId: top}})).status).toBe(403);
    expect(await readers((await addRow()).id)).toEqual(['ann']);
  });

  it('marks nothing where the page above shares nothing', async () => {
    const top = await page('Handbook');
    const {id} = (await send<StoredPage>('owner\'s agent', 'POST', '/api/pages', {name: 'New', data: emptyPageSnapshot(), parentId: top})).body;
    expect(await store.getPageVisibility(id)).toMatchObject({ownAccess: false});
  });

  it('keeps out a page in the trash, and says so once it is back', async () => {
    const top = await page('Handbook');
    const old = await page('Old', top);
    await store.deletePage(old);
    await share(top, 'ann');
    await store.restorePage(old);
    expect(await readers(old)).toEqual([]);
    expect(await store.getPageVisibility(old)).toMatchObject({ownAccess: true});
    expect((await send<PageSharing>('owner', 'GET', `/api/pages/${top}/sharing`)).body.people.leftOut).toMatchObject([{id: old, why: 'apart'}]);
  });
});

describe('moving a page', () => {
  it('opens it to nobody new without a confirmation, and to those shown with one', async () => {
    const shared = await page('Handbook');
    await share(shared, 'ann');
    await store.setPageVisibility(shared, {visibility: 'public', under: true});
    const diary = await page('Diary');
    const inside = await page('Monday', diary);
    await share(inside, 'cy');

    const {opens, closes} = await ask('owner', diary, shared);
    expect(opens).toMatchObject({pages: 2, visibility: 'public', people: 1, names: [subjectOf('ann')], allowed: true});
    expect(closes).toBe(false);
    expect((await move('owner', diary, shared)).status).toBe(200);
    expect(await readers(diary)).toEqual([]);
    expect(await readers(inside)).toEqual(['cy']);
    expect(await store.getPageVisibility(diary)).toMatchObject({visibility: 'inherit', ownAccess: true});

    expect((await move('owner', diary, null)).status).toBe(200);
    expect(await store.getPageVisibility(diary)).toMatchObject({visibility: 'inherit', ownAccess: false});
    expect((await move('owner', diary, shared, opens!.confirm)).status).toBe(200);
    expect(await readers(inside)).toEqual(['ann', 'bo', 'cy', 'stranger', 'guest']);
  });

  it('is no longer kept separate once there is nothing around it to stay out of', async () => {
    const [shared, other] = [await page('Handbook'), await page('Other')];
    await share(shared, 'ann');
    const diary = await page('Diary');
    await move('owner', diary, shared);
    await store.removePageAcl(shared, {subject: subjectOf('ann')});
    expect(await store.getPageVisibility(diary)).toMatchObject({ownAccess: true});
    await move('owner', diary, other);
    expect(await store.getPageVisibility(diary)).toMatchObject({ownAccess: false});
  });

  it('reads the pages under it only when something is shared where it was or goes', async () => {
    const [from, to, shared] = [await page('From'), await page('To'), await page('Shared')];
    await share(shared, 'ann');
    await share(to, 'cy', {under: false});
    const diary = await page('Diary', from);
    let reads = 0;
    const begin = PgliteDb.prototype.begin;
    const query = vi.spyOn(PgliteDb.prototype, 'begin').mockImplementation(function (this: PgliteDb, fn: (tx: Db) => Promise<unknown>) {
      return begin.call(this, (tx) => fn(new Proxy(tx, {get: (target, name) => name !== 'query' ? Reflect.get(target, name) : (sql: string, params?: unknown[]) => {
        if (sql.includes('WITH RECURSIVE within(id)')) reads += 1;
        return target.query(sql, params);
      }})));
    } as typeof PgliteDb.prototype.begin);
    try {
      await store.movePage(diary, to, [diary]);
      expect(reads).toBe(0);
      await store.movePage(diary, shared, [diary]);
      expect(reads).toBeGreaterThan(0);
      expect(await readers(diary)).toEqual([]);
      reads = 0;
      await store.movePage(diary, to, [diary]); // it was kept separate there
      expect(reads).toBeGreaterThan(0);
    } finally {
      query.mockRestore();
    }
    expect(await store.getPageVisibility(diary)).toMatchObject({ownAccess: false});
  });

  it('keeps a page in the trash out of a move that shares', async () => {
    const shared = await page('Handbook');
    await share(shared, 'ann');
    const diary = await page('Diary');
    const old = await page('Old', diary);
    await store.deletePage(old);
    const {pages, confirm} = (await ask('owner', diary, shared)).opens!;
    expect(pages).toBe(1);
    expect((await move('owner', diary, shared, confirm)).status).toBe(200);
    await store.restorePage(old);
    expect(await readers(diary)).toEqual(['ann']);
    expect(await readers(old)).toEqual([]);
  });

  it('refuses a confirmation for other people than those shown', async () => {
    const shared = await page('Handbook');
    await share(shared, 'ann');
    const diary = await page('Diary');
    const {confirm} = (await ask('owner', diary, shared)).opens!;
    await share(shared, 'cy');
    expect((await move('owner', diary, shared, confirm)).status).toBe(409);
    expect((await store.getPage(diary))?.parentId ?? null).toBeNull();
    expect((await move('owner', diary, shared, 'anything')).status).toBe(409);
    expect((await move('owner', diary, shared, (await ask('owner', diary, shared)).opens!.confirm)).status).toBe(200);
    expect(await readers(diary)).toEqual(['ann', 'cy']);
  });

  it('ends what the page had from its old place, and leaves what is its own', async () => {
    const shared = await page('Handbook');
    await share(shared, 'ann');
    const chapter = await page('Chapter', shared);
    await share(chapter, 'cy');
    expect(await ask('owner', chapter, null)).toEqual({opens: null, closes: true});
    await move('owner', chapter, null);
    expect(await readers(chapter)).toEqual(['cy']);
  });

  it('asks nothing for a move inside the same share', async () => {
    const shared = await page('Handbook');
    await share(shared, 'ann');
    const [a, b] = [await page('A', shared), await page('B', shared)];
    expect(await ask('owner', a, b)).toEqual({opens: null, closes: false});
    await move('owner', a, b);
    expect(await readers(a)).toEqual(['ann']);
    expect(await store.getPageVisibility(a)).toMatchObject({ownAccess: false});
  });

  it('keeps a page private that leaves a private section', async () => {
    await store.updateInstanceConfig({defaultVisibility: 'public'});
    const section = await page('Section');
    await store.setPageVisibility(section, {visibility: 'restricted', under: true});
    const inside = await page('Inside', section);
    expect((await ask('owner', inside, null)).opens).toMatchObject({visibility: 'public', people: 0});
    await move('owner', inside, null);
    expect(await readers(inside)).toEqual([]);
    expect(await store.getPageVisibility(inside)).toMatchObject({visibility: 'restricted'});
  });

  it('takes a confirmation only from somebody who can change every page it opens', async () => {
    const shared = await page('Handbook');
    await share(shared, 'ann');
    await share(shared, 'bo', {level: 'write'});
    const diary = await page('Diary');
    const theirs = await page('Theirs', diary);
    await share(diary, 'bo', {level: 'write'});
    const {opens} = await ask('bo', diary, shared);
    expect(opens).toMatchObject({allowed: false, names: [subjectOf('ann')]});
    expect((await move('bo', diary, shared, opens!.confirm)).status).toBe(403);
    expect((await move('bo', diary, shared)).status).toBe(200);
    expect(await readers(theirs)).toEqual([]);
  });

  it('names the people at the new place only to somebody who can change it', async () => {
    const shared = await page('Handbook');
    await share(shared, 'ann');
    await share(shared, 'cy', {level: 'read'});
    const mine = await page('Mine');
    await share(mine, 'cy', {level: 'write'});
    expect((await ask('cy', mine, shared)).opens).toMatchObject({people: 1, names: null});
    expect((await send('bo', 'GET', `/api/pages/${mine}/move-access`)).status).toBe(404);
    expect((await send('cy', 'GET', `/api/pages/${mine}/move-access?parentId=${await page('Hidden')}`)).status).toBe(404);
  });

  it('never opens a page when an agent moves it', async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const shared = await page('Handbook');
    await share(shared, 'ann');
    const diary = await page('Diary');
    const {confirm} = (await ask('owner', diary, shared)).opens!;
    expect((await move('owner\'s agent', diary, shared, confirm)).status).toBe(200);
    expect((await store.getPage(diary))?.parentId).toBe(shared);
    expect(await readers(diary)).toEqual([]);
  });

  it('reaches live streams at once', async () => {
    const shared = await page('Handbook');
    const chapter = await page('Chapter', shared);
    await share(shared, 'ann');
    const then = store.accessGeneration();
    await move('owner', chapter, null);
    expect(store.accessGeneration()).toBeGreaterThan(then);
  });
});

describe('the ledger', () => {
  it('is not shared with the pages under it', async () => {
    const hostPageId = (await store.ledger.ensureSetup()).hostPageId!;
    await expect(share(hostPageId, 'ann')).rejects.toThrow();
    await expect(store.setPageVisibility(hostPageId, {visibility: 'restricted', under: true})).rejects.toThrow();
    expect((await share(hostPageId, 'ann', {under: false})).under).toBe(false);
  });
});

describe('Settings → Access', () => {
  it('counts what a share opens under the page', async () => {
    const top = await page('Handbook');
    await row(await table(top), 'Entry');
    await row(await table(await page('Chapter', top)), 'Entry');
    await page('Salaries', top, 'restricted');
    await share(top, 'ann');
    await store.setPageVisibility(top, {visibility: 'authenticated', under: true});
    await store.deletePage(await page('Old', top));
    const {pageGrants, openPages, closedPages, pagesBy} = await store.libraryAccess();
    expect(pageGrants).toMatchObject([{subject: subjectOf('ann'), under: true, pages: 1, rows: 2}]);
    expect(openPages).toMatchObject([{visibility: 'authenticated', rows: 2, pages: 1}]);
    expect(closedPages).toBe(5);
    const none = {pages: 0, rows: 0};
    expect(pagesBy).toEqual({usual: none, public: none, members: none, authenticated: {pages: 2, rows: 2}, restricted: {pages: 1, rows: 0}});
    await store.setPageVisibility(top, {visibility: 'public', under: false});
    // The entry on that page keeps what it had from it.
    expect((await store.libraryAccess()).pagesBy).toEqual({usual: {pages: 1, rows: 1}, public: {pages: 1, rows: 0}, members: none, authenticated: {pages: 0, rows: 1}, restricted: {pages: 1, rows: 0}});
  });
});

describe('a backup', () => {
  const settings = async (id: string) => ({...await store.getPageVisibility(id), acl: (await store.getPageAcl(id)).map(({subject, under}) => [subject, under])});

  it('brings shares with the pages under them back as they were', async () => {
    const top = await page('Handbook');
    const [chapter, apart] = [await page('Chapter', top), await page('Notes', top)];
    await share(top, 'ann');
    await store.setPageVisibility(top, {visibility: 'members', under: true});
    await store.setPageVisibility(apart, {ownAccess: true});
    const backup = await store.exportAll();
    expect(JSON.stringify(backup.pageAccess!.find(({pageId}) => pageId === chapter))).not.toMatch(/under|ownAccess/i);
    const before = [await settings(top), await settings(chapter), await settings(apart)];
    await store.setPageVisibility(top, 'restricted');
    await store.removePageAcl(top, {subject: subjectOf('ann')});
    await store.setPageVisibility(apart, {ownAccess: false});
    await store.importBundle({...backup, mode: 'overwrite'});
    expect([await settings(top), await settings(chapter), await settings(apart)]).toEqual(before);
    expect(await readers(chapter)).toEqual(['ann']);
    expect(await readers(apart)).toEqual([]);
  });

  it('opens no page by putting it under a shared one', async () => {
    const top = await page('Handbook');
    const diary = await page('Diary', top);
    const {pages, databases} = await store.exportAll();
    await move('owner', diary, null);
    await share(top, 'ann');
    await store.importBundle({mode: 'overwrite', pages, databases});
    expect((await store.getPage(diary))?.parentId).toBe(top);
    expect(await readers(diary)).toEqual([]);
  });

  it('refuses settings it does not know', async () => {
    const top = await page('Handbook');
    await share(top, 'ann');
    const backup = await store.exportAll();
    for (const spoil of [{visibilityUnder: true}, {visibilityUnder: 'inherit'}, {ownAccess: 'yes'}, {acl: [{...backup.pageAccess![0].acl[0], under: true}]}]) {
      await expect(store.importBundle({...backup, pageAccess: [{...backup.pageAccess![0], ...spoil}], mode: 'overwrite'} as never)).rejects.toThrow('invalid backup');
    }
  });
});

describe('going back to the usual access', () => {
  const back = (id: string, usual?: string, over = {}) => send('owner', 'PUT', `/api/pages/${id}/visibility`, {visibility: 'inherit', ...(usual ? {usual} : {}), ...over});

  it('writes nothing if that is not what was shown', async () => {
    const id = await page('Page', null, 'restricted');
    expect((await back(id, 'members')).status).toBe(200);
    await store.setPageVisibility(id, 'restricted');
    await store.updateInstanceConfig({defaultVisibility: 'public'});
    expect((await back(id, 'members')).status).toBe(409);
    expect(await readers(id)).toEqual([]);
    expect((await back(id, 'public')).status).toBe(200);
    expect(await readers(id)).toContain('guest');
    // An app that doesn't say what it showed is served as before.
    await store.setPageVisibility(id, 'restricted');
    expect((await back(id)).status).toBe(200);
  });

  it('looks at the page above, as the page itself says it', async () => {
    const top = await page('Section');
    const id = await page('Page', top, 'restricted');
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    expect((await back(id, 'members')).status).toBe(409);
    expect((await back(id, 'public')).status).toBe(200);
    // One that is kept separate is never more open than either.
    await store.setPageVisibility(id, {visibility: 'restricted', ownAccess: true});
    expect((await back(id, 'public')).status).toBe(409);
    expect((await back(id, 'members')).status).toBe(200);
    await store.updateInstanceConfig({defaultVisibility: 'public'});
    await store.setPageVisibility(top, {visibility: 'members', under: true});
    await store.setPageVisibility(id, {visibility: 'restricted'});
    expect((await back(id, 'public')).status).toBe(409);
    expect((await back(id, 'members')).status).toBe(200);
  });

  const join = (id: string, usual: string, names: string[], more = 0, who = 'owner') =>
    send(who, 'PUT', `/api/pages/${id}/visibility`, {ownAccess: false, usual, reach: {names, more}});

  it('puts a separate page back with the pages above only as that was shown', async () => {
    const top = await page('Section');
    const id = await page('Page', top);
    await store.setPageVisibility(top, {visibility: 'members', under: true});
    await share(top, 'ann', {under: true});
    await store.setPageVisibility(id, {ownAccess: true});
    const names = [subjectOf('ann')];
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    expect((await join(id, 'members', names)).status).toBe(409);
    await share(top, 'bo', {under: true});
    expect((await join(id, 'public', names)).status).toBe(409);
    expect(await readers(id)).toEqual([]);
    // Whoever can't manage the page above is only told how many there are.
    await share(id, 'cy', {level: 'write'});
    expect((await join(id, 'public', [...names, subjectOf('bo')], 0, 'cy')).status).toBe(409);
    expect((await join(id, 'public', [], 2, 'cy')).status).toBe(200);
    expect(await readers(id)).toContain('guest');
    await store.setPageVisibility(id, {ownAccess: true});
    expect((await join(id, 'public', [subjectOf('bo'), ...names])).status).toBe(200);
    await store.setPageVisibility(id, {visibility: 'restricted', ownAccess: true});
    expect((await join(id, 'restricted', [])).status).toBe(200);
  });

  it('takes only what makes sense', async () => {
    const id = await page('Page');
    for (const reach of [{names: 'ann', more: 0}, {names: [], more: '0'}, null]) expect((await send('owner', 'PUT', `/api/pages/${id}/visibility`, {ownAccess: false, reach})).status).toBe(400);
    expect((await send('owner', 'PUT', `/api/pages/${id}/visibility`, {ownAccess: true, reach: {names: [], more: 0}})).status).toBe(400);
    expect((await send('owner', 'PUT', `/api/pages/${id}/visibility`, {ownAccess: true, usual: 'members'})).status).toBe(400);
    for (const usual of ['inherit', 'everyone']) expect((await back(id, usual)).status).toBe(400);
    expect((await back(id, 'members', {visibility: 'public'})).status).toBe(400);
  });
});

describe('stopping to share a page', () => {
  const stop = (who: string, id: string) => send<PageVisibilitySettings>(who, 'POST', `/api/pages/${id}/sharing/stop`, {});
  const said = async (id: string, who = 'owner') => (await send<PageSharing>(who, 'GET', `/api/pages/${id}/sharing`)).body.stop;

  it('ends the link, the people and the pages under it, in one step', async () => {
    const top = await page('Garden plan');
    const [under, own] = [await page('Beds', top), await page('Seeds', top)];
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    await share(top, 'ann', {level: 'write', under: true});
    await store.setPageVisibility(own, 'public');
    await store.setPageVisibility(top, {listed: false});
    expect(await said(top)).toEqual({visibility: 'members', usual: true, ends: 'public', above: {names: [], more: 0}, under: {pages: 2, rows: 0}, stay: 1, forms: 0});
    const {status, body} = await stop('owner', top);
    expect([status, body]).toMatchObject([200, {visibility: 'inherit', under: false, listed: false}]);
    expect(await Promise.all([top, under].map(readers))).toEqual([[], []]);
    expect(await store.getPageAcl(top)).toEqual([]);
    // Shared on its own, so only what came from above is gone.
    expect(await readers(own)).toEqual(['ann', 'bo', 'cy', 'stranger', 'guest']);
    expect(await said(top)).toBeUndefined();
    expect((await store.listEdits(top, 1))[0]).toMatchObject({kind: 'page.sharing.stop'});
  });

  it('opens nothing: a page that is closed to members stays closed to them', async () => {
    const pay = await page('Pay', null, 'restricted');
    const under = await page('Salaries', pay);
    await store.setPageVisibility(pay, {visibility: 'restricted', under: true});
    await share(pay, 'ann');
    await store.addMember({subject: subjectOf('cy'), role: 'viewer', status: 'active'});
    expect(await said(pay)).toMatchObject({visibility: 'restricted', usual: false, ends: null, under: {pages: 1, rows: 0}});
    await stop('owner', pay);
    expect(await Promise.all([pay, under].map(readers))).toEqual([[], []]);
  });

  it('leaves members what is usual, and says so where that is every visitor', async () => {
    await store.addMember({subject: subjectOf('cy'), role: 'viewer', status: 'active'});
    const id = await page('Page', null, 'public');
    // Somebody who is a member as well loses nothing on the pages under it.
    const under = await page('Under', id);
    await share(id, 'cy');
    expect(await said(id)).toMatchObject({visibility: 'members', usual: true, ends: 'public', under: {pages: 0, rows: 0}});
    await stop('owner', id);
    expect(await Promise.all([id, under].map(readers))).toEqual([['cy'], ['cy']]);
    await store.updateInstanceConfig({defaultVisibility: 'public'});
    await share(id, 'ann', {level: 'write'});
    expect(await said(id)).toMatchObject({visibility: 'public', usual: true, ends: null});
    await stop('owner', id);
    expect(await readers(id)).toEqual(['ann', 'bo', 'cy', 'stranger', 'guest']);
  });

  it('takes a page out of what is shared above it, and names those people only to who manages them', async () => {
    const top = await page('Section');
    const id = await page('Notes', top);
    await store.setPageVisibility(top, {visibility: 'authenticated', under: true});
    await share(top, 'ann');
    await share(id, 'bo', {level: 'write'});
    expect(await said(id)).toMatchObject({ends: 'authenticated', above: {names: [subjectOf('ann')], more: 0}});
    expect(await said(id, 'bo')).toMatchObject({above: {names: [], more: 1}, you: true});
    expect((await stop('bo', id)).status).toBe(200);
    expect(await readers(id)).toEqual([]);
    expect(await readers(top)).toEqual(['ann', 'bo', 'cy', 'stranger']);
  });

  it('is for whoever may change the page, and never for an agent', async () => {
    const id = await page('Page', null, 'public');
    await share(id, 'bo', {level: 'write'});
    await share(id, 'cy', {level: 'read'});
    const before = [await readers(id), await store.getPageVisibility(id)];
    for (const [who, status] of [['cy', 403], ['stranger', 403], ['guest', 403], ['bo\'s agent', 403], ['owner\'s agent', 403]] as const) expect([who, (await stop(who, id)).status]).toEqual([who, status]);
    const closed = await page('Closed', null, 'restricted');
    expect((await stop('bo', closed)).status).toBe(404);
    expect((await stop('owner', randomUUID())).status).toBe(404);
    expect([await readers(id), await store.getPageVisibility(id)]).toEqual(before);
  });

  it('ends a table\'s link, and says that the link of its form goes on', async () => {
    const id = await page('Sign-ups', null, 'public');
    const {id: database} = await store.createDatabase({pageId: id, name: 'Table', schema: {properties: [], views: [{id: 'form', name: 'Form', type: 'form'}]}} as never);
    const entry = await row(database, 'An entry');
    expect((await send('owner', 'POST', `/api/databases/${database}/views/form/capability`)).status).toBeLessThan(300);
    expect(await said(id)).toMatchObject({forms: 1, under: {pages: 0, rows: 1}});
    // One on a page above counts as long as this page goes with it.
    const top = await page('Top');
    expect((await move('owner', id, top)).status).toBe(200);
    await store.setPageVisibility(id, {visibility: 'inherit'});
    await store.setPageVisibility(top, {visibility: 'public', under: true});
    expect(await said(top)).toMatchObject({forms: 1, under: {pages: 1, rows: 1}});
    await store.setPageVisibility(top, {underForAll: false});
    expect((await said(top))?.forms).toBe(0);
    await store.setPageVisibility(id, {visibility: 'public'});
    await stop('owner', id);
    expect(await readers(entry)).toEqual([]);
  });

  it('does all or nothing', async () => {
    const id = await page('Page', null, 'public');
    await share(id, 'ann');
    const failing = new PageStore({...db, query: db.query.bind(db), close: async () => {}, begin: (fn, options) => (db as Db).begin((tx) => fn({
      ...tx, close: async () => {}, begin: tx.begin.bind(tx), query: async (sql, params) => {
        if (sql.startsWith('DELETE FROM page_acl')) throw new Error('no space');
        return tx.query(sql, params);
      },
    }), options)});
    await expect(failing.stopSharing(id)).rejects.toThrow('no space');
    expect(await store.getPageVisibility(id)).toMatchObject({visibility: 'public'});
    expect(await readers(id)).toContain('ann');
  });
});

it('says on how many pages others lose access by another setting, which the old one doesn\'t bring back', async () => {
  const top = await page('Section');
  const id = await page('Pay', top, 'members');
  const under = [await page('Notes', id), await page('More', id)];
  await store.setPageVisibility(top, {visibility: 'public', under: true});
  await share(top, 'cy');
  await share(under[1], 'cy', {level: 'read'});
  expect(await readers(under[0])).toEqual(['cy']);
  // Of the second page they lose nothing: they were added to it as well.
  expect((await send<PageSharing>('owner', 'GET', `/api/pages/${id}/sharing`)).body.othersLose).toEqual({restricted: {pages: 1, gone: 1}});
  for (const setting of ['restricted', 'members'] as const) {
    await store.setPageVisibility(id, setting, {by: principal('owner')});
    expect(await Promise.all(under.map(readers))).toEqual([[], ['cy']]);
  }
});
