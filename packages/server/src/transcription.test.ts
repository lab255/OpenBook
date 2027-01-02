import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {ManagedRuntime} from './ai/runtime';
import {WHISPER_MODEL_PIN} from './ai/runtimeManifest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {API, FORWARDED_HEADER, LOCAL_OWNER_HEADER, HttpDataClient, mintIdentityKeypair, signIdentity} from '@book.dev/sdk';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {PageHub} from './hub';
import {createApp} from './app';
import {IdentityService} from './instanceConfig';
import {IDENTITY_HEADER} from './principal';
import {accountKeys} from './testUtils/accountKeys';
import {downloadPinned} from './ai/pinnedDownload';
import {AiService} from './ai/service';
import {MockEngine, OpenAiCompatEngine} from './ai/providers';
import {AiUsageLog} from './ai/usage';
import {LocalDataClient} from './localClient';
import {LocalWhisper, WHISPER_MODEL, WHISPER_MODEL_URL} from './ai/whisper';
import {LOCAL_TRANSCRIPTION_RATE_LIMIT} from './ai/routes';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';

// Keep the existing model-download fixture small while exercising real verification.
vi.mock('./ai/runtimeManifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ai/runtimeManifest')>();
  const {createHash} = await import('node:crypto');
  return {...actual, WHISPER_MODEL_PIN: {...actual.WHISPER_MODEL_PIN,
    sha256: createHash('sha256').update('model bytes').digest('hex'), size: 11,
  }};
});

let db: PgliteDb;
let store: PageStore;
let ai: AiService;
let dir: string;
let pageId: string;
let assetId: string;
const secret = 'transcription-owner';
const headers = {'content-type': 'application/json', 'X-OpenBook-Client': '1'};
const snapshot = () => ({editorjs: {blocks: []}, values: [], names: []});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'meet2-'));
  db = await PgliteDb.create(dir);
  store = new PageStore(db);
  await store.migrate();
  ai = new AiService(db, join(dir, 'models'));
  pageId = (await store.upsertPage({name: 'Recording', data: snapshot()})).id;
  assetId = (await store.putAsset(new Uint8Array([1, 2, 3]), 'application/octet-stream')).id;
  await store.refAsset(assetId, pageId);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await store.close();
  rmSync(dir, {recursive: true, force: true});
});
const appWith = (service = ai, usage?: AiUsageLog) => createApp(store, service, new PageHub(), {localOwnerSecret: secret, aiUsage: usage});
const post = (app = appWith(), body: unknown = {assetId, pageId}, guest = false) => app.request(API.aiTranscribe, {
  method: 'POST', headers: {...headers, ...(guest ? {[FORWARDED_HEADER]: '1'} : {[LOCAL_OWNER_HEADER]: secret})}, body: JSON.stringify(body),
});

describe('transcription contract', () => {
  it('round-trips and redacts keys, preserves blank/omitted keys, replaces and clears explicitly', async () => {
    const app = appWith();
    const save = async (transcription?: unknown) => {
      const res = await app.request(API.aiConfig, {method: 'PUT', headers: {...headers, [LOCAL_OWNER_HEADER]: secret}, body: JSON.stringify({provider: 'off', transcription})});
      expect(res.status).toBe(200);
      const value = await res.json();
      expect(JSON.stringify(value)).not.toContain('secret-key');
      expect(value.transcription.apiKey).toBeUndefined();
      return value;
    };
    expect((await save({provider: 'openai-compat', baseUrl: 'https://example.test/v1', model: 'whisper', apiKey: ' secret-key ', apiKeySet: true})).transcription.apiKeySet).toBe(true);
    expect((await new AiService(db, dir).getConfig()).transcription).toEqual({provider: 'openai-compat', baseUrl: 'https://example.test/v1', model: 'whisper', apiKey: 'secret-key'});
    for (const apiKey of ['', '   ', undefined]) {
      await save({provider: 'openai-compat', apiKey});
      expect((await ai.getConfig()).transcription?.apiKey).toBe('secret-key');
    }
    await save();
    expect((await ai.getConfig()).transcription?.apiKey).toBe('secret-key');
    await save({provider: 'local', apiKey: 'replacement-secret-key'});
    expect((await ai.getConfig()).transcription?.apiKey).toBe('replacement-secret-key');
    const status = await app.request(API.aiStatus, {headers: {...headers, [LOCAL_OWNER_HEADER]: secret}});
    expect((await status.json()).config.transcription).toEqual({provider: 'local', apiKeySet: true});
    expect((await save({provider: 'local', apiKey: null, apiKeySet: true})).transcription.apiKeySet).toBeUndefined();
    expect((await new AiService(db, dir).getConfig()).transcription?.apiKey).toBeUndefined();
  });

  it('returns the deterministic mock result and logs one attributed usage row', async () => {
    await ai.setConfig({provider: 'mock'});
    const usage = new AiUsageLog(store);
    const res = await post(appWith(ai, usage));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(await new MockEngine().transcribe(new Uint8Array([1, 2, 3])));
    const report = await usage.report();
    expect(report.rows).toHaveLength(1);
    expect(report.rows?.[0]).toMatchObject({provider: 'mock', kind: 'transcribe', inputTokens: 0, outputTokens: 0, cost: 0});
  });

  it('denies cloud to claimed-instance guests before sending bytes, even when chat is mock', async () => {
    await store.updateInstanceConfig({ownerSubject: 'test#owner', guestAccess: 'write'});
    await store.setPageVisibility(pageId, 'public');
    await ai.setConfig({provider: 'mock', transcription: {provider: 'openai-compat'}});
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect((await post(appWith(), undefined, true)).status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('allows authenticated cloud transcription, attributes unknown cost, and sanitizes failures', async () => {
    await ai.setConfig({provider: 'off', transcription: {provider: 'openai-compat', model: 'whisper-1', apiKey: 'secret'}});
    const usage = new AiUsageLog(store);
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({text: 'Cloud', duration: 2})))
      .mockRejectedValueOnce(new Error('secret'));
    vi.stubGlobal('fetch', fetchMock);
    const app = appWith(ai, usage);
    const res = await post(app);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({text: 'Cloud', durationMs: 2000});
    expect((await usage.report()).rows?.[0]).toMatchObject({provider: 'openai-compat', model: 'whisper-1', kind: 'transcribe', cost: null});
    const failed = await post(app);
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain('secret');
    expect((await usage.report()).rows).toHaveLength(1);
  });

  it('defaults to local, and gives explicit cloud configuration precedence', async () => {
    const local = vi.fn(async () => new MockEngine());
    const service = new AiService(db, dir, local);
    await store.updateInstanceConfig({ownerSubject: 'test#owner', guestAccess: 'write'});
    await store.setPageVisibility(pageId, 'public');
    expect((await post(appWith(service), undefined, true)).status).toBe(403); // not for guests
    expect(local).not.toHaveBeenCalled();
    expect((await post(appWith(service))).status).toBe(200);
    expect(local).toHaveBeenCalledOnce();
    await service.setConfig({provider: 'off', transcription: {provider: 'openai-compat'}});
    expect((await service.transcriptionBackend()).provider).toBe('openai-compat');
    expect(local).toHaveBeenCalledOnce();
  });

  it('uses the managed resolver fallback and exposes actionable local state through aiStatus', async () => {
    const local = new LocalWhisper(dir, join(dir, 'missing'), join(dir, 'missing-ffmpeg'));
    const service = new AiService(db, dir, () => local.resolve(), local);
    const app = appWith(service);
    expect((await post(app)).status).toBe(400);
    expect((await (await post(app)).json()).error).toContain('Settings → AI');
    const status = await app.request(API.aiStatus, {headers: {...headers, [LOCAL_OWNER_HEADER]: secret}});
    expect((await status.json()).transcription).toMatchObject({modelPresent: false, runtimeAvailable: false, ready: false, downloadUrl: WHISPER_MODEL_URL});
    await service.setConfig({provider: 'mock'});
    expect((await post(app)).status).toBe(200);
    await service.dispose();
  });

  it('logs local transcription as free and downloads its model without selecting it for chat', async () => {
    const service = new AiService(db, dir, async () => new MockEngine());
    const usage = new AiUsageLog(store);
    expect((await post(appWith(service, usage))).status).toBe(200);
    expect((await usage.report()).rows?.[0]).toMatchObject({provider: 'local', model: WHISPER_MODEL, kind: 'transcribe', cost: 0});
    await service.setConfig({provider: 'llama'});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('model bytes')));
    const app = appWith(service);
    const download = await app.request(API.aiModelDownload, {method: 'POST', headers: {...headers, [LOCAL_OWNER_HEADER]: secret}, body: JSON.stringify({url: WHISPER_MODEL_URL})});
    expect(download.status).toBe(200);
    await expect.poll(async () => (await service.status(null)).download?.done).toBe(true);
    expect(await readFile(join(dir, WHISPER_MODEL), 'utf8')).toBe('model bytes');
    expect(JSON.parse(await readFile(join(dir, `${WHISPER_MODEL}.verified.json`), 'utf8')).size).toBe(11);
    expect((await service.getConfig()).model).toBeUndefined();
    expect(await readdir(dir)).not.toContain(`${WHISPER_MODEL}.part`);
    await service.dispose();
  });

  it('caps parallel local HTTP jobs of everybody together at two, returning 429 with Retry-After', async () => {
    const ffmpeg = join(dir, 'ffmpeg');
    const whisper = join(dir, 'whisper');
    const release = join(dir, 'release');
    await writeFile(ffmpeg, `#!${process.execPath}\nprocess.exit(0);`, {mode: 0o700});
    await writeFile(whisper, `#!${process.execPath}\nconst fs = require('node:fs'); const args = process.argv.slice(2); const output = args[args.indexOf('-of') + 1]; fs.writeFileSync(${JSON.stringify(dir)} + '/' + process.pid + '.started', ''); setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) { fs.writeFileSync(output + '.json', JSON.stringify({transcription: [{offsets: {from: 0, to: 1001}, text: 'Local'}]})); process.exit(0); } }, 10);`, {mode: 0o700});
    await writeFile(join(dir, WHISPER_MODEL), 'test model');
    const local = new LocalWhisper(dir, whisper, ffmpeg);
    expect((await local.status()).modelPresent).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('model bytes')));
    await downloadPinned(WHISPER_MODEL_PIN, join(dir, WHISPER_MODEL));
    expect((await local.status()).ready).toBe(true);
    const service = new AiService(db, dir, () => local.resolve(), local);
    const app = appWith(service);
    const request = (ip: string) => app.request(API.aiTranscribe, {
      method: 'POST', headers: {...headers, [LOCAL_OWNER_HEADER]: secret}, body: JSON.stringify({assetId, pageId}),
    }, {incoming: {socket: {remoteAddress: ip}}});
    const accepted = [request('192.0.2.1'), request('192.0.2.2')];
    try {
      // Two Node children may take longer than the default 1s under full-suite load.
      await expect.poll(async () => (await readdir(dir)).filter((f) => f.endsWith('.started')).length, {timeout: 10_000}).toBe(2);
      const busy = await request('192.0.2.3');
      expect(busy.status).toBe(429);
      expect(busy.headers.get('Retry-After')).toBe('5');
      await writeFile(release, 'go');
      for (const response of await Promise.all(accepted)) {
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({text: 'Local', durationMs: 1001});
      }
      expect((await request('192.0.2.3')).status).toBe(200);
    } finally {
      await service.dispose();
      await Promise.all(accepted);
    }
  });

  it('POST transcribes with reopened provisioned receipts and no PATH or binary overrides', async () => {
    const source = join(dir, 'source');
    await mkdir(source);
    await writeFile(join(source, 'ffmpeg'), `#!${process.execPath}\nprocess.exit(0);`, {mode: 0o755});
    await writeFile(join(source, 'whisper-cli'), `#!${process.execPath}\nconst fs = require('node:fs'); const args = process.argv.slice(2); fs.writeFileSync(args[args.indexOf('-of') + 1] + '.json', JSON.stringify({transcription: [{offsets: {from: 0, to: 1250}, text: 'Managed runtime'}]}));`, {mode: 0o755});
    const archive = join(dir, 'runtime.zip');
    execFileSync('zip', ['-q', archive, 'whisper-cli', 'ffmpeg'], {cwd: source});
    const bytes = await readFile(archive);
    const pin = {status: 'supported' as const, version: 'fixture-1', url: 'https://fixture.test/runtime.zip',
      archive: 'zip' as const, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
    const pins = {'whisper-cli': {...pin, binaryPath: 'whisper-cli'}, ffmpeg: {...pin, binaryPath: 'ffmpeg'}};
    const bin = join(dir, 'bin');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(bytes))));
    await new ManagedRuntime(bin, 'fixture', pins).provision();
    // Separate model directory proves runtime lookup uses dataDir, not modelsDir.
    const models = join(dir, 'relocated', 'models');
    await mkdir(models, {recursive: true});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('model bytes')));
    await downloadPinned(WHISPER_MODEL_PIN, join(models, WHISPER_MODEL));
    vi.stubEnv('PATH', '');
    vi.stubEnv('OPENBOOK_WHISPER_BIN', '');
    vi.stubEnv('OPENBOOK_FFMPEG_BIN', '');
    const runtime = new ManagedRuntime(bin, 'fixture', pins);
    const local = new LocalWhisper(models, undefined, undefined, runtime);
    const service = new AiService(db, models, () => local.resolve(), local);
    try {
      const app = appWith(service);
      const status = await app.request(API.aiStatus, {headers: {...headers, [LOCAL_OWNER_HEADER]: secret}});
      expect((await status.json()).transcription).toMatchObject({ready: true, runtime: {tools: {
        'whisper-cli': {status: 'provisioned', available: true}, ffmpeg: {status: 'provisioned', available: true},
      }}});
      for (const tool of ['whisper-cli', 'ffmpeg'] as const) {
        expect(await runtime.binary(tool)).toContain(join(bin, tool, 'install-'));
        expect((await local.status()).runtime?.tools[tool].override).toBeUndefined();
      }
      const response = await post(app);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({text: 'Managed runtime', durationMs: 1250,
        segments: [{start: 0, end: 1.25, text: 'Managed runtime'}]});
      // Without a receipt, the same executable files must not count as managed.
      await writeFile(join(bin, 'whisper-cli', 'current.json'), '{}');
      expect((await local.status()).ready).toBe(false);
      expect((await post(app)).status).toBe(400);
    } finally { await service.dispose(); }
  });

  it('rate-limits local requests per socket IP, ignores spoofed forwarding headers, and leaves mock/cloud untouched', async () => {
    const engine = new MockEngine();
    const transcribe = vi.spyOn(engine, 'transcribe');
    let available = true;
    const service = new AiService(db, dir, async () => available ? engine : null);
    const app = appWith(service);
    const request = (ip = '192.0.2.1', forwardedFor = '') => app.request(API.aiTranscribe, {
      method: 'POST', headers: {...headers, [LOCAL_OWNER_HEADER]: secret, 'x-forwarded-for': forwardedFor}, body: JSON.stringify({assetId, pageId}),
    }, {incoming: {socket: {remoteAddress: ip}}});
    for (let i = 0; i < LOCAL_TRANSCRIPTION_RATE_LIMIT; i++) expect((await request()).status).toBe(200);
    const denied = await request('192.0.2.1', '198.51.100.1');
    expect(denied.status).toBe(429);
    expect(denied.headers.get('Retry-After')).toBe('60');
    expect(transcribe).toHaveBeenCalledTimes(LOCAL_TRANSCRIPTION_RATE_LIMIT);
    expect((await request('192.0.2.2')).status).toBe(200);
    available = false;
    await service.setConfig({provider: 'mock'});
    expect((await request()).status).toBe(200);
    await service.setConfig({provider: 'off', transcription: {provider: 'openai-compat'}});
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({text: 'Cloud'}))));
    expect((await request()).status).toBe(200);
    available = true;
    await service.setConfig({provider: 'off', transcription: {provider: 'local'}});
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_001);
    expect((await request()).status).toBe(200);
    await service.dispose();
  });

  it('returns 400 for malformed percent-encoding in model download filenames without fetching', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const app = appWith();
    for (const filename of ['bad%.bin', 'bad%ZZ.bin', 'bad%E0%A4%A.bin']) {
      const response = await app.request(API.aiModelDownload, {
        method: 'POST', headers: {...headers, [LOCAL_OWNER_HEADER]: secret},
        body: JSON.stringify({url: `https://example.test/${filename}`}),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({error: 'Invalid model download URL or filename encoding.'});
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await ai.status(null)).download).toBeUndefined();
  });

  it('returns identical 404s for missing, unreadable, unreferenced, and unrelated assets/pages', async () => {
    await ai.setConfig({provider: 'mock'});
    await store.updateInstanceConfig({ownerSubject: 'test#owner', guestAccess: 'read', emailAuthority: 'https://account.book.pub'});
    await store.setPageVisibility(pageId, 'restricted');
    await store.addMember({subject: 'https://account.book.pub#member', role: 'viewer', status: 'active'});
    const keys = await mintIdentityKeypair('k1');
    const app = createApp(store, ai, new PageHub(), {localOwnerSecret: secret,
      identity: new IdentityService(store, accountKeys({keys: [keys.publicJwk]}))});
    const now = Math.floor(Date.now() / 1000);
    const member = await signIdentity(keys.privateKey, {iss: 'https://account.book.pub', sub: 'member', name: 'Member', iat: now - 30, exp: now + 3600, jti: 'one'}, 'k1');
    const unreadable = await app.request(API.aiTranscribe, {method: 'POST', headers: {...headers, [IDENTITY_HEADER]: member}, body: JSON.stringify({assetId, pageId})});
    expect(unreadable.status).toBe(404);
    expect(await unreadable.json()).toEqual({error: 'asset not found'});
    const other = (await store.upsertPage({name: 'Other', data: snapshot()})).id;
    for (const body of [{assetId: 'missing', pageId}, {assetId: '0'.repeat(64), pageId}, {assetId, pageId: 'missing'}, {assetId, pageId: '00000000-0000-0000-0000-000000000000'}, {assetId, pageId: other}]) {
      expect((await post(app, body)).status).toBe(404);
    }
    await store.unrefAsset(assetId, pageId);
    expect((await post(app)).status).toBe(404);
  });

  it('gives actionable 400s for off/unconfigured/local unavailable and rejects malformed bodies', async () => {
    for (const provider of [undefined, 'off', 'local'] as const) {
      await ai.setConfig({provider: 'off', ...(provider ? {transcription: {provider}} : {})});
      const res = await post();
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain('Settings → AI');
    }
    for (const body of [null, {}, {assetId: 42, pageId}, {assetId, pageId: ''}]) expect((await post(appWith(), body)).status).toBe(400);
  });

  it('uses multipart verbose JSON, auth, normalized URLs, exact bytes, and audio timing', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({text: 'Hello', duration: 1.25, segments: [{start: 0, end: 1.25, text: 'Hello', id: 0}]})));
    vi.stubGlobal('fetch', fetchMock);
    const engine = new OpenAiCompatEngine('https://audio.test/v1/', 'whisper', 'openai', 'private-key');
    const result = await engine.transcribe(new Uint8Array([0, 255, 3]), {mime: 'audio/webm'});
    expect(result).toEqual({text: 'Hello', durationMs: 1250, segments: [{start: 0, end: 1.25, text: 'Hello'}]});
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://audio.test/v1/audio/transcriptions');
    expect(init.headers).toEqual({Authorization: 'Bearer private-key'});
    const form = init.body as FormData;
    expect(form.get('model')).toBe('whisper');
    expect(form.get('response_format')).toBe('verbose_json');
    expect(form.get('timestamp_granularities[]')).toBe('segment');
    expect(new Uint8Array(await (form.get('file') as Blob).arrayBuffer())).toEqual(new Uint8Array([0, 255, 3]));
  });

  it('accepts text-only JSON and derives duration from valid segments; upstream failures are safe', async () => {
    const engine = new OpenAiCompatEngine('https://audio.test', 'whisper');
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({text: 'Hi'})))
      .mockResolvedValueOnce(new Response(JSON.stringify({text: 'Hi', segments: [{start: 0, end: 2, text: 'Hi'}, {start: -1, end: 3, text: 'Bad'}]})))
      .mockResolvedValueOnce(new Response('secret', {status: 401}))
      .mockResolvedValueOnce(new Response(JSON.stringify({text: 42})));
    vi.stubGlobal('fetch', fetchMock);
    expect(await engine.transcribe(new Uint8Array())).toEqual({text: 'Hi', durationMs: 0});
    expect((await engine.transcribe(new Uint8Array())).durationMs).toBe(2000);
    await expect(engine.transcribe(new Uint8Array())).rejects.toThrow('HTTP 401');
    await expect(engine.transcribe(new Uint8Array())).rejects.toThrow('Invalid transcription');
  });

  it('HTTP client posts the contract and LocalDataClient rejects transcription', async () => {
    const result = {text: 'Hello', durationMs: 1000};
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(result), {headers: {'content-type': 'application/json'}}));
    vi.stubGlobal('fetch', fetchMock);
    expect(await new HttpDataClient('http://test').transcribeAsset(assetId, pageId)).toEqual(result);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`http://test${API.aiTranscribe}`);
    expect(JSON.parse(init.body as string)).toEqual({assetId, pageId});
    await expect(LocalDataClient.prototype.transcribeAsset.call({aiUnavailable: () => new Error('AI unavailable')} as never)).rejects.toThrow('AI unavailable');
  });
});
