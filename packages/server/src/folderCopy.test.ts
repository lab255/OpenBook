/** The book folder is only a copy: whatever is wrong with it, the server starts, keeps running and says so. */
import {chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import type {FSWatcher} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {HttpDataClient, type FolderCopyState, type PageSnapshot} from '@book.dev/sdk';
import {BookMirror} from './mirror';
import {startServer, type RunningServer} from './server';
import {refuseLinks} from './testUtils/refuseLinks';

const LOCK = '.openbook-mirror.lock';
const data: PageSnapshot = {editorjs: {blocks: []}, values: [], names: []};
const modesApply = process.platform !== 'win32' && process.getuid?.() !== 0;

let dir: string;
let bookDir: string;
let server: RunningServer | null = null;
let undo: (() => void) | null = null;
const uncaught: unknown[] = [];
const onUncaught = (err: unknown): void => void uncaught.push(err);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ob-folder-copy-'));
  bookDir = join(dir, 'books');
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  process.on('unhandledRejection', onUncaught);
  process.on('uncaughtException', onUncaught);
});

afterEach(async () => {
  await server?.close();
  server = null;
  undo?.();
  undo = null;
  process.off('unhandledRejection', onUncaught);
  process.off('uncaughtException', onUncaught);
  vi.restoreAllMocks();
  if (existsSync(bookDir)) chmodSync(bookDir, 0o755);
  rmSync(dir, {recursive: true, force: true});
  expect(uncaught.splice(0)).toEqual([]);
});

const start = async (folder = bookDir): Promise<HttpDataClient> => {
  server = await startServer({host: '127.0.0.1', port: 0, dataDir: join(dir, 'data'), bookDir: folder});
  return new HttpDataClient(server.url);
};
const copyIs = (client: HttpDataClient, state: FolderCopyState): Promise<void> =>
  vi.waitFor(async () => expect((await client.getBackupStatus()).folderCopy).toBe(state), {timeout: 15_000, interval: 50});
const savesPages = async (client: HttpDataClient, name: string): Promise<void> => {
  const {id} = await client.savePage({name, data});
  expect((await client.getPage(id))?.name).toBe(name);
};

describe('a start with a folder that takes no copy', () => {
  it('runs with the copy where the folder only refuses hard links', async () => {
    undo = refuseLinks('EPERM', LOCK);
    const client = await start();
    await copyIs(client, 'on');
    expect(existsSync(join(bookDir, LOCK))).toBe(true);
    await server!.close();
    server = null;
    expect(existsSync(join(bookDir, LOCK))).toBe(false);
  }, 30_000);

  it.each<[string, () => string]>([
    ['the folder is a file', () => {
      writeFileSync(bookDir, 'x');
      return bookDir;
    }],
    ['the folder is missing and can’t be made', () => {
      writeFileSync(join(dir, 'file'), 'x');
      return join(dir, 'file', 'books');
    }],
    ['the lock’s name is taken by a folder', () => {
      mkdirSync(join(bookDir, LOCK), {recursive: true});
      return bookDir;
    }],
    ...(modesApply ? [['the folder is read-only', () => {
      mkdirSync(bookDir, {mode: 0o555});
      return bookDir;
    }] as [string, () => string]] : []),
  ])('%s', async (_name, prepare) => {
    const client = await start(prepare());
    await copyIs(client, 'off');
    await savesPages(client, 'Saved');
  }, 30_000);

  it('a fault after the folder was claimed leaves no lock, timer or watcher', async () => {
    const failure = vi.spyOn(BookMirror.prototype as unknown as {commitRuntimeFlip(): Promise<void>}, 'commitRuntimeFlip')
      .mockRejectedValue(new Error('broken'));
    const client = await start();
    await copyIs(client, 'off');
    expect(existsSync(join(bookDir, LOCK))).toBe(false);
    const failed = failure.mock.contexts[0] as unknown as {watchers: unknown[]; flushTimer: unknown; closed: boolean};
    expect(failed).toMatchObject({watchers: [], flushTimer: null, closed: true});
  }, 30_000);

  it('a server without a folder says nothing about a copy', async () => {
    server = await startServer({host: '127.0.0.1', port: 0, dataDir: join(dir, 'data')});
    expect(await new HttpDataClient(server.url).getBackupStatus()).not.toHaveProperty('folderCopy');
  }, 30_000);
});

describe('a folder that goes wrong after the start', () => {
  it('is removed and replaced by a file, then given back', async () => {
    const client = await start();
    await copyIs(client, 'on');
    rmSync(bookDir, {recursive: true, force: true});
    writeFileSync(bookDir, 'x');
    await savesPages(client, 'Kept');
    await copyIs(client, 'off');
    rmSync(bookDir);
    await copyIs(client, 'on');
  }, 30_000);

  it.runIf(modesApply)('may no longer be written', async () => {
    const client = await start();
    await copyIs(client, 'on');
    chmodSync(bookDir, 0o555);
    await savesPages(client, 'Kept');
    await copyIs(client, 'off');
  }, 30_000);

  it('can no longer be watched', async () => {
    const made = vi.spyOn(BookMirror, 'create');
    const client = await start();
    const mirror = await made.mock.results[0].value as unknown as {watchers: FSWatcher[]};
    const [watcher] = mirror.watchers;
    watcher.emit('error', Object.assign(new Error('gone'), {code: 'EPERM'}));
    expect(mirror.watchers).not.toContain(watcher);
    await savesPages(client, 'Kept');
    await copyIs(client, 'on');
  }, 30_000);
});
