/**
 * The start the server refuses, as the desktop app sees it: a child process and
 * its exit code. The app turns network access off on this code and starts again,
 * so the code has to be distinct, and the refused start must leave the library
 * free for the next one.
 */
import {execFile, spawn} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach, describe, expect, it} from 'vitest';
import {EXIT_NEEDS_OWNER, ExposureNeedsOwnerError, startFailureExitCode} from './server';

const BIN = fileURLToPath(new URL('./bin.ts', import.meta.url));
const NODE_ARGS = ['--import', 'tsx', BIN];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});

function env(dir: string): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {...process.env, HOME: dir};
  for (const name of Object.keys(clean)) if (name.startsWith('OPENBOOK_')) delete clean[name];
  return clean;
}

function startAndExit(dir: string, args: string[]): Promise<{code: number; stderr: string}> {
  return new Promise((resolve) => {
    execFile(process.execPath, [...NODE_ARGS, '--data-dir', join(dir, 'data'), ...args], {env: env(dir), timeout: 60_000}, (err, _out, stderr) => {
      resolve({code: err ? Number(err.code ?? -1) : 0, stderr});
    });
  });
}

describe('a start refused for want of an owner', () => {
  it('has its own exit code', () => {
    expect(EXIT_NEEDS_OWNER).toBe(78);
    expect(startFailureExitCode(new ExposureNeedsOwnerError('no owner'))).toBe(78);
    expect(startFailureExitCode(new Error('anything else'))).toBe(1);
    expect(startFailureExitCode('not an error')).toBe(1);
  });

  it('exits with that code, and the same library then starts without network access', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ob-start-'));
    dirs.push(dir);

    const refused = await startAndExit(dir, ['--host', '0.0.0.0', '--port', '0']);
    expect(refused.code).toBe(EXIT_NEEDS_OWNER);
    expect(refused.stderr).toContain('refuses to bind');

    const child = spawn(process.execPath, [...NODE_ARGS, '--data-dir', join(dir, 'data'), '--host', '127.0.0.1', '--port', '0'], {env: env(dir)});
    try {
      const ready = await new Promise<string>((resolve, reject) => {
        let out = '';
        child.stdout.on('data', (chunk) => {
          out += String(chunk);
          if (out.includes('127.0.0.1:')) resolve(out);
        });
        child.on('exit', (code) => reject(new Error(`the second start exited with ${code}`)));
      });
      expect(ready).toContain('127.0.0.1:');
    } finally {
      child.removeAllListeners('exit');
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      await gone;
    }
  }, 90_000);
});
