import {realpathSync} from 'node:fs';
import {expect, it} from 'vitest';
import {licencesFor} from './bundledLicences.mjs';

it('ships the licence of each package the build copies, once', () => {
  const able = realpathSync('node_modules/@able.online/design');
  const aria = realpathSync('node_modules/react-aria-components');
  const ids = [`${able}/dist/react.js`, `${able}/dist/index.js`, `${aria}/dist/exports/index.js`, '/repo/src/own.ts', '\0virtual'];
  const text = licencesFor(ids, ['react-aria-components', '@able.online/design']);
  expect(text.match(/^@able\.online\/design [\d.]+ \(MIT\)$/gm)).toHaveLength(1);
  expect(text).toMatch(/^react-aria-components [\d.]+ \(Apache-2\.0\)$/m);
  expect(text).toContain('Permission is hereby granted, free of charge');
  expect(text).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
  // One more or one fewer than expected stops the build.
  expect(() => licencesFor(ids, ['@able.online/design'])).toThrow('bundles @able.online/design, react-aria-components, not');
  expect(() => licencesFor(ids.slice(0, 2), ['@able.online/design', 'react-aria-components'])).toThrow('bundles @able.online/design, not');
});
