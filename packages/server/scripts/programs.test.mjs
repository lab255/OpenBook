/**
 * Run with Node or Bun and nothing installed: programs that the server starts get only the
 * settings they need. What a runtime passes on by itself differs, so this also runs with the Bun
 * version that the release builds with. The program it starts here notes what it was given.
 */
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runProgram, startProgram} from '../src/programs.ts';

const NOTE = 'require("node:fs").writeFileSync(process.env.TMPDIR + "/" + process.env.LC_TEST, JSON.stringify({...process.env, https_proxy: process.env.https_proxy}))';
const OWN = ['OPENBOOK_LOCAL_OWNER_SECRET', 'OPENBOOK_ACCESS_TOKEN', 'OPENBOOK_DATABASE_URL', 'DATABASE_URL', 'ABLE_OAUTH_CLIENT_SECRET', 'SOMETHING_ELSE'];
const KINDS = {unpacking: [], speech: ['WHISPER_TEST'], localAi: ['HF_HOME']};

if (process.argv[2] === '--start') {
  process.env.LC_TEST = process.argv[3]; // where this one notes it
  const [kind, how] = process.argv[3].split('.');
  const listed = Object.keys(process.env).some((name) => name.toUpperCase() === 'HTTPS_PROXY');
  if (!listed) console.log(`proxy not listed here; asked for by name: ${process.env.https_proxy ?? 'missing'}`);
  if (how === 'run') await runProgram(kind, process.execPath, ['-e', NOTE]);
  else await new Promise((done, failed) => startProgram(kind, process.execPath, ['-e', NOTE], {stdio: 'inherit'}).once('error', failed).once('exit', done));
  process.exit();
}

const dir = mkdtempSync(join(tmpdir(), 'openbook-programs-'));
try {
  const given = {...Object.fromEntries([...OWN, 'WHISPER_TEST', 'HF_HOME'].map((name) => [name, 'made-up'])), TMPDIR: dir, https_proxy: 'http://proxy.test'};
  for (const [kind, more] of Object.entries(KINDS)) for (const how of ['start', 'run']) {
    const {status} = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--start', `${kind}.${how}`], {stdio: 'inherit', env: {...process.env, ...given}});
    const got = JSON.parse(readFileSync(join(dir, `${kind}.${how}`), 'utf8'));
    const extra = Object.keys(got).filter((name) => got[name] === 'made-up').sort();
    const passed = status === 0 && String(extra) === String(more) && got.https_proxy === 'http://proxy.test' && Object.keys(got).some((name) => name.toUpperCase() === 'PATH');
    console.log(`${passed ? 'ok' : 'FAILED'}: ${kind}, ${how}${passed ? '' : ` got ${Object.keys(got)}, proxy ${got.https_proxy}`}`);
    if (!passed) process.exitCode = 1;
  }
} finally {
  rmSync(dir, {recursive: true, force: true});
}
