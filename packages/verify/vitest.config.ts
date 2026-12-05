import {defineConfig} from 'vitest/config';

// Model checks and schedule explorations are pure Node: no DOM, no database.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
  },
});
