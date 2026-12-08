import {mergeConfig} from 'vitest/config';
import config from './vite.config.js';

// Cross-package persistence conformance is test-only. Keep the production
// Vite configuration and exported viewer dependency graph unchanged.
export default mergeConfig(config, {
  test: {alias: {'@openbook/revision-test': new URL('../server/src/testUtils/revisionBoundary.ts', import.meta.url).pathname}},
});
