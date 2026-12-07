import {execFileSync, spawnSync} from 'node:child_process';
import {writeFileSync, unlinkSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../../..', import.meta.url));
const generated = fileURLToPath(new URL('../src/blockeditor/c1Baseline.gen.ts', import.meta.url));
const resultFile = `${generated}.json`;
const baseline = execFileSync('git', ['rev-parse', process.env.OPENBOOK_C1_BASELINE || 'origin/main'], {cwd: root, encoding: 'utf8'}).trim();
try {
  writeFileSync(generated, execFileSync('git', ['show', `${baseline}:packages/ui/src/blockeditor/model.ts`], {cwd: root}));
  const run = spawnSync('pnpm', ['--filter', '@book.dev/ui', 'exec', 'vitest', 'run', 'src/blockeditor/__tests__/c1MoveDifferential.test.ts', 'src/blockeditor/__tests__/c1TypingCost.test.ts'], {
    cwd: root, env: {...process.env, OPENBOOK_C1_DIFFERENTIAL: '1', OPENBOOK_C1_RESULT: resultFile}, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${run.stdout || ''}\n${run.stderr || ''}`;
  const timing = output.split('\n').find(line => line.startsWith('C1_TYPING_COST '));
  if (timing) writeFileSync(`${root}/docs/verification/c1-typing-cost.json`, `${JSON.stringify({...JSON.parse(timing.slice('C1_TYPING_COST '.length)), baseline}, null, 2)}\n`);
  const line = output.split('\n').find(line => line.startsWith('C1_DIFFERENTIAL '));
  if (!line) { process.stderr.write(output); process.exitCode = run.status || 1; }
  else {
    const result = {...JSON.parse(readFileSync(resultFile, 'utf8')), baseline};
    const destination = `${root}/docs/verification/c1-move-differential.json`;
    writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(result.summary, null, 2)}\nResults: ${destination}\n`);
    if (run.status) process.stderr.write(output);
    process.exitCode = run.status || 0;
  }
} finally { for (const path of [generated,resultFile]) try { unlinkSync(path); } catch { /* Already removed after an interrupted run. */ } }
