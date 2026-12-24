// Discover configs independently of package scripts. A second suite in an
// already-sharded package needs its own invocation.
// Checks command coverage only. Job and step conditions (if:) still need
// review, including the pull-request-only job that runs the viewer suite.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const manual = new Set([
  'packages/web/playwright.canvas-layers.config.ts', // same e2e suite against a local production server
  'packages/web/playwright.gutter.config.ts', // video capture of shared-gutter-prototype
  'packages/web/playwright.slash-polish.config.ts', // video capture of slash-polish
  'packages/web/playwright.immediacy.config.ts', // single-process startup tracing
]);
const ci = readFileSync(new URL('./ci.yml', import.meta.url), 'utf8');
const covered = new Set();
// Join shell continuations and indented options in folded YAML commands
// before deciding whether Playwright used its default config.
const commands = ci.replace(/\\\r?\n[ \t]*/g, ' ').replace(/\r?\n[ \t]+(?=--?\w)/g, ' ');
for (const line of commands.split('\n')) {
  const run = line.match(/^\s*(?:run: )?pnpm --dir packages\/web exec playwright test (.*)$/);
  if (!run) continue;
  const config = run[1].match(/(?:^|\s)(?:-c|--config)[ =](\S+)/);
  covered.add('packages/web/' + (config?.[1] ?? 'playwright.config.ts'));
}
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '*playwright*config.*'], {encoding: 'utf8'});
for (const file of files.split('\0')) {
  if (!/(^|\/)playwright[^/]*\.config\.[cm]?[jt]s$/.test(file)) continue;
  if (!manual.has(file) && !covered.has(file)) throw new Error(`No PR Playwright job runs ${file}. Wire it into ci.yml.`);
}
