import {expect, it} from 'vitest';
import {assertAbleBoundary} from './ableBoundary.mjs';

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
