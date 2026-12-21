// Rebuild the app after regenerating tokens, then render an offline comparison.
// Usage: node scripts/capture-able-comparison.mjs /absolute/path/to/captures
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';

if (!process.argv[2]) throw new Error('Provide an output directory outside git.');
const out = resolve(process.argv[2]);
const root = resolve(import.meta.dirname, '..');
const tokens = readFileSync(join(root, 'packages/ui/src/lib/ableTokens.gen.ts'), 'utf8');
const revision = tokens.match(/^\/\/ Generated .* at ([0-9a-f]+)\./)?.[1];
if (!revision) throw new Error('Missing source revision in generated tokens.');

function pnpm(args, env = {}) {
  execFileSync('pnpm', args, {
    cwd: root, stdio: 'inherit', shell: process.platform === 'win32', env: {...process.env, ...env},
  });
}

// Both the Next shell and fixture server consume built libraries.
try {
  pnpm(['build:libs'], {VITE_ADS_CAPTURE: '1'});
  pnpm(['--filter', '@book.dev/web', 'exec', 'playwright', 'test', 'able-comparison.spec.ts',
    '--grep', 'Able comparison', '--workers=1', '--retries=0', '--reporter=list'], {
    WATCHPACK_POLLING: 'true', CI: '1', SINGLE_PROCESS: '1',
    OPENBOOK_WEB_PORT: process.env.OPENBOOK_WEB_PORT ?? '3741', ADS1_DIR: out, ADS1_BASELINE: '0',
  });
} finally {
  // Never leave the reference palette in dist for a subsequent web/app build.
  pnpm(['--filter', '@book.dev/ui', 'run', 'build']);
}

const images = {};
const table = [
  `# Able ${revision} · Contrast relative to 1`, '',
  '| Scene | Probe | Scheme | Today | OpenBook | Mix | House |',
  '| --- | --- | --- | --- | --- | --- | --- |',
];
for (const scene of ['document', 'settings', 'form', 'menu', 'palette', 'violet', 'controls', 'teal']) {
  for (const scheme of ['light', 'dark']) {
    const probes = new Map();
    for (const kit of ['today', 'openbook', 'mix', 'house']) {
      const key = [scene, scheme, kit].join('-');
      const {ratios} = JSON.parse(readFileSync(join(out, key + '.json'), 'utf8'));
      const image = readFileSync(join(out, key + '.png')).toString('base64');
      images[key] = {image: 'data:image/png;base64,' + image, ratios: {}};
      for (const [name, {ratio}] of Object.entries(ratios)) {
        images[key].ratios[name] = ratio;
        if (!probes.has(name)) probes.set(name, []);
        probes.get(name).push(ratio);
      }
    }
    for (const [name, values] of probes) {
      table.push(`| ${scene} | ${name} | ${scheme} | ${values.join(' | ')} |`);
    }
  }
}
const template = readFileSync(join(import.meta.dirname, 'able-comparison.html'), 'utf8');
writeFileSync(join(out, 'comparison.html'), template.replace('{{revision}}', revision)
  .replace('{{captures}}', () => JSON.stringify(images)));
writeFileSync(join(out, 'contrast.md'), table.join('\n') + '\n');
writeFileSync(join(out, 'kits.txt'), tokens.split('\n').slice(0, 4).join('\n') + '\n');
console.log('Comparison written to', join(out, 'comparison.html'));
