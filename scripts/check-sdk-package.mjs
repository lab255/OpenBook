// Exercise the published files after build:libs, outside workspace resolution.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';

const sdk = resolve(import.meta.dirname, '../packages/sdk');
const consumer = mkdtempSync(join(tmpdir(), 'sdk-consumer-'));
try {
  const archive = join(consumer, 'sdk.tgz');
  execFileSync('pnpm', ['pack', '--out', archive], {cwd: sdk});
  const modules = join(consumer, 'node_modules');
  const installed = join(modules, '@book.dev/sdk');
  mkdirSync(installed, {recursive: true});
  execFileSync('tar', ['-xzf', archive, '-C', installed, '--strip-components=1']);
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));

  // Reuse only declared runtime dependencies at the lockfile versions, offline.
  for (const name of Object.keys(pkg.dependencies)) {
    const target = join(modules, name);
    mkdirSync(dirname(target), {recursive: true});
    symlinkSync(join(sdk, 'node_modules', name), target, 'dir');
  }

  assert.ok(pkg.exports['.'], 'Missing SDK root export');
  for (const [path, conditions] of Object.entries(pkg.exports)) {
    const specifier = JSON.stringify(pkg.name + path.slice(1));
    console.log('import', specifier);
    execFileSync(process.execPath, ['--input-type=module', '-e', `import ${specifier}`],
      {cwd: consumer, stdio: 'inherit'});
    if (conditions.require || conditions.default || typeof conditions === 'string') {
      console.log('require', specifier);
      execFileSync(process.execPath, ['--input-type=commonjs', '-e', `require(${specifier})`],
        {cwd: consumer, stdio: 'inherit'});
    }
  }
} finally {
  rmSync(consumer, {recursive: true, force: true});
}
