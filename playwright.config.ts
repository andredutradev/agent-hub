import { defineConfig } from '@playwright/test';

// Uses the installed Google Chrome (no browser download). Each worker starts its own server on its own fake home.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  fullyParallel: true,
  workers: 3,
  reporter: 'list',
  use: { channel: 'chrome', headless: true },
});
