/** `openbook-server --no-require-audience`, as a child process: its contract is what it leaves
 *  in the library, and its exit code. */
import {execFile} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach, beforeEach, expect, it} from 'vitest';
import {PgliteDb} from './db';
import {PageStore} from './store';

const BIN = fileURLToPath(new URL('./bin.ts', import.meta.url));
const run = (dataDir: string) => new Promise<{code: number; stderr: string}>((resolve) => {
  execFile(process.execPath, ['--import', 'tsx', BIN, '--data-dir', dataDir, '--no-require-audience'], {timeout: 60_000}, (error, _stdout, stderr) =>
    resolve({code: error ? Number(error.code) : 0, stderr}));
});

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ob-audience-')); });
afterEach(() => rmSync(dir, {recursive: true, force: true}));

it('lets the library take sign-ins without its name again, and changes nothing else', async () => {
  const data = join(dir, 'data');
  const open = async () => new PageStore(await PgliteDb.create(data));
  let store = await open();
  await store.migrate();
  await store.updateInstanceConfig({ownerSubject: 'https://id.example#owner', audience: 'books.example', requireAudience: true, guestAccess: 'off'});
  const before = await store.getInstanceConfig();
  await store.close();

  expect(await run(data)).toMatchObject({code: 0});
  expect(existsSync(join(data, '.openbook-pglite.lock'))).toBe(false);
  store = await open();
  expect(await store.getInstanceConfig()).toEqual({...before, requireAudience: false});
  await store.close();
}, 120_000);

it('makes no library where there is none', async () => {
  const {code, stderr} = await run(join(dir, 'typo'));
  expect([code, existsSync(join(dir, 'typo'))]).toEqual([2, false]);
  expect(stderr).toContain('not an OpenBook data directory');
}, 60_000);
