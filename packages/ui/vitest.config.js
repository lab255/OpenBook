import {revisionMainClient} from './scripts/revisionMainClient.mjs';
import {revisionCostPlugin} from '../server/scripts/revisionCostPlugin.mjs';
import {defineConfig, mergeConfig} from 'vitest/config';
import viteConfig from './vite.config.js';
import {c1CloneTrace} from './scripts/c1CloneTrace.mjs';
import {viewerModelDifferential} from './scripts/viewerModelDifferential.mjs';

// Instrumentation is available only to tests, never app or viewer builds.
export default mergeConfig(viteConfig, defineConfig({
  test: {alias: {'@openbook/revision-test': new URL('../server/src/testUtils/revisionBoundary.ts', import.meta.url).pathname}},
  plugins: [c1CloneTrace(), viewerModelDifferential(), revisionMainClient(), revisionCostPlugin()],
}));
