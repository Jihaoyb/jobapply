import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/browser',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    headless: true,
    viewport: { width: 1440, height: 1000 },
    baseURL: 'http://localhost:3048',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node --import tsx scripts/preview-fixtures.ts',
    url: 'http://localhost:3048/healthz',
    reuseExistingServer: false,
    timeout: 30000,
  },
});
