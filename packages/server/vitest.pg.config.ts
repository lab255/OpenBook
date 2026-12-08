import {revisionCostPlugin} from './scripts/revisionCostPlugin.mjs';
import {defineConfig} from 'vitest/config';

/** Dedicated real-Postgres suite; never included by the default PGlite runner. */
export default defineConfig({
  plugins: [revisionCostPlugin()],
  define: {__OB_SAFE_EXPORT_VIEWER__: 'false'},
  resolve: {
    alias: {'@book.dev/plugin-sdk': '@book.dev/sdk', '@': new URL('../ui/src', import.meta.url).pathname},
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.pg.ts'],
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
});
