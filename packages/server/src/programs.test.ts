import {execFile} from 'node:child_process';
import {chmodSync, existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {promisify} from 'node:util';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {MlxEngine} from './ai/providers';
import {runWhisperProcess} from './ai/whisper';
import {runCli} from './cli';
import {programEnv} from './programs';
import {startServer} from './server';

vi.mock('./server', async (original) => ({...await original<typeof import('./server')>(), startServer: vi.fn(async () => ({close: async () => {}}))}));

const exec = promisify(execFile);
/** Made-up values of what belongs to the library alone. */
const own = {
  OPENBOOK_LOCAL_OWNER_SECRET: 'made-up-owner', OPENBOOK_ACCESS_TOKEN: 'made-up-token', OPENBOOK_WORKSPACE_SYNC_TOKEN: 'made-up-sync',
  OPENBOOK_DATABASE_URL: 'postgres://made-up', DATABASE_URL: 'postgres://made-up-too', ABLE_OAUTH_CLIENT_SECRET: 'made-up-client',
};
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openbook-programs-'));
  for (const [name, value] of Object.entries(own)) vi.stubEnv(name, value);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, {recursive: true, force: true}); });

/** Only a pure `import type` may name the module that starts programs, in whatever way it is written. */
const typesOnly = /\bimport\s+type\s+(\{[^}]*\}|\*\s*as\s+\w+|(?!from\b)\w+)\s*from\s*(['"])(node:)?child_process\2/g;
const startsPrograms = (source: string): boolean =>
  /(['"`])(node:)?(child_process|cluster)\1|Bun\.(spawn|\$)|from\s*['"]bun['"]/.test(source.replace(typesOnly, ''));

it.each(['node:child_process', 'child_process'].flatMap((from) => [
  `import {spawn} from '${from}';`, `import {spawn} from "${from}"`, `import{spawn}from'${from}'`,
  `import {\n  spawn,\n  type ChildProcess,\n} from '${from}';`, `import {type ChildProcess, spawn} from '${from}';`, `import {type ChildProcess} from '${from}';`,
  `import programs from '${from}';`, `import type from '${from}';`, `import programs, {spawn} from '${from}';`, `import * as programs from '${from}';`,
  `import {spawn}\n  from\n  '${from}';`, `import '${from}';`,
  `import type {ChildProcess} from '${from}';\nimport {spawn} from '${from}';`, `import type {A} from './a'\nimport {spawn} from '${from}'`,
  `export {spawn} from '${from}';`, `export {\n  spawn,\n} from '${from}';`, `export * from '${from}';`, `export * as programs from '${from}';`,
  `const {spawn} = require('${from}');`, `require( "${from}" ).spawn('x');`, `createRequire(import.meta.url)('${from}');`, `import programs = require('${from}');`,
  `const {spawn} = await import('${from}');`, `await import(\n  \`${from}\`\n);`, `await import(/* later */ '${from}');`, `process.getBuiltinModule('${from}');`,
]))('sees that a file can start programs: %j', (source) => expect(startsPrograms(source)).toBe(true));

it.each(['node:child_process', 'child_process'].flatMap((from) => [
  `import type {ChildProcess} from '${from}';`, `import type {\n  ChildProcess,\n  SpawnOptions,\n} from "${from}";`, `import type * as programs from '${from}';`, `import type programs from '${from}';`,
]))('lets a file use the types alone: %j', (source) => expect(startsPrograms(source)).toBe(false));

it('starts programs in one place only, which says what they get', () => {
  const sources = ['src', '../mcp/src', '../sdk/src'].flatMap((root) => globSync(`${root}/**/*.{ts,mts,js,mjs}`))
    .filter((file) => !/\.(test|pg|bench|fixture|diagnostic)\.|testUtils/.test(file));
  expect(sources).toContain(join('src', 'programs.ts'));
  expect(sources.filter((file) => startsPrograms(readFileSync(file, 'utf8')))).toEqual([join('src', 'programs.ts')]);
  // External tools have a list of their own.
  expect(sources.filter((file) => /new StdioClientTransport/.test(readFileSync(file, 'utf8')))).toEqual([join('src', 'ai', 'mcpClients.ts')]);
  expect(readFileSync(join('src', 'ai', 'mcpClients.ts'), 'utf8')).toMatch(/new StdioClientTransport\(\{[^}]*\benv,/);
});

it('passes on a proxy that the runtime knows but doesn’t list', () => {
  const unlisted = (env: NodeJS.ProcessEnv) => Object.defineProperties({PATH: '/bin'}, Object.fromEntries(Object.entries(env).map(([name, value]) => [name, {value, enumerable: false}]))) as NodeJS.ProcessEnv;
  expect(programEnv('localAi', unlisted({https_proxy: 'http://a', OPENBOOK_ACCESS_TOKEN: 'x'}))).toEqual({PATH: '/bin', https_proxy: 'http://a'});
  expect(programEnv('speech', unlisted({NO_PROXY: 'localhost'}))).toEqual({PATH: '/bin', no_proxy: 'localhost'});
  // One that is listed stays as it is, and isn't there twice.
  expect(programEnv('speech', {HTTPS_PROXY: 'http://b'})).toEqual({HTTPS_PROXY: 'http://b'});
});

it('gives a program what it needs, and nothing of the library’s own', () => {
  const needed = {PATH: '/bin', HOME: '/home/me', TMPDIR: '/tmp', LANG: 'de_DE.UTF-8', LC_ALL: 'C', https_proxy: 'http://proxy', NO_PROXY: 'localhost', SSL_CERT_FILE: '/ca.pem', NIX_SSL_CERT_FILE: '/nix.pem'};
  const windows = {Path: 'C:\\bin', SystemRoot: 'C:\\Windows', PATHEXT: '.EXE', TEMP: 'C:\\Temp', UserProfile: 'C:\\me', 'ProgramFiles(x86)': 'C:\\x86'};
  const speech = {WHISPER_ARG_THREADS: '4', GGML_METAL_PATH_RESOURCES: '/metal', CUDA_VISIBLE_DEVICES: '0'};
  const localAi = {HF_HOME: '/models', HF_TOKEN: 'for-models', VIRTUAL_ENV: '/venv', PYENV_ROOT: '/pyenv', ASDF_PYTHON_VERSION: '3.12.1'};
  const all = {...needed, ...windows, ...speech, ...localAi, ...own, PGPASSWORD: 'x', OPENBOOK_DATA_DIR: '/data', GITHUB_TOKEN: 'x', NODE_OPTIONS: '--inspect'};
  expect(programEnv('unpacking', all)).toEqual({...needed, ...windows});
  expect(programEnv('speech', all)).toEqual({...needed, ...windows, ...speech});
  expect(programEnv('localAi', all)).toEqual({...needed, ...windows, ...localAi});
});

/** A program that notes what it was given, and stays for `seconds`. */
const standIn = (name: string, seconds: number): string => {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\nenv > "$0.part" && mv "$0.part" "$0.env"\nexec sleep ${seconds}\n`);
  chmodSync(file, 0o755);
  return file;
};
const given = (file: string): string => readFileSync(`${file}.env`, 'utf8');

it.skipIf(process.platform === 'win32')('gives speech programs only that', async () => {
  const program = standIn('whisper-cli', 0);
  await runWhisperProcess(program, [], new AbortController().signal);
  expect(given(program)).toContain('PATH=');
  expect(given(program)).not.toMatch(/made-up|OPENBOOK/);
});

it.skipIf(process.platform === 'win32')('gives the local AI server only that, also when it is started again', async () => {
  const program = standIn('mlx_lm.server', 20);
  const real = {platform: process.platform, arch: process.arch};
  Object.defineProperties(process, {platform: {value: 'darwin'}, arch: {value: 'arm64'}});
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`);
  vi.stubEnv('HF_HOME', '/models');
  vi.stubGlobal('fetch', async () => { throw new Error('not there yet'); });
  const engine = new MlxEngine('http://127.0.0.1:9', 'model', true);
  try {
    for (let start = 0; start < 2; start += 1) {
      const stop = new AbortController();
      const ready = engine.ensureReady(stop.signal).catch(() => undefined);
      await expect.poll(() => existsSync(`${program}.env`), {timeout: 10_000}).toBe(true);
      expect(given(program)).toContain('HF_HOME=/models');
      expect(given(program)).not.toMatch(/made-up|OPENBOOK/);
      rmSync(`${program}.env`);
      await new Promise((done) => setTimeout(done, 1600)); // until it counts as started
      stop.abort();
      await ready;
      await engine.dispose();
    }
  } finally {
    vi.unstubAllGlobals();
    Object.defineProperties(process, {platform: {value: real.platform}, arch: {value: real.arch}});
  }
});

describe.skipIf(process.platform === 'win32')('the local AI server', () => {
  const real = {platform: process.platform, arch: process.arch};
  beforeEach(() => {
    Object.defineProperties(process, {platform: {value: 'darwin'}, arch: {value: 'arm64'}});
    vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`);
    vi.stubGlobal('fetch', async () => { throw new Error('not there yet'); });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperties(process, {platform: {value: real.platform}, arch: {value: real.arch}});
  });
  /** A stand-in that writes down the number of each of its processes. */
  const counted = (): (() => number[]) => {
    const pids = join(dir, 'pids');
    writeFileSync(join(dir, 'mlx_lm.server'), `#!/bin/sh\necho $$ >> "${pids}"\nexec sleep 20\n`, {mode: 0o755});
    return () => existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').map(Number) : [];
  };
  const runs = (pid: number): boolean => { try { return process.kill(pid, 0); } catch { return false; } };

  it('is started once for everybody who waits, and one of them can leave', async () => {
    const started = counted();
    const engine = new MlxEngine('http://127.0.0.1:9', 'model', true);
    const leaves = new AbortController();
    const first = engine.ensureReady(leaves.signal);
    const others = [engine.ensureReady(), engine.ensureReady()];
    await expect.poll(started, {timeout: 10_000}).toHaveLength(1);
    leaves.abort(new Error('left'));
    await expect(first).rejects.toThrow('left');
    vi.stubGlobal('fetch', async () => new Response('{}'));
    await Promise.all(others);
    expect(started()).toHaveLength(1);
    expect(runs(started()[0])).toBe(true);
    await engine.dispose();
    await expect.poll(() => runs(started()[0]), {timeout: 10_000}).toBe(false);
  });

  it('ends with the service, also while it starts', async () => {
    const started = counted();
    const engine = new MlxEngine('http://127.0.0.1:9', 'model', true);
    const early = engine.ensureReady().catch((error: Error) => error.message);
    await engine.dispose();
    expect(await early).toBe('The MLX server was stopped.');
    const waits = engine.ensureReady().catch((error: Error) => error.message);
    await expect.poll(started, {timeout: 10_000}).toHaveLength(1);
    await engine.dispose();
    expect(await waits).toBe('The MLX server was stopped.');
    await expect.poll(() => runs(started()[0]), {timeout: 10_000}).toBe(false);
    expect(started()).toHaveLength(1);
  });
});

it('takes its private settings from the environment, and leaves none of them there', async () => {
  const before = Object.fromEntries((['SIGINT', 'SIGTERM'] as const).map((signal) => [signal, process.listeners(signal)]));
  vi.stubEnv('ABLE_OAUTH_CLIENT_ID', 'client');
  vi.mocked(startServer).mockImplementationOnce(async () => {
    expect(Object.keys(own).filter((name) => name in process.env)).toEqual([]);
    return {close: async () => {}} as never;
  });
  await runCli();
  expect(vi.mocked(startServer).mock.calls[0][0]).toMatchObject({
    localOwnerSecret: 'made-up-owner', accessToken: 'made-up-token', librarySyncToken: 'made-up-sync',
    databaseUrl: 'postgres://made-up', ableOauthClientId: 'client', ableOauthClientSecret: 'made-up-client',
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) for (const one of process.listeners(signal)) if (!before[signal].includes(one)) process.off(signal, one);
});

const bun = await exec('bun', ['--version']).then(() => true, () => false);
const passes = async (runtime: string) => {
  const {stdout} = await exec(runtime, [join('scripts', 'programs.test.mjs')]);
  expect(stdout.match(/^ok: /gm)).toHaveLength(6);
};
it('does so in Node', () => passes(process.execPath));
it.skipIf(!bun)('does so in Bun', () => passes('bun')); // the desktop checks always run it
