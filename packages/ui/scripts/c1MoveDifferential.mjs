import {execFileSync, spawnSync} from 'node:child_process';
import {writeFileSync, unlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../../..', import.meta.url));
const generated = fileURLToPath(new URL('../src/blockeditor/c1Baseline.gen.ts', import.meta.url));
const baseline = execFileSync('git', ['rev-parse', process.env.OPENBOOK_C1_BASELINE || 'origin/main'], {cwd: root, encoding: 'utf8'}).trim();
try {
  writeFileSync(generated, execFileSync('git', ['show', `${baseline}:packages/ui/src/blockeditor/model.ts`], {cwd: root}));
  const run = spawnSync('pnpm', ['--filter', '@book.dev/ui', 'exec', 'vitest', 'run', 'src/blockeditor/__tests__/c1MoveDifferential.test.ts'], {
    cwd: root, env: {...process.env, OPENBOOK_C1_DIFFERENTIAL: '1'}, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${run.stdout || ''}\n${run.stderr || ''}`;
  const line = output.split('\n').find(line => line.startsWith('C1_DIFFERENTIAL '));
  if (!line) { process.stderr.write(output); process.exitCode = run.status || 1; }
  else {
    const result = {...JSON.parse(line.slice('C1_DIFFERENTIAL '.length)), baseline};
    const destination = `${root}/docs/verification/c1-move-differential.json`;
    writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(result.summary, null, 2)}\nResults: ${destination}\n`);
    process.exitCode = run.status || 0;
  }
} finally { try { unlinkSync(generated); } catch { /* Already removed after an interrupted run. */ } }
