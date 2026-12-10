// @ts-check
const { defineConfig, devices } = require('@playwright/test');
const port = process.env.PORT || 3000;
const baseURL = `http://localhost:${port}`;

module.exports = defineConfig({
  testDir: './tests/e2e',
  timeout: 30000,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'Mobile Chrome (375px)',
      use: {
        ...devices['Pixel 5'],
        viewport: { width: 375, height: 667 },
      },
    },
    {
      name: 'Desktop Chrome (1280px)',
      use: {
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
  webServer: {
    command: 'node tests/e2e/start-server.cjs',
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 15000,
  },
});
