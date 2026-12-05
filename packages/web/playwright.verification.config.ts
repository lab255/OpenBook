import {defineConfig} from '@playwright/test';
export default defineConfig({testDir: './verification', workers: 1, use: {browserName: 'chromium', headless: true}, reporter: 'list'});
