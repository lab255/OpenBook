/**
 * Per-principal gating of the AI + maintenance subsystems (OB-190 follow-up,
 * Sasha's security review). These routes live OUTSIDE the core content-route
 * gate, but on a shared instance with AI enabled they could still leak across
 * the per-page access model:
 *
 *  - `POST /api/ai/search` ranks across EVERY indexed page → results must be
 *    filtered to the pages the caller may read (no restricted/members snippets).
 *  - `POST /api/agent/chat` injects the viewed page as ambient context → that
 *    fetch must be access-gated (`getPageFor`), not raw.
 *  - `POST /api/ai/index` rebuilds the whole-workspace index → owner/admin only.
 *  - `GET/POST /api/backups*` expose the backup folder/counts and trigger
 *    snapshot work → owner/admin only.
 *
 * Scope assumption: AI is off/mock by default and, when enabled, is normally an
 * operator feature; we still default to GATING (the safe posture) so a shared
 * instance can't be turned into a cross-page read oracle.
 */

import {mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  FORWARDED_HEADER,
  LOCAL_OWNER_HEADER,
  guestPrincipal,
  signIdentity,
  mintIdentityKeypair,
  type AiProvider,
  type IdentityClaims,
  type IdentityKeypair,
  type Jwks,
  type Principal,
  WEB_SOURCE_LIST_NOTE,
} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';
import {AiService} from './ai/service';
import {ReplyCancellation} from './ai/replyCancellation';
import {AgentRunner} from './ai/agent';
import {PendingApprovals} from './ai/approvals';
import {AnthropicEngine, LlamaEngine, MlxEngine, OpenAiCompatEngine, type AiEngine} from './ai/providers';
import {BackupScheduler} from './backups';
import {IdentityService} from './instanceConfig';
import {accountKeys} from './testUtils/accountKeys';
import {IDENTITY_HEADER} from './principal';

const ISS = 'https://account.book.pub';
const LOCAL_OWNER_SECRET = 'ai-gating-local-owner-secret';
const FORWARDED_HEADERS = {[FORWARDED_HEADER]: '1'};
const LOCAL_OWNER_HEADERS = {[LOCAL_OWNER_HEADER]: LOCAL_OWNER_SECRET};
let store: PageStore;
let db: PgliteDb;
let dir: string;
let backupDir: string;
let seq = 0;
let kp: IdentityKeypair;
let jwks: Jwks;

const snapshot = () => ({editorjs: {blocks: []}, values: [], names: []});

const idFor = (sub: string, over: Partial<IdentityClaims> = {}): Promise<string> =>
  signIdentity(
    kp.privateKey,
    {
      iss: ISS,
      sub,
      name: sub,
      iat: Math.floor(Date.now() / 1000) - 30,
      exp: Math.floor(Date.now() / 1000) + 3600,
      jti: `jti-${sub}-${Math.random()}`,
      ...over,
    },
    kp.publicJwk.kid,
  );

const principal = (sub: string): Principal => ({
  kind: 'user',
  subject: `${ISS}#${sub}`,
  issuer: ISS,
  name: sub,
  verifiedVia: 'jws',
});

const aiService = () => new AiService(db, join(dir, 'models'));

const appWith = (opts: {ai?: AiService; backups?: BackupScheduler; localOwnerSecret?: string; appStarted?: boolean} = {}) =>
  createApp(store, opts.ai, new PageHub(), {
    identity: new IdentityService(store, accountKeys(jwks)),
    backups: opts.backups,
    localOwnerSecret: opts.localOwnerSecret, appStarted: opts.appStarted,
  });

/** Trust the dev issuer + claim the instance under `${ISS}#owner` (no claimOwnership
 *  downgrade — guestAccess stays at the default so public pages stay guest-readable). */
const claim = () => store.updateInstanceConfig({ownerSubject: `${ISS}#owner`});

const post = (app: ReturnType<typeof appWith>, path: string, body: unknown, jws?: string, extraHeaders: Record<string, string> = {}) =>
  app.request(path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...(jws ? {[IDENTITY_HEADER]: jws} : {}), ...extraHeaders},
    body: JSON.stringify(body),
  });

const get = (app: ReturnType<typeof appWith>, path: string, jws?: string, headers: Record<string, string> = {}) =>
  app.request(path, {headers: {'X-OpenBook-Client': '1', ...(jws ? {[IDENTITY_HEADER]: jws} : {}), ...headers}});

const put = (app: ReturnType<typeof appWith>, path: string, body: unknown, jws?: string, extraHeaders: Record<string, string> = {}) =>
  app.request(path, {
    method: 'PUT',
    headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...(jws ? {[IDENTITY_HEADER]: jws} : {}), ...extraHeaders},
    body: JSON.stringify(body),
  });

const patch = (app: ReturnType<typeof appWith>, path: string, body: unknown, jws?: string, extraHeaders: Record<string, string> = {}) =>
  app.request(path, {
    method: 'PATCH',
    headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1', ...(jws ? {[IDENTITY_HEADER]: jws} : {}), ...extraHeaders},
    body: JSON.stringify(body),
  });

const del = (app: ReturnType<typeof appWith>, path: string, jws?: string, extraHeaders: Record<string, string> = {}) =>
  app.request(path, {
    method: 'DELETE',
    headers: {'X-OpenBook-Client': '1', ...(jws ? {[IDENTITY_HEADER]: jws} : {}), ...extraHeaders},
  });

beforeEach(async () => {
  seq += 1;
  dir = join(tmpdir(), `ob-aigate-${process.pid}-${seq}`);
  backupDir = join(tmpdir(), `ob-aigate-backups-${process.pid}-${seq}`);
  rmSync(dir, {recursive: true, force: true});
  rmSync(backupDir, {recursive: true, force: true});
  db = await PgliteDb.create(dir);
  store = new PageStore(db);
  await store.migrate();
  kp = await mintIdentityKeypair('k1');
  jwks = {keys: [kp.publicJwk]};
});

afterEach(async () => {
  await store.close();
  rmSync(dir, {recursive: true, force: true});
  rmSync(backupDir, {recursive: true, force: true});
});

describe('ai/search results are filtered per principal', () => {
  // A shared, distinctive token in every page TITLE so one query matches them all;
  // visibility/ACL then decides who actually gets each snippet back.
  const TOKEN = 'zebraql';
  let pub: string;
  let mem: string;
  let restr: string;

  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#admin`, role: 'admin', status: 'active'});
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    pub = (await store.upsertPage({name: `${TOKEN}-public-${seq}`, data: snapshot()})).id;
    mem = (await store.upsertPage({name: `${TOKEN}-members-${seq}`, data: snapshot()})).id;
    restr = (await store.upsertPage({name: `${TOKEN}-restricted-${seq}`, data: snapshot()})).id;
    await store.setPageVisibility(pub, 'public');
    await store.setPageVisibility(mem, 'members');
    await store.setPageVisibility(restr, 'restricted');
    await store.setPageAcl(restr, {subject: `${ISS}#granted`, level: 'read'});
  });

  const searchIds = async (app: ReturnType<typeof appWith>, jws?: string): Promise<string[]> => {
    const res = await post(app, '/api/ai/search', {query: TOKEN, limit: 25}, jws);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {results: Array<{pageId: string}>};
    return body.results.map((r) => r.pageId);
  };

  it('the owner sees every matching page', async () => {
    const app = appWith({ai: aiService()});
    const ids = await searchIds(app, await idFor('owner'));
    expect(new Set(ids)).toEqual(new Set([pub, mem, restr]));
  });

  it('a member viewer sees public + members but NOT the restricted page', async () => {
    const app = appWith({ai: aiService()});
    const ids = await searchIds(app, await idFor('viewer'));
    expect(ids).toContain(pub);
    expect(ids).toContain(mem);
    expect(ids).not.toContain(restr);
  });

  it('a jws non-member sees only the public page (no members/restricted snippets)', async () => {
    const app = appWith({ai: aiService()});
    const ids = await searchIds(app, await idFor('stranger'));
    expect(ids).toEqual([pub]);
  });

  it('an ACL grantee sees the restricted page it was shared, but not the members page', async () => {
    const app = appWith({ai: aiService()});
    const ids = await searchIds(app, await idFor('granted'));
    expect(ids).toContain(pub);
    expect(ids).toContain(restr);
    expect(ids).not.toContain(mem);
  });

  it('an anonymous guest sees only the public page', async () => {
    const app = appWith({ai: aiService()});
    const ids = await searchIds(app); // no identity → guest
    expect(ids).toEqual([pub]);
  });
});

describe('ai/index (global rebuild) is owner/admin-gated', () => {
  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#admin`, role: 'admin', status: 'active'});
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    await store.upsertPage({name: `idx-${seq}`, data: snapshot()});
  });

  it('owner + admin may rebuild; a viewer, non-member, and guest are denied (403)', async () => {
    const app = appWith({ai: aiService()});
    expect((await post(app, '/api/ai/index', {}, await idFor('owner'))).status).toBe(200);
    expect((await post(app, '/api/ai/index', {}, await idFor('admin'))).status).toBe(200);
    expect((await post(app, '/api/ai/index', {}, await idFor('viewer'))).status).toBe(403);
    expect((await post(app, '/api/ai/index', {}, await idFor('stranger'))).status).toBe(403);
    expect((await post(app, '/api/ai/index', {})).status).toBe(403); // guest
  });
});

describe('agent/chat ambient page context is access-gated', () => {
  let restr: string;

  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    restr = (await store.upsertPage({name: `secret-${seq}`, data: snapshot()})).id;
    await store.setPageVisibility(restr, 'restricted');
  });

  it('getPageFor — the accessor the route now uses — hides the page from a non-member', async () => {
    // The raw store still has the page; the access-aware accessor gates it. This is
    // exactly the swap the route makes when building the agent's ambient context.
    expect(await store.getPage(restr)).not.toBeNull();
    expect(await store.getPageFor(principal('owner'), restr)).not.toBeNull();
    expect(await store.getPageFor(principal('stranger'), restr)).toBeNull();
    expect(await store.getPageFor(principal('viewer'), restr)).toBeNull(); // member, but not a grantee
  });

  it('a member who may not open the page can still chat from it — without page context', async () => {
    // provider 'off' → the run exercises the (now access-gated) context build, then
    // streams a clean error+done frame. The request must not 404 or surface the page.
    const app = appWith({ai: aiService()});
    const res = await post(
      app,
      '/api/agent/chat',
      {messages: [{role: 'user', content: 'summarise this'}], pageId: restr},
      await idFor('viewer'),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('"done":true');
  });
});

describe('backup routes are owner/admin-gated', () => {
  let app: ReturnType<typeof appWith>;

  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#admin`, role: 'admin', status: 'active'});
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    await store.upsertPage({name: `bk-${seq}`, data: snapshot()});
    app = appWith({backups: new BackupScheduler(store, {defaultDir: backupDir})});
  });

  it('GET status is served to owner/admin and withheld (403) from viewer/non-member/guest', async () => {
    expect((await get(app, '/api/backups', await idFor('owner'))).status).toBe(200);
    expect((await get(app, '/api/backups', await idFor('admin'))).status).toBe(200);
    expect((await get(app, '/api/backups', await idFor('viewer'))).status).toBe(403);
    expect((await get(app, '/api/backups', await idFor('stranger'))).status).toBe(403);
    expect((await get(app, '/api/backups')).status).toBe(403); // guest
  });

  it('POST run is owner/admin-gated (no unauthorized snapshot DoS)', async () => {
    expect((await post(app, '/api/backups/run', {cadence: 'daily'}, await idFor('owner'))).status).toBe(200);
    expect((await post(app, '/api/backups/run', {cadence: 'daily'}, await idFor('admin'))).status).toBe(200);
    expect((await post(app, '/api/backups/run', {cadence: 'daily'}, await idFor('viewer'))).status).toBe(403);
    expect((await post(app, '/api/backups/run', {cadence: 'daily'}, await idFor('stranger'))).status).toBe(403);
    expect((await post(app, '/api/backups/run', {cadence: 'daily'})).status).toBe(403); // guest
  });
});

describe('POST /api/pages closes the existence oracle (N6)', () => {
  let restr: string;

  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    restr = (await store.upsertPage({name: `oracle-${seq}`, data: snapshot()})).id;
    await store.setPageVisibility(restr, 'restricted');
  });

  it('a non-creator gets the SAME 403 for an existing-private id and a nonexistent id', async () => {
    const app = appWith();
    const existing = await post(app, '/api/pages', {id: restr, name: 'x', data: snapshot()}, await idFor('viewer'));
    const missing = await post(app, '/api/pages', {id: crypto.randomUUID(), name: 'x', data: snapshot()}, await idFor('viewer'));
    expect(existing.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(existing.status).toBe(missing.status); // indistinguishable → no oracle
  });

  it('the owner still updates an existing page and creates a new one', async () => {
    const app = appWith();
    expect((await post(app, '/api/pages', {id: restr, name: 'renamed', data: snapshot()}, await idFor('owner'))).status).toBe(201);
    expect((await post(app, '/api/pages', {name: `fresh-${seq}`, data: snapshot()}, await idFor('owner'))).status).toBe(201);
  });
});

// ── AI + plugin host-sensitive mutations are owner-gated (audit P0-5) ────────
//
// `PUT /api/ai/config` (provider + API keys), `POST /api/ai/models/download`
// (caller-supplied URL fetched onto the server's disk), and workspace-shared
// skills affect the host or every user's agent. They require the real instance
// owner, as do plugin mutations (installed plugin source runs in every client).
// Source-bearing LIST routes retain their separate `requireCreate` read gate.

describe('AI mutation routes are instance-owner-gated (P0-5)', () => {
  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#admin`, role: 'admin', status: 'active'});
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
  });

  it('PUT /api/ai/config rejects a forwarded guest and non-owner roles; owner may write', async () => {
    const app = appWith({ai: aiService()});
    const body = {provider: 'mock'};
    expect((await put(app, '/api/ai/config', body, await idFor('owner'))).status).toBe(200);
    expect((await put(app, '/api/ai/config', body, await idFor('admin'))).status).toBe(403);
    expect((await put(app, '/api/ai/config', body, await idFor('viewer'))).status).toBe(403);
    expect((await put(app, '/api/ai/config', body, await idFor('stranger'))).status).toBe(403);
    expect((await put(app, '/api/ai/config', body, undefined, FORWARDED_HEADERS)).status).toBe(403);
  });

  it('POST /api/ai/models/download rejects a forwarded guest (no untrusted server-side fetch)', async () => {
    const app = appWith({ai: aiService()});
    // A dead-port URL: the route answers immediately with the download state and
    // the background fetch fails harmlessly — no real network in the allowed case.
    const body = {url: 'http://127.0.0.1:9/model.gguf'};
    expect((await post(app, '/api/ai/models/download', body, await idFor('viewer'))).status).toBe(403);
    expect((await post(app, '/api/ai/models/download', body, await idFor('stranger'))).status).toBe(403);
    expect((await post(app, '/api/ai/models/download', body, undefined, FORWARDED_HEADERS)).status).toBe(403);
    expect((await post(app, '/api/ai/models/download', body, await idFor('owner'))).status).toBe(200);
  });

  it('only the person at the library\'s computer downloads a model', async () => {
    const body = {url: 'http://127.0.0.1:9/model.gguf'};
    const download = async (app: ReturnType<typeof appWith>, jws?: string, headers?: Record<string, string>) =>
      (await post(app, '/api/ai/models/download', body, jws, headers)).status;
    const owner = await idFor('owner');
    const app = appWith({ai: aiService(), localOwnerSecret: LOCAL_OWNER_SECRET, appStarted: true});
    expect(await download(app, owner)).toBe(403);
    expect(await download(app, owner, FORWARDED_HEADERS)).toBe(403);
    expect(await download(app, undefined, LOCAL_OWNER_HEADERS)).toBe(200);
    // Without the app its owner does, but not through the web address.
    expect(await download(appWith({ai: aiService()}), owner, FORWARDED_HEADERS)).toBe(403);
  });

  it('PUT /api/ai/skills rejects a forwarded guest; owner may create a skill', async () => {
    const app = appWith({ai: aiService()});
    const skill = {skill: {name: 'test-skill', description: 'd', instructions: 'do the thing'}};
    expect((await put(app, '/api/ai/skills', skill, await idFor('viewer'))).status).toBe(403);
    expect((await put(app, '/api/ai/skills', skill, undefined, FORWARDED_HEADERS)).status).toBe(403);
    expect((await put(app, '/api/ai/skills', skill, await idFor('owner'))).status).toBe(200);
  });

  it('DELETE /api/ai/skills/:name rejects a forwarded guest and leaves the skill intact', async () => {
    const ai = aiService();
    const app = appWith({ai});
    const skill = {skill: {name: 'test-skill', description: 'd', instructions: 'do the thing'}};
    expect((await put(app, '/api/ai/skills', skill, await idFor('owner'))).status).toBe(200);
    expect((await del(app, '/api/ai/skills/test-skill', await idFor('viewer'))).status).toBe(403);
    expect((await del(app, '/api/ai/skills/test-skill', undefined, FORWARDED_HEADERS)).status).toBe(403);
    expect((await ai.skills.list()).map((entry) => entry.name)).toEqual(['test-skill']);
    const removed = await del(app, '/api/ai/skills/test-skill', await idFor('owner'));
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({removed: true});
  });

  it('GET /api/ai/skills retains the source-bearing writer gate (GATE-7)', async () => {
    const app = appWith({ai: aiService()});
    expect((await get(app, '/api/ai/skills', await idFor('viewer'))).status).toBe(403);
    expect((await get(app, '/api/ai/skills')).status).toBe(403);
    expect((await get(app, '/api/ai/skills', await idFor('owner'))).status).toBe(200);
  });

  it('skill delete matches a URL-encoded name (the old %3Aname route never did)', async () => {
    const app = appWith({ai: aiService()});
    // "My Skill" slugifies to "my-skill" on upsert; the client deletes by the raw
    // name, percent-encoded in the path — exactly the shape the old literal
    // `/api/ai/skills/%3Aname` registration could never match.
    const skill = {skill: {name: 'My Skill', description: '', instructions: 'x'}};
    expect((await put(app, '/api/ai/skills', skill, await idFor('owner'))).status).toBe(200);
    const res = await del(app, `/api/ai/skills/${encodeURIComponent('My Skill')}`, await idFor('owner'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({removed: true});
  });
});

describe('GET /api/ai/status never returns a provider API key to ANY principal (A)', () => {
  const CLAUDE_KEY = 'sk-ant-verysecret';
  const LEGACY_KEY = 'legacy-flat-secret';

  type StatusBody = {
    config: {provider: string; apiKey?: string; apiKeySet?: boolean; providers?: Record<string, {model?: string; apiKey?: string; apiKeySet?: boolean}>};
  };

  /** An AiService configured with a paid key in `providers` AND the legacy flat field. */
  const keyedAi = async (): Promise<AiService> => {
    const ai = aiService();
    await ai.setConfig({
      provider: 'mock',
      providers: {claude: {apiKey: CLAUDE_KEY, model: 'm'}, openai: {baseUrl: 'http://127.0.0.1:9'}},
      apiKey: LEGACY_KEY,
    });
    return ai;
  };

  /** Assert the response carries no key value anywhere, but keeps the surface + `apiKeySet`. */
  const assertRedacted = (text: string): void => {
    expect(text).not.toContain(CLAUDE_KEY);
    expect(text).not.toContain(LEGACY_KEY);
    const body = JSON.parse(text) as StatusBody;
    // No key field survives — not the flat one, not any provider's.
    expect(body.config.apiKey).toBeUndefined();
    for (const s of Object.values(body.config.providers ?? {})) expect(s.apiKey).toBeUndefined();
    // …but the "a key is stored" signal + the rest of the surface do.
    expect(body.config.provider).toBe('mock');
    expect(body.config.providers?.claude?.model).toBe('m');
    expect(body.config.providers?.claude?.apiKeySet).toBe(true);
    expect(body.config.apiKeySet).toBe(true); // legacy flat key present → flagged
  };

  it('the owner and members get status with NO apiKey, and nobody else gets it', async () => {
    await claim();
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    const app = appWith({ai: await keyedAi()});
    expect((await get(app, '/api/ai/status', await idFor('stranger'))).status).toBe(403);
    for (const jws of [await idFor('viewer'), await idFor('owner')]) {
      const res = await get(app, '/api/ai/status', jws);
      expect(res.status).toBe(200);
      assertRedacted(await res.text());
    }
  });

  it('an anonymous guest on a CLAIMED instance is denied status entirely (401, GATE-7)', async () => {
    await claim();
    const app = appWith({ai: await keyedAi()});
    // The engine-config metadata is not for the anonymous surface a published instance
    // exposes; a guest is refused before any (already-redacted) body is built.
    expect((await get(app, '/api/ai/status')).status).toBe(401);
  });

  it('the loopback/local single-user (unclaimed) app is redacted too — the key stays server-side', async () => {
    // No claim() → the guest IS the loopback single-user app; it still never receives the key,
    // it just gets `apiKeySet` (inference runs server-side; the browser never needs the value).
    const app = appWith({ai: await keyedAi()});
    const res = await get(app, '/api/ai/status'); // loopback, no identity
    expect(res.status).toBe(200);
    assertRedacted(await res.text());
  });

  it('PUT /api/ai/config echoes a redacted config (a blank-preserved key is not handed back)', async () => {
    await claim();
    const app = appWith({ai: await keyedAi()});
    // Owner re-saves with the claude key field BLANK (the form never holds the key). The
    // server preserves the stored key, but the echoed config must not leak it back.
    const res = await put(app, '/api/ai/config', {provider: 'mock', providers: {claude: {model: 'm'}}}, await idFor('owner'));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(CLAUDE_KEY);
    const body = JSON.parse(text) as {apiKey?: string; providers?: Record<string, {apiKey?: string; apiKeySet?: boolean}>};
    expect(body.providers?.claude?.apiKey).toBeUndefined();
    expect(body.providers?.claude?.apiKeySet).toBe(true); // still stored, just not returned
  });
});

describe('PUT /api/ai/config preserves a blank key and clears on explicit null (A)', () => {
  const KEY = 'sk-ant-preserve-me';

  const keyedAi = async (): Promise<AiService> => {
    const ai = aiService();
    await ai.setConfig({provider: 'claude', providers: {claude: {apiKey: KEY, model: 'm'}}});
    return ai;
  };

  it('omitting the key preserves the stored value (engine still constructs with it)', async () => {
    const ai = await keyedAi();
    // Re-save with the claude entry present but NO apiKey (the write-only field left blank).
    await ai.setConfig({provider: 'claude', providers: {claude: {model: 'm2'}}});
    const cfg = await ai.getConfig();
    expect(cfg.providers?.claude?.apiKey).toBe(KEY); // preserved
    expect(cfg.providers?.claude?.model).toBe('m2'); // other edits applied
  });

  it('an empty-string key is treated as blank (preserve), not a wipe', async () => {
    const ai = await keyedAi();
    await ai.setConfig({provider: 'claude', providers: {claude: {apiKey: '', model: 'm'}}});
    expect((await ai.getConfig()).providers?.claude?.apiKey).toBe(KEY);
  });

  it('a whitespace-only key is treated as blank (preserve) — no unclearable ghost key', async () => {
    const ai = await keyedAi();
    await ai.setConfig({provider: 'claude', providers: {claude: {apiKey: '   ', model: 'm'}}});
    expect((await ai.getConfig()).providers?.claude?.apiKey).toBe(KEY);
  });

  it('a new key is stored trimmed', async () => {
    const ai = await keyedAi();
    await ai.setConfig({provider: 'claude', providers: {claude: {apiKey: '  sk-ant-new  ', model: 'm'}}});
    expect((await ai.getConfig()).providers?.claude?.apiKey).toBe('sk-ant-new');
  });

  it('a partial save that omits a provider preserves that provider’s stored key', async () => {
    const ai = aiService();
    await ai.setConfig({
      provider: 'claude',
      providers: {claude: {apiKey: KEY, model: 'm'}, openai: {apiKey: 'sk-openai', model: 'o'}},
    });
    // Re-save touching ONLY openai — the claude entry is absent from the providers map.
    await ai.setConfig({provider: 'claude', providers: {openai: {model: 'o2'}}});
    const cfg = await ai.getConfig();
    expect(cfg.providers?.claude?.apiKey).toBe(KEY); // omitted provider's key survives the partial PUT
    expect(cfg.providers?.claude?.model).toBe('m'); // …and its other settings
    expect(cfg.providers?.openai?.apiKey).toBe('sk-openai'); // the touched provider's own blank preserves
    expect(cfg.providers?.openai?.model).toBe('o2');
  });

  it('a malformed `{claude: null}` provider entry is ignored, not a 500 (stored key survives)', async () => {
    const ai = await keyedAi();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await ai.setConfig({provider: 'claude', providers: {claude: null as any}});
    expect((await ai.getConfig()).providers?.claude?.apiKey).toBe(KEY);
  });

  it('a new non-empty key replaces the stored one', async () => {
    const ai = await keyedAi();
    await ai.setConfig({provider: 'claude', providers: {claude: {apiKey: 'sk-ant-new', model: 'm'}}});
    expect((await ai.getConfig()).providers?.claude?.apiKey).toBe('sk-ant-new');
  });

  it('an explicit null clears the stored key', async () => {
    const ai = await keyedAi();
    await ai.setConfig({provider: 'claude', providers: {claude: {apiKey: null, model: 'm'}}});
    expect((await ai.getConfig()).providers?.claude?.apiKey).toBeUndefined();
  });

  it('the response-only apiKeySet flag is never persisted into the stored config', async () => {
    const ai = await keyedAi();
    await ai.setConfig({provider: 'claude', providers: {claude: {apiKeySet: true, model: 'm'}}});
    const cfg = await ai.getConfig();
    expect(cfg.providers?.claude?.apiKeySet).toBeUndefined();
    expect(cfg.providers?.claude?.apiKey).toBe(KEY); // apiKeySet-only save is a blank → preserve
  });

  it('the legacy flat key follows the same preserve/clear rules', async () => {
    const ai = aiService();
    await ai.setConfig({provider: 'claude', apiKey: KEY});
    await ai.setConfig({provider: 'claude'}); // no flat key → preserve
    expect((await ai.getConfig()).apiKey).toBe(KEY);
    await ai.setConfig({provider: 'claude', apiKey: null}); // explicit clear
    expect((await ai.getConfig()).apiKey).toBeUndefined();
  });
});

describe('plugin mutation routes are instance-owner-gated (P0-5)', () => {
  const pkg = () => ({
    manifest: {id: 'test.gate-check', name: 'Gate Check', version: '1.0.0', main: 'index.ts'},
    files: {'index.ts': 'export {};'},
  });

  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#admin`, role: 'admin', status: 'active'});
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
  });

  it('POST /api/plugins rejects a forwarded guest and non-owner roles without storing code', async () => {
    const app = appWith();
    expect((await post(app, '/api/plugins', pkg(), await idFor('viewer'))).status).toBe(403);
    expect((await post(app, '/api/plugins', pkg(), await idFor('stranger'))).status).toBe(403);
    expect((await post(app, '/api/plugins', pkg(), undefined, FORWARDED_HEADERS)).status).toBe(403);
    expect((await post(app, '/api/plugins', pkg(), await idFor('admin'))).status).toBe(403);
    expect(await store.listPlugins()).toEqual([]); // nothing was stored
    expect((await post(app, '/api/plugins', pkg(), await idFor('owner'))).status).toBe(201);
  });

  it('PATCH + DELETE /api/plugins are owner-only; GET retains its source-bearing writer gate', async () => {
    const app = appWith();
    expect((await post(app, '/api/plugins', pkg(), await idFor('owner'))).status).toBe(201);
    const id = 'test.gate-check';
    expect((await patch(app, `/api/plugins/${id}`, {enabled: false}, await idFor('viewer'))).status).toBe(403);
    expect((await patch(app, `/api/plugins/${id}`, {enabled: false})).status).toBe(403); // guest
    expect((await del(app, `/api/plugins/${id}`, await idFor('viewer'))).status).toBe(403);
    expect((await del(app, `/api/plugins/${id}`)).status).toBe(403); // guest
    // The list embeds each package's inline TS `files` → writer-gated (GATE-7): a
    // viewer / guest on a claimed instance can't pull the plugin source; the writer can.
    expect((await get(app, '/api/plugins', await idFor('viewer'))).status).toBe(403);
    expect((await get(app, '/api/plugins')).status).toBe(403); // guest
    expect((await get(app, '/api/plugins', await idFor('owner'))).status).toBe(200);
    expect((await patch(app, `/api/plugins/${id}`, {enabled: false}, await idFor('admin'))).status).toBe(403);
    // The owner path still works end-to-end.
    expect((await patch(app, `/api/plugins/${id}`, {enabled: false}, await idFor('owner'))).status).toBe(200);
    expect((await del(app, `/api/plugins/${id}`, await idFor('owner'))).status).toBe(204);
  });

});

describe('single-user local-owner plugin + AI config management', () => {
  it('rejects an unclaimed anonymous caller but preserves the host-authenticated desktop flow', async () => {
    // No claim(): host-sensitive mutations still require the desktop's per-run
    // local-owner credential; untrusted webview-reachable requests do not inherit
    // authority merely because ownerSubject is absent.
    const app = appWith({ai: aiService(), localOwnerSecret: LOCAL_OWNER_SECRET});
    const pkg = {
      manifest: {id: 'test.gate-check', name: 'Gate Check', version: '1.0.0', main: 'index.ts'},
      files: {'index.ts': 'export {};'},
    };
    expect((await post(app, '/api/plugins', pkg)).status).toBe(403);
    expect((await put(app, '/api/ai/config', {provider: 'mock'})).status).toBe(403);
    expect((await post(app, '/api/plugins', pkg, undefined, LOCAL_OWNER_HEADERS)).status).toBe(201);
    // GATE-7 reads stay open on the unclaimed single-user path:
    // PluginBoot lists to run the enabled set, and the AI surface reads status/skills.
    expect((await get(app, '/api/plugins')).status).toBe(200);
    expect((await get(app, '/api/ai/skills')).status).toBe(200);
    expect((await get(app, '/api/ai/status')).status).toBe(200);
    expect((await patch(app, '/api/plugins/test.gate-check', {enabled: false}, undefined, LOCAL_OWNER_HEADERS)).status).toBe(200);
    expect((await del(app, '/api/plugins/test.gate-check', undefined, LOCAL_OWNER_HEADERS)).status).toBe(204);
    expect((await put(app, '/api/ai/config', {provider: 'mock'}, undefined, LOCAL_OWNER_HEADERS)).status).toBe(200);
  });
});

// ── Agent tool surface: per-principal gating (OB-190 follow-up) ───────────────
//
// The AgentRunner's autonomous tools must read/write only what the run's
// principal may — the SAME matrix as ai/search and the content routes above, but
// now driven THROUGH the agent. We script one tool call per run (the JSON
// protocol: emit `{"tool":…}`, then `{"final":…}`) and assert on the tool_result
// frame the model would see. The runner is built with the principal directly (the
// route threads `c.get('principal')` the same way).

/** A 2-turn JSON-protocol engine: call `tool(args)` once, then answer. */
const scriptEngine = (tool: string, args: Record<string, unknown>): AiEngine => ({
  kind: 'mock',
  async ensureReady() {
    /* always ready */
  },
  async generate(prompt, opts) {
    const out = prompt.includes('TOOL RESULT') ? JSON.stringify({final: 'ok'}) : JSON.stringify({tool, args});
    opts.onToken(out);
    return out;
  },
  async dispose() {
    /* nothing to release */
  },
});

/** An AiService whose AGENT engine is scripted; the real `search` is inherited. */
class ScriptedAi extends AiService {
  scripted: AiEngine = scriptEngine('list_pages', {});
  async engineForRequest(): Promise<{engine: AiEngine; transient: boolean}> {
    return {engine: this.scripted, transient: false};
  }
}

/** Run ONE agent tool as `principal` (undefined ⇒ default-deny) and return the
 *  tool_result text the model would see. */
const runToolAs = async (
  principal: Principal | undefined,
  tool: string,
  args: Record<string, unknown>,
  runOpts: {allowDirectEdits?: boolean; directEditPageId?: string} = {},
): Promise<string> => {
  const ai = new ScriptedAi(db, join(dir, 'models'));
  ai.scripted = scriptEngine(tool, args);
  const approvals = new PendingApprovals();
  let result = '';
  let approvalId: string | undefined;
  const run = () => new AgentRunner(ai, store, {principal, thinking: false, asksFirst: true, approvals, approvalId, ...runOpts})
    .run([{role: 'user', content: 'go'}], (ev) => {
      if (ev.type === 'tool_result' && ev.name === tool) result = ev.result;
      if (ev.type === 'change_request') approvalId = ev.id;
    });
  await run();
  if (approvalId) await run(); // the user allows what the tool asked about
  return result;
};

describe('a row that the assistant adds', () => {
  it('stays out of what the table is shared with, unless agents edit there right away', async () => {
    await claim();
    const section = (await store.upsertPage({name: 'Section', data: snapshot()})).id;
    const pageId = (await store.upsertPage({name: 'Table', data: snapshot(), parentId: section})).id;
    const {id} = await store.createDatabase({pageId, name: 'Table', schema: {properties: [], views: []}});
    await store.setPageAcl(section, {subject: `${ISS}#granted`, level: 'read', under: true});
    const add = (name: string) => runToolAs(principal('owner'), 'create_row', {pageId, name});
    const seen = async () => (await store.listRowsFor(principal('granted'), id)).map((row) => row.name);
    await store.setPageAgentEdits(pageId, 'suggest');
    expect(await add('Draft')).toContain('only people added to the row can see it');
    expect(await seen()).toEqual([]);
    expect((await store.listRowsFor(principal('owner'), id)).map((row) => row.name)).toEqual(['Draft']);
    await store.setPageAgentEdits(pageId, 'direct');
    expect(await add('Entry')).not.toContain('only people added');
    expect(await seen()).toEqual(['Entry']);
  });
});

describe('agent read tools are gated per principal', () => {
  const TOKEN = 'quokkaql';
  let pub: string;
  let mem: string;
  let restr: string;

  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#admin`, role: 'admin', status: 'active'});
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    pub = (await store.upsertPage({name: `${TOKEN}-public-${seq}`, data: snapshot()})).id;
    mem = (await store.upsertPage({name: `${TOKEN}-members-${seq}`, data: snapshot()})).id;
    restr = (await store.upsertPage({name: `${TOKEN}-restricted-${seq}`, data: snapshot()})).id;
    await store.setPageVisibility(pub, 'public');
    await store.setPageVisibility(mem, 'members');
    await store.setPageVisibility(restr, 'restricted');
    await store.setPageAcl(restr, {subject: `${ISS}#granted`, level: 'read'});
  });

  it('read_page hides a restricted page from a non-grantee but not the owner/grantee', async () => {
    expect(await runToolAs(principal('owner'), 'read_page', {pageId: restr})).toContain(`${TOKEN}-restricted`);
    expect(await runToolAs(principal('granted'), 'read_page', {pageId: restr})).toContain(`${TOKEN}-restricted`);
    expect(await runToolAs(principal('viewer'), 'read_page', {pageId: restr})).toBe('Page not found.');
    expect(await runToolAs(principal('stranger'), 'read_page', {pageId: mem})).toBe('Page not found.');
    expect(await runToolAs(guestPrincipal(), 'read_page', {pageId: mem})).toBe('Page not found.');
  });

  it('inspect_page_structure and get_kit_values are read-gated too', async () => {
    expect(await runToolAs(principal('viewer'), 'inspect_page_structure', {pageId: restr})).toBe('Page not found.');
    expect(await runToolAs(principal('viewer'), 'get_kit_values', {pageId: restr})).toBe('Page not found.');
  });

  it('list_pages returns only the pages the caller may read', async () => {
    const owner = await runToolAs(principal('owner'), 'list_pages', {});
    expect(owner).toContain(pub);
    expect(owner).toContain(mem);
    expect(owner).toContain(restr);
    const viewer = await runToolAs(principal('viewer'), 'list_pages', {});
    expect(viewer).toContain(pub);
    expect(viewer).toContain(mem);
    expect(viewer).not.toContain(restr);
    const stranger = await runToolAs(principal('stranger'), 'list_pages', {});
    expect(stranger).toContain(pub);
    expect(stranger).not.toContain(mem);
    expect(stranger).not.toContain(restr);
  });

  it('search_notes snippets are filtered per principal (canRead threaded through)', async () => {
    const stranger = await runToolAs(principal('stranger'), 'search_notes', {query: TOKEN});
    expect(stranger).toContain(pub);
    expect(stranger).not.toContain(mem);
    expect(stranger).not.toContain(restr);
    const viewer = await runToolAs(principal('viewer'), 'search_notes', {query: TOKEN});
    expect(viewer).toContain(mem);
    expect(viewer).not.toContain(restr);
  });

  it('default-deny: a runner with NO principal reads nothing', async () => {
    expect(await runToolAs(undefined, 'read_page', {pageId: pub})).toBe('Page not found.');
    expect(await runToolAs(undefined, 'list_pages', {})).toBe('No pages.');
    expect(await runToolAs(undefined, 'search_notes', {query: TOKEN})).toBe('No matching notes.');
  });
});

describe('agent database tools are gated per principal', () => {
  let hostPage: string;

  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    hostPage = (await store.upsertPage({name: `db-host-${seq}`, data: snapshot()})).id;
    await store.createDatabase({pageId: hostPage, name: 'Secret DB', schema: {properties: [], views: []}});
    const dbId = (await store.getDatabaseByPage(hostPage))!.id;
    await store.createRow(dbId, {name: 'row-1', properties: {}});
    await store.setPageVisibility(hostPage, 'restricted');
  });

  it('describe_database / list_db_views hide a restricted db from a non-member (no oracle)', async () => {
    expect(await runToolAs(principal('owner'), 'describe_database', {pageId: hostPage})).toContain('Secret DB');
    expect(await runToolAs(principal('viewer'), 'describe_database', {pageId: hostPage})).toBe('That page hosts no database.');
    expect(await runToolAs(principal('stranger'), 'list_db_views', {pageId: hostPage})).toBe('That page hosts no database.');
    expect(await runToolAs(undefined, 'describe_database', {pageId: hostPage})).toBe('That page hosts no database.');
  });

  it('a structural write tool (create_property) requires write on the host (viewer denied)', async () => {
    expect(await runToolAs(principal('viewer'), 'create_property', {pageId: hostPage, name: 'Notes', type: 'text'})).toBe(
      'That page hosts no database.',
    );
    expect(await runToolAs(principal('owner'), 'create_property', {pageId: hostPage, name: 'Notes', type: 'text'})).toContain(
      'Added column',
    );
  });
});

describe('agent update_row enforces per-row read access (N5)', () => {
  // A database whose HOST page is writable by a NON-ADMIN (an ACL-write grantee,
  // no roster role), with one row the writer may read and one individually
  // read-restricted row it may not. update_row write-gates the host but must read
  // the merge base through the per-row access-aware accessor (mirrors set_db_cell),
  // so the restricted row is neither confirmable, title-leaked, nor writable.
  let hostPage: string;
  let dbId: string;
  let openRow: string;
  let secretRow: string;

  beforeEach(async () => {
    await claim();
    hostPage = (await store.upsertPage({name: `db-rows-${seq}`, data: snapshot()})).id;
    await store.createDatabase({pageId: hostPage, name: 'Roster DB', schema: {properties: [], views: []}});
    dbId = (await store.getDatabaseByPage(hostPage))!.id;
    openRow = (await store.createRow(dbId, {name: 'open-row', properties: {}})).id;
    secretRow = (await store.createRow(dbId, {name: 'secret-row', properties: {}})).id;
    // Non-admin host-writer: ACL write on the host (read+write), no roster role.
    await store.setPageVisibility(hostPage, 'restricted');
    await store.setPageAcl(hostPage, {subject: `${ISS}#editor`, level: 'write'});
    // The writer may read ONE row; the other inherits the host's restricted scope
    // with no grant → invisible to the writer.
    await store.setPageAcl(openRow, {subject: `${ISS}#editor`, level: 'read'});
  });

  it('a non-admin host-writer cannot confirm, title-leak, or write a read-restricted row', async () => {
    const before = (await store.listRows(dbId)).find((r) => r.id === secretRow)!.name;
    const res = await runToolAs(principal('editor'), 'update_row', {pageId: hostPage, rowId: secretRow, name: 'pwned'});
    // Same opaque "not found" the read tools give — no existence oracle, no title echo.
    expect(res.replace(WEB_SOURCE_LIST_NOTE, '')).toBe('Row not found in this database.');
    expect(res).not.toContain('secret-row');
    // …and the row is untouched in the store.
    const after = (await store.listRows(dbId)).find((r) => r.id === secretRow)!.name;
    expect(after).toBe(before);
    expect(after).not.toBe('pwned');
  });

  it('the writer still updates a row it CAN read; owner updates the restricted one', async () => {
    expect(await runToolAs(principal('editor'), 'update_row', {pageId: hostPage, rowId: openRow, name: 'edited'})).toContain(
      'Updated row',
    );
    expect((await store.listRows(dbId)).find((r) => r.id === openRow)!.name).toBe('edited');
    expect(await runToolAs(principal('owner'), 'update_row', {pageId: hostPage, rowId: secretRow, name: 'owner-edit'})).toContain(
      'Updated row',
    );
    expect((await store.listRows(dbId)).find((r) => r.id === secretRow)!.name).toBe('owner-edit');
  });
});

describe('agent write/structural tools enforce write access', () => {
  let mem: string;

  beforeEach(async () => {
    await claim();
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    mem = (await store.upsertPage({name: `writable-${seq}`, data: snapshot()})).id;
    await store.setPageVisibility(mem, 'members');
  });

  it('create_page needs instance write — owner yes; viewer/stranger/guest/no-principal no', async () => {
    expect(await runToolAs(principal('owner'), 'create_page', {title: `agent-made-${seq}`})).toContain('Created page');
    expect(await runToolAs(principal('viewer'), 'create_page', {title: `nope-v-${seq}`})).toContain('do not have permission');
    expect(await runToolAs(principal('stranger'), 'create_page', {title: `nope-s-${seq}`})).toContain('do not have permission');
    expect(await runToolAs(guestPrincipal(), 'create_page', {title: `nope-g-${seq}`})).toContain('do not have permission');
    expect(await runToolAs(undefined, 'create_page', {title: `nope-d-${seq}`})).toContain('do not have permission');
  });

  it('a direct-edit append to a readable-but-not-writable page is write-denied', async () => {
    // The viewer can READ the members page but is read-only → no direct apply.
    const denied = await runToolAs(principal('viewer'), 'append_to_page', {pageId: mem, content: 'hi'}, {allowDirectEdits: true, directEditPageId: mem});
    expect(denied).toBe('You do not have write access to that page.');
    // The owner's direct apply is accepted.
    const ok = await runToolAs(principal('owner'), 'append_to_page', {pageId: mem, content: 'hi'}, {allowDirectEdits: true, directEditPageId: mem});
    expect(ok).toContain('Applying directly');
  });
});

describe('legacy single-user (unclaimed) agent path is unaffected', () => {
  it('a guest still reads any page, lists everything, and creates pages', async () => {
    // No claim() → unclaimed: `authorize()` grants the guest blanket read/write
    // (guestAccess defaults to 'write'), exactly as the single-user server does today.
    const p = (await store.upsertPage({name: `legacy-${seq}`, data: snapshot()})).id;
    await store.setPageVisibility(p, 'members'); // even a members page is readable when unclaimed
    expect(await runToolAs(guestPrincipal(), 'read_page', {pageId: p})).toContain(`legacy-${seq}`);
    expect(await runToolAs(guestPrincipal(), 'list_pages', {})).toContain(p);
    expect(await runToolAs(guestPrincipal(), 'create_page', {title: `legacy-new-${seq}`})).toContain('Created page');
  });
});

// ── AI costs the library's owner money or computing power, so it is for the owner and members ──

describe('AI that runs a model is for the owner and members', () => {
  // A scripted agent engine so an ALLOWED run resolves instantly (no network to a
  // hosted provider); the gate keys off the CONFIGURED provider, not the run.
  const aiWith = async (provider: AiProvider): Promise<ScriptedAi> => {
    const ai = new ScriptedAi(db, join(dir, 'models'));
    ai.scripted = scriptEngine('list_pages', {});
    await ai.setConfig({
      provider,
      providers: {claude: {apiKey: 'test-key', model: 'm'}, openai: {baseUrl: 'http://127.0.0.1:9', model: 'm'}},
    });
    return ai;
  };

  const chat = (app: ReturnType<typeof appWith>, jws?: string) =>
    post(app, '/api/agent/chat', {messages: [{role: 'user', content: 'hi'}]}, jws);

  it('reports setup failure before ending the stream', async () => {
    const ai = await aiWith('mock');
    const failure = new Error('Private skill path');
    ai.skills.resolve = async () => { throw failure; };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const text = await (await chat(appWith({ai}))).text();
      expect(text).toMatch(/"type":"error","error":"The assistant could not reply. Please try again.".*"done":true/s);
      expect(text).not.toContain(failure.message);
      expect(log).toHaveBeenCalledWith('Assistant reply failed', failure);
    } finally {
      log.mockRestore();
    }
  });

  it('isolates reply and early cancellation limits by person, including self-named guests', () => {
    const replies = new ReplyCancellation();
    const key = (person: Principal, n: number) => replies.key(person, n.toString(16).padStart(64, '0'), 'peer')!;
    const owner = principal('owner');
    const other = principal('other');
    replies.cancel(key(owner, 0));
    for (let i = 1; i <= 40; i++) {
      for (const actor of [other, guestPrincipal(String(i))]) {
        expect(replies.register(key(actor, i), new AbortController())).toBe(i <= 8 ? 'registered' : 'full');
        replies.cancel(key(actor, i + 100));
      }
    }
    const early = new AbortController();
    expect(replies.register(key(owner, 0), early)).toBe('cancelled');
    expect(early.signal.aborted).toBe(true);
    expect(replies.register(key(owner, 1), new AbortController())).toBe('registered');
  });

  it('keeps guest cancellation separate by address and runs overflow replies on disconnect alone', async () => {
    const ai = await aiWith('mock');
    const app = appWith({ai});
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    ai.skills.resolve = async () => { await ready; return []; };
    ai.scripted.generate = async () => JSON.stringify({final: 'finished'});
    const send = (remoteAddress: string, body: unknown) => app.request('/api/agent/chat', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-OpenBook-Client': '1'},
      body: JSON.stringify(body),
    }, {incoming: {socket: {remoteAddress}}});
    const start = (peer: string, replyId: string) => send(peer, {replyId, messages: [{role: 'user', content: 'hi'}]});
    const first = '192.0.2.1';
    const second = '192.0.2.2';
    const held = await Promise.all(Array.from({length: 8}, (_, i) => start(first, String(i).repeat(64))));
    const overflow = await start(first, 'a'.repeat(64));
    const independent = await start(second, 'b'.repeat(64));
    try {
      expect((await send(second, {cancelReplyId: 'b'.repeat(64)})).status).toBe(204);
    } finally {
      release();
    }
    expect(await independent.text()).toBe('');
    expect(overflow.status).toBe(200);
    expect(await overflow.text()).toContain('finished');
    for (const response of held) expect(await response.text()).toContain('finished');
  });

  it('cancels only the original person’s reply, including early and repeated requests', async () => {
    await claim();
    const ai = await aiWith('claude');
    let begin!: (signal: AbortSignal) => void;
    const started = new Promise<AbortSignal>(resolve => { begin = resolve; });
    let calls = 0;
    ai.scripted.generate = async (_, {signal}) => {
      calls++;
      begin(signal!);
      await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve(), {once: true}));
      return JSON.stringify({tool: 'create_page', args: {title: 'Cancelled'}});
    };
    const app = appWith({ai});
    const owner = await idFor('owner');
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    const other = await idFor('viewer');
    const start = (replyId: string) => post(app, '/api/agent/chat', {replyId, messages: [{role: 'user', content: 'go'}]}, owner);
    const cancel = async (cancelReplyId: string, actor = owner) => {
      const res = await post(app, '/api/agent/chat', {cancelReplyId}, actor);
      expect([res.status, await res.text()]).toEqual([204, '']);
    };
    const id = 'a'.repeat(64);
    const early = 'b'.repeat(64);
    expect((await post(app, '/api/agent/chat', {cancelReplyId: id})).status).toBe(403);
    await cancel(early);
    await cancel(early);
    expect(await (await start(early)).text()).toBe('');
    expect(calls).toBe(0);

    const response = await start(id);
    const signal = await started;
    await cancel(id, other);
    expect(signal.aborted).toBe(false);
    await cancel(id);
    expect(signal.aborted).toBe(true);
    expect(await response.text()).toBe('');
    await cancel(id);
    expect(calls).toBe(1);
    expect((await store.listPages()).some(page => page.name === 'Cancelled')).toBe(false);
  });

  const person = async (sub: string) => ({[IDENTITY_HEADER]: await idFor(sub)});
  /** Everybody who may come to a library, with whether AI works for them. */
  const everybody = async (): Promise<Array<[who: string, allowed: boolean, headers: Record<string, string>]>> => {
    await claim();
    await store.updateInstanceConfig({guestAccess: 'write'});
    await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    await store.addMember({subject: `${ISS}#admin`, role: 'admin', status: 'active'});
    await store.addMember({subject: `${ISS}#invited`, role: 'viewer', status: 'invited'});
    const shared = (await store.upsertPage({name: 'Shared', data: snapshot()})).id;
    await store.setPageAcl(shared, {subject: `${ISS}#shared`, level: 'write'});
    return [
      ['the owner', true, await person('owner')], ['an admin', true, await person('admin')], ['a viewer', true, await person('viewer')],
      ['the app on this computer', true, LOCAL_OWNER_HEADERS],
      ['somebody signed in', false, await person('stranger')], ['somebody invited', false, await person('invited')],
      ['somebody with a shared page', false, await person('shared')], ['a guest who may write', false, {}],
    ];
  };

  it.each(['claude', 'mock'] as const)('AI with %s is for the owner and members', async (provider) => {
    const people = await everybody();
    const app = appWith({ai: await aiWith(provider), localOwnerSecret: LOCAL_OWNER_SECRET});
    const bodies = {
      '/api/agent/chat': {messages: [{role: 'user', content: 'hi'}]}, '/api/ai/generate': {}, '/api/ai/complete': {}, '/api/ai/tasks': {}, '/api/ai/transcribe': {},
    };
    for (const [who, allowed, headers] of people) {
      for (const [path, body] of Object.entries(bodies)) {
        const res = await post(app, path, body, undefined, headers);
        const said = await res.text();
        if (allowed) expect(res.status, `${who} ${path}`).not.toBe(403);
        else expect([res.status, said], `${who} ${path}`).toEqual([403, expect.stringContaining('Only the owner and members of this library can use AI here.')]);
      }
      const status = (await app.request('/api/ai/status', {headers: {'X-OpenBook-Client': '1', ...headers}})).status;
      expect(status, who).toBe(allowed ? 200 : who === 'a guest who may write' ? 401 : 403);
    }
  });

  it('only for them a search runs a model', async () => {
    const page = (await store.upsertPage({name: 'Numbat', data: snapshot()})).id;
    await store.setPageVisibility(page, 'public');
    const ai = await aiWith('mock');
    const asked = vi.fn(async (texts: string[]) => texts.map(() => [1]));
    (ai as unknown as {engine: {embed: typeof asked}}).engine.embed = asked;
    const app = appWith({ai, localOwnerSecret: LOCAL_OWNER_SECRET});
    for (const [who, allowed, headers] of await everybody()) {
      const found = await (await post(app, '/api/ai/search', {query: 'numbat'}, undefined, headers)).json() as {mode: string; results: Array<{pageId: string}>};
      expect([who, found.mode, found.results.map(({pageId}) => pageId)]).toEqual([who, allowed ? 'hybrid' : 'lexical', [page]]);
      expect(asked.mock.calls.length > 0, who).toBe(allowed);
      asked.mockClear();
    }
  });

  it('settings of another type are a mistake of whoever sends them', async () => {
    await claim();
    const ai = aiService();
    const app = appWith({ai});
    for (const odd of [{model: ['m']}, {providers: {openai: {model: ['m']}}}, {providers: {claude: {baseUrl: 1}}}, {providers: {openai: {apiKey: {}}}}]) {
      expect((await put(app, '/api/ai/config', {provider: 'openai', ...odd}, await idFor('owner'))).status).toBe(400);
    }
    expect((await ai.getConfig()).provider).toBe('off');
  });

  it.each(['mlx', 'llama'] as const)('a search starts no %s model, and uses one that runs', async (provider) => {
    await claim();
    const page = (await store.upsertPage({name: 'Numbat', data: snapshot()})).id;
    const Engine = provider === 'mlx' ? MlxEngine : LlamaEngine;
    const ready = vi.spyOn(Engine.prototype, 'ensureReady').mockResolvedValue();
    const running = vi.spyOn(Engine.prototype, 'running').mockResolvedValue(false);
    const embed = vi.spyOn(Engine.prototype, 'embed').mockImplementation(async (texts) => texts.map(() => [1]));
    try {
      const ai = aiService();
      await ai.setConfig({provider, providers: {[provider]: {model: 'm'}}});
      const app = appWith({ai});
      const search = async () => (await post(app, '/api/ai/search', {query: 'numbat'}, await idFor('owner'))).json();
      expect(await search()).toMatchObject({mode: 'lexical', results: [{pageId: page}]});
      expect([ready.mock.calls, embed.mock.calls]).toEqual([[], []]);
      running.mockResolvedValue(true);
      expect(await search()).toMatchObject({mode: 'hybrid', results: [{pageId: page}]});
    } finally {
      for (const spy of [ready, running, embed]) spy.mockRestore();
    }
  });

  it('for an agent it is up to who made its token, as they are now', async () => {
    await claim();
    const agent = (sub: string) => store.mayUseAi({...principal(sub), verifiedVia: 'pat'});
    const member = await store.addMember({subject: `${ISS}#viewer`, role: 'viewer', status: 'active'});
    expect([await agent('owner'), await agent('viewer'), await agent('stranger')]).toEqual([true, true, false]);
    await store.removeMember(member.id);
    expect(await agent('viewer')).toBe(false);
  });

  it('asking how AI is doing starts no program and loads no model', async () => {
    const start = vi.spyOn(MlxEngine.prototype as unknown as {spawnServer: () => Promise<void>}, 'spawnServer').mockRejectedValue(new Error('started'));
    const load = vi.spyOn(LlamaEngine.prototype, 'ensureReady').mockRejectedValue(new Error('loaded'));
    try {
      const ai = aiService();
      const app = appWith({ai});
      for (const provider of ['mlx', 'llama'] as const) {
        await ai.setConfig({provider, providers: {mlx: {model: 'm', baseUrl: 'http://127.0.0.1:9'}, llama: {model: 'm'}}});
        expect((await get(app, '/api/ai/status')).status).toBe(200);
      }
      expect([start.mock.calls, load.mock.calls]).toEqual([[], []]);
    } finally {
      start.mockRestore();
      load.mockRestore();
    }
  });

  it('legacy single-user (unclaimed) is unaffected — a guest may still use a paid provider', async () => {
    // No claim() → ownerSubject undefined → loopback-only by the §2.6 exposure
    // invariant, so the paid gate stays open, preserving today's single-user flow.
    const app = appWith({ai: await aiWith('claude')});
    const res = await chat(app);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('"done":true');
  });
});

describe('a local model is the one saved in the settings', () => {
  const config = (model: string, more = {}) => ({provider: 'mock', providers: {mlx: {model}, llama: {model}}, ...more});
  const withSaved = async (more = {}) => {
    await claim();
    const app = appWith({ai: aiService(), localOwnerSecret: LOCAL_OWNER_SECRET, appStarted: true});
    expect((await put(app, '/api/ai/config', config('saved', more), undefined, LOCAL_OWNER_HEADERS)).status).toBe(200);
    return app;
  };
  beforeEach(() => store.addMember({subject: `${ISS}#someone`, role: 'viewer', status: 'active'}));
  const savedModel = async () => (await aiService().getConfig()).providers?.mlx?.model;

  it.each([['mlx', MlxEngine], ['llama', LlamaEngine]] as const)('a chat runs the saved %s model and no other', async (provider, Engine) => {
    const made: unknown[] = [];
    const ready = vi.spyOn(Engine.prototype, 'ensureReady').mockImplementation(async function (this: object) {
      made.push(Object.entries(this).find(([name]) => name === 'mlxModel' || name === 'modelFile')?.[1]);
      throw new Error('not in this test');
    });
    const chat = async (app: ReturnType<typeof appWith>, body: object, jws?: string, headers?: Record<string, string>) => {
      const res = await post(app, '/api/agent/chat', {messages: [{role: 'user', content: 'hi'}], ...body}, jws, headers);
      return res.text();
    };
    try {
      const app = await withSaved();
      const everybody: Array<[jws?: string, headers?: Record<string, string>]> =
        [[await idFor('owner')], [await idFor('someone')], [undefined, LOCAL_OWNER_HEADERS]];
      for (const who of everybody) {
        expect(await chat(app, {provider, model: 'another'}, ...who)).toContain('Only the local model saved in Settings');
        expect(made).toEqual([]);
        for (const model of ['saved', undefined]) await chat(app, {provider, model}, ...who);
        expect(made.splice(0)).toEqual(['saved', 'saved']);
      }
      // The same when it is what every chat uses, and the request names only a model.
      const usual = await withSaved({provider});
      expect(await chat(usual, {model: 'another'}, await idFor('owner'))).toContain('Only the local model saved in Settings');
      expect(made).toEqual([]);
    } finally {
      ready.mockRestore();
    }
  });

  it('only the person at the library\'s computer changes the MLX model', async () => {
    const app = await withSaved();
    const owner = await idFor('owner');
    const res = await put(app, '/api/ai/config', config('another', {effort: 'high'}), owner);
    expect(res.status).toBe(403);
    expect((await res.json() as {error: string}).error).toBe('Change this in the OpenBook app on the computer with the library.');
    expect((await put(app, '/api/ai/config', {provider: 'mlx', providers: {mlx: {model: 'another'}}}, owner)).status).toBe(403);
    expect((await put(app, '/api/ai/config', config(''), owner)).status).toBe(403);
    expect(await savedModel()).toBe('saved');
    const changeIn = async (jws?: string, headers?: Record<string, string>) =>
      (await (await get(app, '/api/ai/status', jws, headers)).json() as {changeIn?: string}).changeIn;
    expect([await changeIn(owner), await changeIn(undefined, LOCAL_OWNER_HEADERS)]).toEqual(['app', undefined]);
    // The rest of the settings stays the owner's from anywhere.
    expect((await put(app, '/api/ai/config', config('saved', {effort: 'high'}), owner)).status).toBe(200);
    expect((await put(app, '/api/ai/config', {provider: 'mlx'}, owner)).status).toBe(200);
    expect(await savedModel()).toBe('saved');
    expect((await put(app, '/api/ai/config', config('another'), owner, LOCAL_OWNER_HEADERS)).status).toBe(200);
    expect(await savedModel()).toBe('another');
  });

  it.each([
    ['openai', 'http://127.0.0.1:9', false], ['openai', '', false], ['openai', 'https://ai.example', true],
    ['claude', 'http://127.0.0.1:9', false], ['claude', '', true],
  ] as const)('a chat with %s at "%s" may name another model: %s', async (provider, baseUrl, anybody) => {
    const made: unknown[] = [];
    const Engine = provider === 'openai' ? OpenAiCompatEngine : AnthropicEngine;
    const ready = vi.spyOn(Engine.prototype, 'ensureReady').mockImplementation(async function (this: object) {
      made.push((this as {model: string}).model);
      throw new Error('not in this test');
    });
    try {
      const app = await withSaved({providers: {[provider]: {baseUrl, model: 'saved'}}});
      const chat = async (model: string | undefined, jws?: string, headers?: Record<string, string>) =>
        (await post(app, '/api/agent/chat', {messages: [{role: 'user', content: 'hi'}], provider, model}, jws, headers)).text();
      const refusal = 'Only the local model saved in Settings';
      for (const who of ['owner', 'someone']) {
        const said = await chat('another', await idFor(who));
        if (anybody) expect(said).not.toContain(refusal);
        else expect(said).toContain(refusal);
        expect(made.splice(0)).toEqual(anybody ? ['another'] : []);
        for (const model of ['saved', undefined]) await chat(model, await idFor(who));
        expect(made.splice(0)).toEqual(['saved', 'saved']);
      }
      await chat('another', undefined, LOCAL_OWNER_HEADERS);
      expect(made).toEqual(['another']);
    } finally {
      ready.mockRestore();
    }
  });

  it('only the person at the library\'s computer chooses an address that isn\'t https, or a model there', async () => {
    const local = 'http://127.0.0.1:11434';
    const app = await withSaved({providers: {openai: {baseUrl: local, model: 'saved'}}});
    const owner = await idFor('owner');
    const save = async (settings: object, headers: Record<string, string> = {}, provider = 'openai') =>
      (await put(app, '/api/ai/config', {provider: 'mock', providers: {[provider]: settings}}, owner, headers)).status;
    expect(await save({baseUrl: local, model: 'another'})).toBe(403);
    for (const baseUrl of ['http://10.0.0.1', '', ' ', 'httpsx://ai.example']) expect(await save({baseUrl, model: 'saved'})).toBe(403);
    expect(await save({baseUrl: 'http://127.0.0.1:9'}, {}, 'claude')).toBe(403);
    expect(await save({baseUrl: 'http://127.0.0.1:9'}, {}, 'mlx')).toBe(403);
    expect((await aiService().getConfig()).providers?.openai).toMatchObject({baseUrl: local, model: 'saved'});
    // Unchanged it stays, and a service elsewhere is the owner's choice from anywhere.
    expect(await save({baseUrl: local, model: 'saved'})).toBe(200);
    expect(await save({baseUrl: 'https://ai.example', model: 'another'})).toBe(200);
    expect(await save({baseUrl: '', model: 'another'})).toBe(403);
    expect(await save({model: 'claude-model'}, {}, 'claude')).toBe(200);
    expect(await save({baseUrl: local, model: 'another'}, LOCAL_OWNER_HEADERS)).toBe(200);
  });

  it('only the person at the library\'s computer chooses a transcription address that isn\'t https, or a model there', async () => {
    const app = await withSaved();
    const owner = await idFor('owner');
    const save = async (baseUrl: string, model: string, headers: Record<string, string> = {}) =>
      (await put(app, '/api/ai/config', config('saved', {transcription: {provider: 'openai-compat', baseUrl, model}}), owner, headers)).status;
    expect(await save('http://127.0.0.1:9', 'one')).toBe(403);
    expect(await save('http://127.0.0.1:9', 'one', LOCAL_OWNER_HEADERS)).toBe(200);
    expect(await save('http://127.0.0.1:9', 'another')).toBe(403);
    expect(await save('http://127.0.0.1:9', 'one')).toBe(200);
    // Empty is OpenAI's own.
    for (const address of ['https://ai.example', '']) expect(await save(address, 'another')).toBe(200);
  });

  it('only the person at the library\'s computer chooses a model file outside the models folder', async () => {
    const app = await withSaved();
    const owner = await idFor('owner');
    const save = async (model: string, headers: Record<string, string> = {}) =>
      (await put(app, '/api/ai/config', {provider: 'mock', providers: {llama: {model}}}, owner, headers)).status;
    const models = join(dir, 'models');
    expect(await save('not-there-yet.gguf')).toBe(200); // not even the folder
    mkdirSync(join(models, 'more'), {recursive: true});
    writeFileSync(join(dir, 'outside.gguf'), '');
    writeFileSync(join(models, 'inside.gguf'), '');
    symlinkSync(join(dir, 'outside.gguf'), join(models, 'link.gguf'));
    symlinkSync(join(dir, 'nothing.gguf'), join(models, 'dangling.gguf'));
    symlinkSync(dir, join(models, 'folder'));
    symlinkSync(join(models, 'inside.gguf'), join(models, 'same.gguf'));
    const outside = ['../outside.gguf', 'more/../../outside.gguf', '..', join(dir, 'outside.gguf'), join(models, 'inside.gguf'), 'link.gguf', 'dangling.gguf', 'folder/outside.gguf', 'folder/new.gguf'];
    for (const name of outside) expect(await save(name), name).toBe(403);
    for (const name of ['inside.gguf', 'more/new.gguf', 'same.gguf', '..name.gguf']) expect(await save(name), name).toBe(200);
    expect(await save('../outside.gguf', LOCAL_OWNER_HEADERS)).toBe(200);
    expect(await save('../outside.gguf')).toBe(200); // unchanged
  });

  it('without the app the owner chooses all of it, but not through the web address', async () => {
    await claim();
    const app = appWith({ai: aiService()});
    const owner = await idFor('owner');
    for (const providers of [{openai: {baseUrl: 'http://ollama:11434', model: 'm'}}, {mlx: {model: 'm'}}]) {
      const res = await put(app, '/api/ai/config', {provider: 'mock', providers}, owner, FORWARDED_HEADERS);
      expect(res.status).toBe(403);
      expect((await res.json() as {error: string}).error).toMatch(/Change this on the computer with the library\.$/);
      expect((await put(app, '/api/ai/config', {provider: 'mock', providers}, await idFor('someone'))).status).toBe(403);
      expect((await put(app, '/api/ai/config', {provider: 'mock', providers}, owner)).status).toBe(200);
    }
  });

  it('without a saved MLX model none is started, but a server that runs already is used', async () => {
    const real = {platform: process.platform, arch: process.arch};
    Object.defineProperties(process, {platform: {value: 'darwin'}, arch: {value: 'arm64'}});
    const asked = vi.fn(async (): Promise<Response> => { throw new Error('not there'); });
    vi.stubGlobal('fetch', asked);
    try {
      await expect(new MlxEngine('http://127.0.0.1:9', ' ', true).ensureReady()).rejects.toThrow('Choose an MLX model in Settings → AI.');
      asked.mockResolvedValue(new Response('{}'));
      await new MlxEngine('http://127.0.0.1:9', '', true).ensureReady();
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperties(process, {platform: {value: real.platform}, arch: {value: real.arch}});
    }
  });

  it('a model saved for another provider doesn\'t become the MLX one', async () => {
    await claim();
    const app = appWith({ai: aiService(), localOwnerSecret: LOCAL_OWNER_SECRET, appStarted: true});
    const owner = await idFor('owner');
    expect((await put(app, '/api/ai/config', {provider: 'claude', model: 'a-name'}, owner)).status).toBe(200);
    expect((await put(app, '/api/ai/config', {provider: 'mlx', model: 'a-name'}, owner)).status).toBe(403);
  });
});

describe('search by meaning is for them too, and search itself for everybody', () => {
  const TOKEN = 'pangolinql';

  // `openai` points at a dead port, so nothing reaches a real service.
  const aiWith = async (provider: AiProvider): Promise<ScriptedAi> => {
    const ai = new ScriptedAi(db, join(dir, 'models'));
    ai.scripted = scriptEngine('list_pages', {});
    await ai.setConfig({
      provider,
      providers: {claude: {apiKey: 'test-key', model: 'm'}, openai: {baseUrl: 'http://127.0.0.1:9', model: 'm'}},
    });
    return ai;
  };

  const search = (app: ReturnType<typeof appWith>, jws?: string) =>
    post(app, '/api/ai/search', {query: TOKEN, limit: 25}, jws);

  it('works for a guest and the owner with a paid provider', async () => {
    await claim();
    const app = appWith({ai: await aiWith('openai')});
    for (const jws of [undefined, await idFor('owner')]) expect((await search(app, jws)).status).toBe(200);
  });

  it('shows a guest only the pages they can read', async () => {
    await claim();
    const pub = (await store.upsertPage({name: `${TOKEN}-public-${seq}`, data: snapshot()})).id;
    const restr = (await store.upsertPage({name: `${TOKEN}-restricted-${seq}`, data: snapshot()})).id;
    await store.setPageVisibility(pub, 'public');
    await store.setPageVisibility(restr, 'restricted');
    const app = appWith({ai: await aiWith('mock')});
    const res = await search(app); // guest
    expect(res.status).toBe(200);
    const ids = ((await res.json()) as {results: Array<{pageId: string}>}).results.map((r) => r.pageId);
    expect(ids).toContain(pub);
    expect(ids).not.toContain(restr);
  });

  it('legacy single-user (unclaimed) is unaffected — a guest may still search on a paid provider', async () => {
    // No claim() → ownerSubject undefined → loopback-only, so the paid gate stays open.
    const app = appWith({ai: await aiWith('openai')});
    expect((await search(app)).status).toBe(200);
  });
});
