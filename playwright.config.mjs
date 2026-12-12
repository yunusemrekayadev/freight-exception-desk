import { defineConfig } from '@playwright/test';

try { process.loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }

export default defineConfig({
  testDir: 'tests/browser',
  outputDir: 'test-results/browser',
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: process.env.FREIGHT_TEST_URL ?? 'http://127.0.0.1:4205',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
