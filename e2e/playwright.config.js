import { defineConfig, devices } from '@playwright/test';

const PORT = 8100;
const externalBaseURL = process.env.PLAYWRIGHT_BASE_URL;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false, // stories share one seeded backend
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: externalBaseURL || `http://localhost:${PORT}`,
    serviceWorkers: 'block', // the offline story opts back in
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'] },
      testMatch: /create-event|discover|mobile|map-experience/,
    },
  ],
  webServer: externalBaseURL
    ? undefined
    : {
        command: './serve.sh',
        url: `http://localhost:${PORT}/api/health`,
        reuseExistingServer: !process.env.CI,
        env: { PORT: String(PORT) },
      },
});
