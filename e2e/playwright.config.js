import { defineConfig, devices } from '@playwright/test';

const PORT = 8100;
// Note: update in vite_launch too
export const FRONTEND_PORT = 8200;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false, // stories share one seeded backend
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    serviceWorkers: 'block', // the offline story opts back in
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /discover|mobile/ },
  ],
   webServer: [
    {
      command: `vite_launch.sh`,
      url: `http://127.0.0.1:${FRONTEND_PORT}`,
      name: 'Frontend',
      reuseExistingServer: !process.env.CI,
      timeout: 120 * 1000,
    },
  /*  {
      command: 'serve.sh',
      url: `http://localhost:${PORT}/api/health`,
      name: 'Backend',
      reuseExistingServer: !process.env.CI,
      env: { PORT: String(PORT) },
    }*/
  ],
});
