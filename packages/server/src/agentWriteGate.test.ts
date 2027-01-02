/**
 * Agent-PAT write-gate enforcement suite (AGED-2). Server-side teeth for the AGED-1
 * agent-edits policy: an agent PAT may edit a page's CONTENT directly only when the
 * page's resolved mode is exactly `'direct'`; otherwise the direct write 403s with an
 * actionable steer toward the suggestion route. Covers both resolution shapes
 * (instance mode + per-page override), the direct-write provenance path (edit_log +
 * per-block authorship), the always-open suggestion route, the untouched jws path,
 * and the load-bearing fail-safe (any non-`'direct'` value → suggest-mode).
 */

import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import * as Y from 'yjs';
import {
  CLIENT_HEADER,
  FORWARDED_HEADER,
  LOCAL_CREATE_HEADER,
  signIdentity,
  mintIdentityKeypair,
  type AgentEditsPolicy,
  type AgentTokenScope,
  type IdentityKeypair,
  type Jwks,
} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';
import {AGENT_API_SETTING_KEY} from './agentTokens';

const ISS = 'https://account.book.pub';
const OWNER = `${ISS}#owner`;
let store: PageStore;
let dir: string;
let seq = 0;
let kp: IdentityKeypair;
let jwks: Jwks;

const snapshot = () => ({editorjs: {blocks: []}, values: [], names: []});
const snapWith = (blockId: string, text: string) => ({
  editorjs: {blocks: [{id: blockId, type: 'paragraph', data: {text}}]},
  values: [],
  names: [],
});

const idFor = (sub: string): Promise<string> =>
  signIdentity(
    kp.privateKey,
    {
      iss: ISS,
      sub,
      name: sub,
      iat: Math.floor(Date.now() / 1000) - 30,
      exp: Math.floor(Date.now() / 1000) + 3600,
      jti: `jti-${sub}-${Math.random()}`,
    },
    kp.publicJwk.kid,
  );

beforeEach(async () => {
  seq += 1;
  dir = join(tmpdir(), `ob-aged2-${process.pid}-${seq}`);
  rmSync(dir, {recursive: true, force: true});
  store = new PageStore(await PgliteDb.create(dir));
  await store.migrate();
  kp = await mintIdentityKeypair('k1');
  jwks = {keys: [kp.publicJwk]};
  // Claim the instance to OWNER so a PAT bound to OWNER carries owner-level write
  // access (authorize()), and enable the agent API so a PAT resolves at all.
  await store.updateInstanceConfig({ownerSubject: OWNER});
  await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true});
});

afterEach(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});

const app = () => createApp(store, undefined, new PageHub(), {identity: new IdentityService(store, accountKeys(jwks))});
const bearer = (token: string) => ({Authorization: `Bearer ${token}`});
const ownerHeaders = async () => ({'Content-Type': 'application/json', [IDENTITY_HEADER]: await idFor('owner')});
const tick = () => new Promise((r) => setTimeout(r, 25));

async function mintPat(scope: AgentTokenScope = 'write', subject = OWNER): Promise<string> {
  const {generateAgentToken} = await import('./agentTokens');
  const {token, hash, preview} = generateAgentToken();
  await store.createAgentToken({
    name: 'test',
    tokenHash: hash,
    preview,
    subject,
    issuer: ISS,
    scope,
    createdBy: 'test',
    expiresAt: null,
  });
  return token;
}

const putPage = (token: string, id: string, data: unknown = snapshot()) =>
  app().request(`/api/pages/${id}`, {
    method: 'PUT',
    headers: {...bearer(token), 'Content-Type': 'application/json'},
    body: JSON.stringify({name: 'edited', data}),
  });

// ── Resolved suggest-mode → 403 (the two shapes) ────────────────────────────────────

describe('agent-PAT write gate — 403 under resolved suggest (AGED-2)', () => {
  it('instance=suggest (default) + page=inherit → PAT PUT 403s with the suggestion steer', async () => {
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    const before = await store.getPage(id);
    const token = await mintPat();
    const res = await putPage(token, id);
    expect(res.status).toBe(403);
    expect(await store.getPage(id)).toEqual(before); // refusal changes neither content nor revision

    const body = (await res.json()) as {error: string};
    expect(body.error).toContain(`POST /api/pages/${id}/suggestions`);
    expect(body.error).toMatch(/direct edits are disabled/i);
  });

  it('page override=suggest on an instance=direct server → PAT PUT 403s', async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    await store.setPageAgentEdits(id, 'suggest'); // per-page override beats the instance mode
    const token = await mintPat();
    const res = await putPage(token, id);
    expect(res.status).toBe(403);
  });

  it('gates the block-level CRDT save (/updates), the rename (PATCH), properties, upsert POST, and row edit', async () => {
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    const token = await mintPat();
    const h = {...bearer(token), 'Content-Type': 'application/json'};
    const updates = await app().request(`/api/pages/${id}/updates`, {method: 'POST', headers: h, body: JSON.stringify({update: 'AA==', clientId: 1})});
    expect(updates.status).toBe(403);
    const durable = await app().request(`/api/pages/${id}/updates/apply`, {method: 'POST', headers: h, body: JSON.stringify({update: 'AA==', clientId: 1})});
    expect(durable.status).toBe(403);

    const rename = await app().request(`/api/pages/${id}`, {method: 'PATCH', headers: h, body: JSON.stringify({name: 'x'})});
    expect(rename.status).toBe(403);
    const props = await app().request(`/api/pages/${id}/properties`, {method: 'PATCH', headers: h, body: JSON.stringify({properties: {sys_icon: '📄'}})});
    expect(props.status).toBe(403);
    const upsert = await app().request('/api/pages', {method: 'POST', headers: h, body: JSON.stringify({id, name: 'y', data: snapshot()})});
    expect(upsert.status).toBe(403);

    // A row is a page; editing an existing row obeys the row page's mode.
    const dbPage = await store.upsertPage({name: `db-${seq}`, data: snapshot()});
    const db = await store.createDatabase({pageId: dbPage.id, name: 'D'});
    const row = await store.createRow(db.id, {}, undefined);
    const rowEdit = await app().request(`/api/databases/${db.id}/rows/${row.id}`, {method: 'PATCH', headers: h, body: JSON.stringify({name: 'z'})});
    expect(rowEdit.status).toBe(403);
  });

  it('refuses a PAT-driven move on a suggest-mode page', async () => {
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    const res = await app().request(`/api/pages/${id}/move`, {
      method: 'PUT',
      headers: {...bearer(await mintPat()), 'Content-Type': 'application/json'},
      body: JSON.stringify({parentId: null, orderedIds: [id]}),
    });
    expect(res.status).toBe(403);
  });

  it('gates the version-restore route — a restore is a direct content rollback (AGED-2 review)', async () => {
    // Two distinct saves so the pre-save state is captured as a version to target.
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapWith('blk1', 'v1')});
    await store.upsertPage({id, name: `p-${seq}`, data: snapWith('blk1', 'v2')});
    const [version] = await store.listPageVersions(id);
    expect(version).toBeDefined();

    // instance default suggest + page inherit → a write-PAT must NOT roll the page back directly.
    const token = await mintPat();
    const res = await app().request(`/api/pages/${id}/versions/${version.id}/restore`, {
      method: 'POST',
      headers: bearer(token),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as {error: string};
    expect(body.error).toContain(`POST /api/pages/${id}/suggestions`);
    expect(body.error).toMatch(/direct edits are disabled/i);
  });
});

// ── Resolved direct-mode → allowed + provenance ─────────────────────────────────────

describe('agent-PAT write gate — allowed under resolved direct (AGED-2)', () => {
  it('instance=direct + page=inherit → PAT PUT succeeds', async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    const token = await mintPat();
    const res = await putPage(token, id);
    expect(res.status).toBe(200);
  });

  it('page override=direct on an instance=suggest server → PAT PUT succeeds', async () => {
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    await store.setPageAgentEdits(id, 'direct'); // per-page opt-in on a suggest instance
    const token = await mintPat();
    const res = await putPage(token, id);
    expect(res.status).toBe(200);
  });

  it('instance=direct → a PAT may restore a prior version (AGED-2 review)', async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapWith('blk1', 'v1')});
    await store.upsertPage({id, name: `p-${seq}`, data: snapWith('blk1', 'v2')});
    const [version] = await store.listPageVersions(id);
    const res = await app().request(`/api/pages/${id}/versions/${version.id}/restore`, {
      method: 'POST',
      headers: bearer(await mintPat()),
    });
    expect(res.status).toBe(200);
  });

  it('a direct PAT write lands the PAT subject in the edit log AND per-block authors', async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    const token = await mintPat();
    const res = await putPage(token, id, snapWith('blk1', 'agent wrote this'));
    expect(res.status).toBe(200);

    // Per-block authorship (pages.data.authors): the changed block credits the PAT's
    // bound subject (OWNER) — NOT '' (which is what verifiedSubject would stamp).
    const page = await store.getPage(id);
    const authors = new Map((page?.data as {authors?: Array<[string, string]>}).authors ?? []);
    expect(authors.get('blk1')).toBe(OWNER);

    // Edit log: a page.save entry attributed to the PAT subject, recorded verified_via='pat'.
    await tick(); // logEdit is fire-after-commit
    const edits = await store.listEdits(id);
    expect(edits.some((e) => e.kind === 'page.save' && e.authorSubject === OWNER)).toBe(true);
  });
});

// ── Suggestion route stays open in BOTH modes ───────────────────────────────────────

describe('suggestion route is never gated for a PAT (AGED-2)', () => {
  const createSuggestion = (token: string, id: string) =>
    app().request(`/api/pages/${id}/suggestions`, {
      method: 'POST',
      headers: {...bearer(token), 'Content-Type': 'application/json'},
      body: JSON.stringify({
        authorKind: 'ai',
        authorName: 'agent',
        kind: 'replace-text',
        target: {blockId: 'blk1'},
        before: 'old',
        after: 'new',
        payload: {},
      }),
    });

  it('a PAT may create a suggestion under resolved suggest-mode', async () => {
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    const res = await createSuggestion(await mintPat(), id);
    expect(res.status).toBe(201);
  });

  it('a PAT may create a suggestion under resolved direct-mode too', async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    const res = await createSuggestion(await mintPat(), id);
    expect(res.status).toBe(201);
  });
});

// ── The gate never touches a human (jws) principal ──────────────────────────────────

describe('jws writes are NEVER gated by the agent-edits policy (AGED-2)', () => {
  it('a jws owner PUT succeeds even on a suggest-mode page', async () => {
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    // instance default suggest + page inherit → a PAT would 403 here; a human must not.
    const res = await app().request(`/api/pages/${id}`, {
      method: 'PUT',
      headers: await ownerHeaders(),
      body: JSON.stringify({name: 'human edit', data: snapshot()}),
    });
    expect(res.status).toBe(200);
  });
});

// ── Load-bearing fail-safe: only EXACT 'direct' permits a direct write ───────────────

describe('fail-safe — any non-"direct" resolved value denies (AGED-2)', () => {
  it('a corrupted/garbage page policy value falls to suggest-mode (403), never direct', async () => {
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    // Simulate a corrupted row / an unexpected enum value the resolver can't map.
    await store.setPageAgentEdits(id, 'garbage' as AgentEditsPolicy);
    const token = await mintPat();
    const res = await putPage(token, id);
    expect(res.status).toBe(403);
  });

  it('an explicit inherit policy with a suggest instance stays suggest-mode (403)', async () => {
    const {id} = await store.upsertPage({name: `p-${seq}`, data: snapshot()});
    await store.setPageAgentEdits(id, 'inherit'); // the resolver must not treat inherit as direct
    const res = await putPage(await mintPat(), id);
    expect(res.status).toBe(403);
  });
});

// ── The block that says which web page a page was saved from ─────────────────────────

describe('agent-PAT write gate — the source block of a page saved from the web', () => {
  type Blocks = Array<Record<string, unknown>>;
  const source = {id: 'web-source-1', type: 'callout', text: [{t: 'The Shed Papers'}]};
  const body = {id: 'body', type: 'paragraph', text: [{t: 'Moss'}]};
  const saved = (...blocks: Blocks) => ({...snapshot(), editor: 'blocks', blockdoc: {blocks}});
  const blocksOf = async (id: string) => ((await store.getPage(id))!.data.blockdoc as {blocks: Blocks}).blocks.map((block) => block.id);
  const make = async () => {
    const page = await store.upsertPage({name: 'Moss', data: saved(source, body)});
    const token = await mintPat();
    const post = (path: string, data: unknown) => app().request(`/api/pages/${page.id}/${path}`, {method: 'POST', headers: {...bearer(token), 'Content-Type': 'application/json'}, body: JSON.stringify(data)});
    return {page, token, post};
  };
  const put = async (headers: Record<string, string>, id: string, data: unknown, more: Record<string, unknown> = {}) =>
    app().request(`/api/pages/${id}`, {method: 'PUT', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify({name: 'Moss', data, expectedRev: (await store.getPage(id))!.rev, ...more})});

  it('Direct: every write that changes, moves or drops it is refused, and others go through', async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const {page, token} = await make();
    for (const replace of [false, true]) {
      for (const data of [saved(body), saved(), saved({...source, text: [{t: 'Mine'}]}, body), saved({...source, type: 'paragraph'}, body), snapWith('n', 'All new')]) {
        const res = await put(bearer(token), page.id, data, {replace});
        expect(res.status, JSON.stringify([replace, data])).toBe(403);
        expect(((await res.json()) as {error: string}).error).toMatch(/A person can\. .*read the page again/);
      }
      const res = await put(bearer(token), page.id, saved(body, source), {replace});
      expect(res.status).toBe(403);
      expect(((await res.json()) as {error: string}).error).toMatch(/moved past the note at the top/);
    }
    expect(await blocksOf(page.id)).toEqual(['web-source-1', 'body']);
    expect((await put(bearer(token), page.id, saved(source, {...body, text: [{t: 'Fern'}]}, {...body, id: 'more'}))).status).toBe(200);
    expect(await blocksOf(page.id)).toEqual(['web-source-1', 'body', 'more']);
    // A person still can, and an agent can't bring back a version from before that.
    const headers = await ownerHeaders();
    expect((await put(headers, page.id, saved({...source, text: [{t: 'From a friend'}]}, body))).status).toBe(200);
    const [version] = await store.listPageVersions(page.id);
    const restore = (who: Record<string, string>) => app().request(`/api/pages/${page.id}/versions/${version.id}/restore`, {method: 'POST', headers: who});
    expect((await restore(bearer(token))).status).toBe(403);
    expect((await restore(headers)).status).toBe(200);
    expect((await put(headers, page.id, saved(body))).status).toBe(200);
    expect(await blocksOf(page.id)).toEqual(['body']);
  });

  it('Direct: an update to the document is checked, and the live channel is closed to agents there', async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const {page, post} = await make();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(((await store.getPage(page.id))!.data.blockdoc as {update: string}).update, 'base64'));
    const update = (change: () => void) => {
      const before = Y.encodeStateVector(doc);
      change();
      return Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64');
    };
    const more = update(() => (doc.getArray<Y.Map<unknown>>('blocks').get(1).get('text') as Y.Text).insert(0, 'Green '));
    expect((await post('updates', {update: more})).status).toBe(403);
    expect((await post('updates/apply', {update: more})).status).toBe(204);
    const drop = update(() => doc.getArray('blocks').delete(0));
    for (const path of ['updates', 'updates/apply']) expect((await post(path, {update: drop})).status, path).toBe(403);
    expect(await blocksOf(page.id)).toEqual(['web-source-1', 'body']);
  });

  it('Suggest: a proposal to change it is refused too', async () => {
    const {page, post} = await make();
    const file = (payload: Record<string, unknown>, target = {}) => post('suggestions', {authorKind: 'ai', authorName: 'x', kind: 'delete', target, before: '', after: '', payload});
    for (const payload of [{applyKind: 'delete_block', blockId: 'web-source-1'}, {applyKind: 'update_block', blockId: 'web-source-1', text: 'Mine'}, {applyKind: 'move_block', blockId: 'web-source-1', index: 1}, {applyKind: 'insert_blocks', parentId: 'web-source-1', blocks: []}]) {
      expect((await file(payload)).status, JSON.stringify(payload)).toBe(403);
    }
    expect((await file({}, {blockId: 'web-source-1'})).status).toBe(403);
    // An id is text, and nothing else is taken for one.
    for (const payload of [{applyKind: 'delete_block', blockId: ['web-source-1']}, {applyKind: 'insert_blocks', parentId: ['web-source-1'], blocks: []}]) {
      expect((await file(payload)).status, JSON.stringify(payload)).toBe(400);
    }
    const past = await file({applyKind: 'move_block', blockId: 'body', index: 0});
    expect([past.status, await past.json()]).toEqual([403, {error: expect.stringMatching(/moved past the note at the top/)}]);
    expect((await file({applyKind: 'delete_block', blockId: 'body'}, {blockId: 'body'})).status).toBe(201);
    expect(await store.listSuggestions(page.id)).toHaveLength(1);
    // A person may suggest it.
    const person = await app().request(`/api/pages/${page.id}/suggestions`, {method: 'POST', headers: await ownerHeaders(), body: JSON.stringify({authorKind: 'human', authorName: 'x', kind: 'delete', target: {blockId: 'web-source-1'}, before: '', after: '', payload: {applyKind: 'delete_block', blockId: 'web-source-1'}})});
    expect(person.status).toBe(201);
  });
});

// ── What a connector without a token may do ──────────────────────────────────────────

describe('a caller without a token asks whether it may create pages', () => {
  const ask = async (headers: Record<string, string> = {}) => {
    const res = await app().request('/api/comments', {method: 'POST', headers: {[CLIENT_HEADER]: '1', ...headers}});
    return [res.status, res.headers.get(LOCAL_CREATE_HEADER)];
  };
  it('yes only where it may, and never over the internet or for a token', async () => {
    // Somebody owns this library, so no guest may create pages, whatever the setting says.
    await store.updateInstanceConfig({guestAccess: 'write'});
    expect((await ask())[1]).toBeNull();
    expect(await ask(bearer(await mintPat()))).toEqual([404, null]);
    // One that nobody owns.
    await store.close();
    store = new PageStore(await PgliteDb.create(join(dir, 'unowned')));
    await store.migrate();
    await store.updateInstanceConfig({guestAccess: 'write'});
    expect(await ask()).toEqual([404, '1']);
    expect((await ask({[FORWARDED_HEADER]: '1'}))[1]).toBeNull();
    process.env.OPENBOOK_REQUIRE_REMOTE_FLAG = '1';
    try {
      expect((await ask())[1]).toBeNull();
    } finally {
      delete process.env.OPENBOOK_REQUIRE_REMOTE_FLAG;
    }
    for (const guestAccess of ['read', 'off'] as const) {
      await store.updateInstanceConfig({guestAccess});
      expect((await ask())[1], guestAccess).toBeNull();
    }
  });
});

// ── Files: taken under Suggest too, but they wait ───────────────────────────────────

describe('a file that an agent uploads', () => {
  let files = 0;
  /** Each file is a new one: the same bytes uploaded twice are one file. */
  const send = (headers: Record<string, string>, pageId: string, json = false) => {
    const bytes = new Uint8Array([137, 80, 78, 71, files += 1]);
    return app().request(`/api/assets?pageId=${encodeURIComponent(pageId)}`, {
      method: 'POST', headers: {...headers, 'Content-Type': json ? 'application/json' : 'image/png'},
      body: json ? JSON.stringify({data: Buffer.from(bytes).toString('base64'), mime: 'image/png'}) : bytes,
    });
  };
  /** Whether somebody who isn't signed in can open the file that an upload made. */
  const open = async (upload: Response) => {
    expect(upload.status).toBe(201);
    const {id, held} = await upload.json() as {id: string; held?: true};
    const path = `/api/assets/${id}`;
    expect((await app().request(path, {headers: await ownerHeaders()})).status).toBe(200);
    const isOpen = (await app().request(path)).status === 200;
    expect(held).toBe(isOpen ? undefined : true); // the answer says so
    return isOpen;
  };
  const page = async (mode: AgentEditsPolicy = 'inherit') => {
    const {id} = await store.upsertPage({name: 'Plan', data: snapshot()});
    await store.setPageVisibility(id, 'public');
    await store.setPageAgentEdits(id, mode);
    return id;
  };

  it.each([
    ['suggest', 'direct', false], ['inherit', 'suggest', false], ['direct', 'suggest', true], ['inherit', 'direct', true],
  ] as const)('on a page set to %s in a library set to %s: open at once is %s, and for a person always', async (mode, library, atOnce) => {
    await store.updateInstanceConfig({agentEdits: library});
    const id = await page(mode);
    const token = bearer(await mintPat());
    for (const json of [false, true]) {
      expect(await open(await send(token, id, json))).toBe(atOnce);
      expect(await open(await send(await ownerHeaders(), id, json))).toBe(true);
    }
  });

  it.each(['suggest', 'direct'] as const)('is refused under %s where the person behind the key may not write, for a key that only reads, and in the trash', async (mode) => {
    const id = await page(mode);
    await store.setPageVisibility(id, 'restricted');
    await store.setPageAcl(id, {subject: `${ISS}#reader`, level: 'read'});
    const status = async (scope: AgentTokenScope, sub: string) => (await send(bearer(await mintPat(scope, `${ISS}#${sub}`)), id)).status;
    expect(await status('write', 'stranger')).toBe(404);
    expect(await status('write', 'reader')).toBe(403);
    expect(await status('read', 'owner')).toBe(403);
    await store.deletePage(id);
    expect(await status('write', 'owner')).toBe(409);
    expect(await store.assetStorageBytes()).toBe(0);
  });

  it('follows the page a row belongs to, and waits on a page the agent made itself', async () => {
    await store.updateInstanceConfig({agentEdits: 'direct'});
    const host = await page('suggest');
    const database = await store.createDatabase({pageId: host});
    const [row, own] = [await store.createRow(database.id, {}), await store.createRow(database.id, {})];
    for (const {id} of [row, own]) await store.setPageVisibility(id, 'public');
    await store.setPageAgentEdits(own.id, 'direct');
    const token = bearer(await mintPat());
    expect(await open(await send(token, row.id))).toBe(false);
    expect(await open(await send(token, own.id))).toBe(true);
    // A database's page set to Direct says nothing about its rows.
    await store.updateInstanceConfig({agentEdits: 'suggest'});
    await store.setPageAgentEdits(host, 'direct');
    expect(await open(await send(token, row.id))).toBe(false);

    const made = await app().request('/api/pages', {method: 'POST', headers: {...token, 'Content-Type': 'application/json'}, body: JSON.stringify({name: 'Mine', data: snapshot()})});
    const {id} = await made.json() as {id: string};
    await store.setPageVisibility(id, 'public');
    expect(await open(await send(token, id))).toBe(false);
  });

  it('is judged when it is stored, not when the upload began', async () => {
    const put = store.putAssetAndRef.bind(store);
    /** What happens while the bytes are on their way, after the request was let in. */
    const during = async (id: string, change: () => Promise<unknown>, sub = 'owner') => {
      const token = bearer(await mintPat('write', `${ISS}#${sub}`));
      const spy = vi.spyOn(store, 'putAssetAndRef').mockImplementationOnce(async (...args) => { await change(); return put(...args); });
      const res = await send(token, id);
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
      return res;
    };
    const id = await page('direct');
    expect(await open(await during(id, () => store.setPageAgentEdits(id, 'suggest')))).toBe(false);
    expect(await open(await during(id, () => store.setPageAgentEdits(id, 'direct')))).toBe(true);
    await store.setPageAgentEdits(id, 'inherit');
    await store.updateInstanceConfig({agentEdits: 'direct'});
    expect(await open(await during(id, () => store.updateInstanceConfig({agentEdits: 'suggest'})))).toBe(false);

    const before = await store.assetStorageBytes();
    const refused = async (change: () => Promise<unknown>, sub?: string) => (await during(id, change, sub)).status;
    expect(await refused(async () => { for (const token of await store.listAgentTokens()) await store.revokeAgentToken(token.id); })).toBe(401);
    expect(await refused(async () => { await store.setSetting(AGENT_API_SETTING_KEY, {enabled: false}); })).toBe(401);
    await store.setSetting(AGENT_API_SETTING_KEY, {enabled: true});
    await store.setPageVisibility(id, 'restricted');
    const share = (level: 'read' | 'write') => store.setPageAcl(id, {subject: `${ISS}#writer`, level});
    await share('write');
    expect(await refused(() => share('read'), 'writer')).toBe(403);
    await share('write');
    expect(await refused(() => store.removePageAcl(id, {subject: `${ISS}#writer`}), 'writer')).toBe(404);
    expect(await refused(() => store.deletePage(id))).toBe(409);
    expect(await store.assetStorageBytes()).toBe(before);

    // The same for a share that comes from a page above, two pages up.
    const top = await page();
    const {id: middle} = await store.upsertPage({name: 'Middle', data: snapshot(), parentId: top});
    const {id: under} = await store.upsertPage({name: 'Under', data: snapshot(), parentId: middle});
    const above = (level: 'read' | 'write') => store.setPageAcl(top, {subject: `${ISS}#writer`, level, under: true});
    const fromAbove = async (change: () => Promise<unknown>) => { await above('write'); return (await during(under, change, 'writer')).status; };
    expect(await fromAbove(async () => undefined)).toBe(201);
    const stored = await store.assetStorageBytes();
    expect(await fromAbove(() => above('read'))).toBe(403);
    expect(await fromAbove(() => store.removePageAcl(top, {subject: `${ISS}#writer`}))).toBe(404);
    expect(await fromAbove(() => store.setPageVisibility(middle, {ownAccess: true}))).toBe(404);
    expect(await store.assetStorageBytes()).toBe(stored);
  });

  it('waits when its tool asks for that, for an agent without a token', async () => {
    const id = await page('suggest');
    const headers = {...await ownerHeaders(), 'Content-Type': 'image/png'};
    const res = await app().request(`/api/assets?pageId=${id}&hold=1`, {method: 'POST', headers, body: 'a picture'});
    expect(await open(res)).toBe(false);
    // One that anybody can open already stays open.
    expect(await open(await app().request(`/api/assets?pageId=${id}`, {method: 'POST', headers, body: 'a picture'}))).toBe(true);
    expect(await open(await app().request(`/api/assets?pageId=${id}&hold=1`, {method: 'POST', headers, body: 'a picture'}))).toBe(true);
  });

  it('is no edit of the page while it waits, and only its reviewers hear of it', async () => {
    const id = await page('suggest');
    const token = bearer(await mintPat());
    expect(await open(await send(token, id))).toBe(false);
    const kinds = async (query: string, headers: Record<string, string> = {}) =>
      (await (await app().request(`/api/pages/${id}/edits${query}`, {headers})).json() as Array<{kind: string}>).map(({kind}) => kind).filter((kind) => kind.endsWith('.upload'));
    await expect.poll(async () => kinds('?review=1', await ownerHeaders())).toEqual(['suggestion.upload']);
    expect(await kinds('', await ownerHeaders())).toEqual([]);
    expect(await kinds('?review=1')).toEqual([]);
    await store.setPageAgentEdits(id, 'direct');
    expect(await open(await send(token, id))).toBe(true);
    await expect.poll(async () => kinds('')).toEqual(['asset.upload']);
  });

  it('is refused for something that is no page', async () => {
    const token = bearer(await mintPat());
    for (const id of ['', 'plan', '../x', '\u0000', '%', '\'', 'x'.repeat(5000), '00000000-0000-4000-8000-000000000000']) {
      for (const headers of [token, await ownerHeaders()]) {
        const {status} = await send(headers, id);
        expect([400, 404], `${JSON.stringify(id.slice(0, 40))} ${status}`).toContain(status);
        // Nor can it be read.
        if (id) expect((await app().request(`/api/pages/${encodeURIComponent(id)}`, {headers})).status, JSON.stringify(id.slice(0, 40))).toBe(404);
      }
    }
    expect(await store.assetStorageBytes()).toBe(0);
  });
});
