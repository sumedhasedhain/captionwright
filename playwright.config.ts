import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  timeout: process.env.CI ? 90_000 : 30_000,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4202',
    channel: process.env.CI ? undefined : 'chrome',
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  },
  webServer: {
    // The production build, because the content security policy is only added there.
    command: 'npx vite build && npx vite preview --port 4202 --strictPort',
    url: 'http://localhost:4202',
    reuseExistingServer: false,
  },
});
