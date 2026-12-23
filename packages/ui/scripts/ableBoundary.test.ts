import {readFileSync} from 'node:fs';
import {expect, it} from 'vitest';
import {assertAbleBoundary, assertControlStyles} from './ableBoundary.mjs';

it('keeps Able behind its wrapper, and out of the viewer, exports and their CSS', () => {
  const src = '/repo/packages/ui/src/';
  const wrapper = `${src}components/ui/able/controls.tsx`;
  const app = new Map([
    [`${src}components/AiSettings.tsx`, [wrapper]],
    [wrapper, ['@able.online/design/react']],
    [`${src}export/toHtml.ts`, [`${src}lib/themes.ts`]],
  ]);
  const check = (lane: 'app' | 'viewer', graph: Map<string, string[]>, css = '.obe-root{color:red}') =>
    () => assertAbleBoundary(lane, graph, {'style.css': css});
  expect(check('app', app)).not.toThrow();
  expect(check('app', new Map([...app, [`${src}components/Call.tsx`, ['@able.online/design/react']]]))).toThrow('not directly');
  expect(check('app', new Map([...app, [`${src}lib/themes.ts`, [wrapper]]]))).toThrow('reachable from the export code');
  expect(check('app', app, '.able-Checkbox{}')).toThrow('style.css contains able-C');
  expect(check('viewer', new Map([[`${src}viewer/index.tsx`, []]]))).not.toThrow();
  expect(check('viewer', app)).toThrow('reached the viewer');
});

it('gives the built controls a colour scheme, and no rule that restyles the whole page', () => {
  const track = '.able-SegmentedControl{background:var(--lightningcss-light,red)var(--lightningcss-dark,blue)}';
  const scheme = '.ob-able{--lightningcss-light:initial;--lightningcss-dark: ;color-scheme:light}'
    + '.dark .ob-able{--lightningcss-light: ;--lightningcss-dark:initial;color-scheme:dark}';
  const scoped = '.able-Radio:has([data-hovered]):not([data-disabled],:has([data-readonly])){color:red}'
    + ':where(:has(>:is(a,.able-Link))) .able-HelpTip,:is(.able-Checkbox,.able-Radio):has([data-pressed]){}'
    + ':where([data-a]) :where(:is(.b,.c):has(.d)):where(:not(:has(.e))),label:has(input),@media (width>1px){.b:not(:has(.c)){}}';
  expect(() => assertControlStyles(track + scheme + scoped)).not.toThrow();
  expect(() => assertControlStyles(track)).toThrow('no scheme');
  expect(() => assertControlStyles(track + scheme.split('.dark')[0])).toThrow('no scheme');
  for (const bare of [
    ':has(>.able-Texture[data-ground="group"]){}',
    '@scope([data-a],:has(>.able-Texture)) to (.b){}',
    ':where(:has(>.a)){}',
    ':is([data-a],:has(>.a)){}',
    ':not(:has(.a,.b)):before{}',
    '.b,:where(:is(:where(:has(>:is(.a,.b))))):hover{}',
    ':where([data-a]) *:has(.a){}',
    ':where(.b:has(.a),:not(.b)){}',
  ]) {
    expect(() => assertControlStyles(scheme + bare)).toThrow(':has()');
  }
});

it('installs one React Aria, so focus and language state are shared', () => {
  // Able asks for a range and React Aria Components for an exact version. Move both together.
  const lockfile = readFileSync('../../pnpm-lock.yaml', 'utf8');
  const versions = new Set([...lockfile.matchAll(/^ {2}react-aria@(\d[^(:]*)/gm)].map(([, version]) => version));
  expect([...versions]).toHaveLength(1);
});
