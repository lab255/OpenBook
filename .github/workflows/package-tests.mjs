// Keep package discovery and the filters actually passed to pnpm together.
// The root test command recurses into the nightly server suite.
import {execFileSync} from 'node:child_process';
import {globSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';

const unit = ['@book.dev/verify', '@book.dev/sdk', '@book.dev/app', '@book.dev/mcp'];
const sharded = ['@book.dev/ui', '@book.dev/server', '@book.dev/web'];
const workspace = JSON.parse(execFileSync('pnpm', ['-r', 'list', '--depth', '-1', '--json'], {encoding: 'utf8'}));

for (const {name, path} of workspace) {
  const dir = relative(process.cwd(), path);
  if (!dir || unit.includes(name) || sharded.includes(name)) continue;
  const {scripts = {}} = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
  const hasTests = Object.keys(scripts).some(key => /^test([:-]|$)/.test(key)) ||
    globSync(['**/*.{test,spec,pg}.?(c|m)[jt]s?(x)', '**/{__tests__,test,tests}/**/*.?(c|m)[jt]s?(x)'],
      {cwd: path, exclude: ['node_modules/**', 'dist/**']}).length;
  if (hasTests) throw new Error(`No PR test job for ${dir}. Add it to unit or wire a dedicated test job before listing it in sharded.`);
}

if (!process.argv.includes('--check')) {
  execFileSync('pnpm', [...unit.flatMap(name => ['--filter', name]), 'run', 'test'], {stdio: 'inherit'});
}
