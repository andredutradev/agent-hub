import { defineConfig } from '@playwright/test';

// Uses the installed Google Chrome (no browser download). The test starts its own server on a fake home.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  workers: 1,
  reporter: 'list',
  use: { channel: 'chrome', headless: true },
});
