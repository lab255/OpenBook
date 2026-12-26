import {realpathSync} from 'node:fs';
import {expect, it} from 'vitest';
import {licencesFor} from './bundledLicences.mjs';

it('ships the licence of each package the build copies, once', () => {
  const able = realpathSync('node_modules/@able.online/design');
  const aria = realpathSync('node_modules/react-aria-components');
  const text = licencesFor([`${able}/dist/react.js`, `${able}/dist/index.js`, `${aria}/dist/exports/index.js`, '/repo/src/own.ts', '\0virtual']);
  expect(text.match(/^@able\.online\/design [\d.]+ \(MIT\)$/gm)).toHaveLength(1);
  expect(text).toMatch(/^react-aria-components [\d.]+ \(Apache-2\.0\)$/m);
  expect(text).toContain('Permission is hereby granted, free of charge');
  expect(text).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
});
