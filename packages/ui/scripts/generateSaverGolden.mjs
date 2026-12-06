// Usage from the repository root: node packages/ui/scripts/generateSaverGolden.mjs [git-ref]
// No production file is replaced and no reference implementation is committed.
import {execFileSync} from 'node:child_process';
import {writeFileSync, unlinkSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const cwd = fileURLToPath(new URL('..', import.meta.url));
const reference = execFileSync('git', ['rev-parse', process.argv[2] ?? 'd739575f449f43e6f19af78dfc63fbf5db8edf98'], {cwd, encoding: 'utf8'}).trim();
const temporary = new URL('../src/blockeditor/.saver-main.generated.ts', import.meta.url);
writeFileSync(temporary, execFileSync('git', ['show', `${reference}:packages/ui/src/blockeditor/saver.ts`], {cwd}), {flag: 'wx'});
const runner = new URL('./.saverGolden.generated.test.ts', import.meta.url);
try {
  writeFileSync(runner, readFileSync(new URL('./saverGolden.runner.ts', import.meta.url)), {flag: 'wx'});
  execFileSync('pnpm', ['exec', 'vitest', 'run', 'scripts/.saverGolden.generated.test.ts'], {cwd, stdio: 'inherit', env: {...process.env, OPENBOOK_SAVER_REFERENCE: reference}});
} finally { unlinkSync(temporary); unlinkSync(runner); }
