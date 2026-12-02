import { defineConfig, devices } from '@playwright/test';

const PORT = 8100;
// Note: update in vite_launch too
export const FRONTEND_PORT = 8200;

/**
 * The app is opened at 127.0.0.1, not localhost: Bluesky login (OAuth) only redirects a
 * local site back to the IP address, so on "localhost" the login code moves the page to
 * 127.0.0.1 once it loads (frontend/auth/auth.js). The page shows events before that
 * code loads, so on localhost a story could catch the page mid-move.
 */
const APP_ORIGIN = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false, // stories share one seeded backend
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: APP_ORIGIN,
    serviceWorkers: 'block', // the offline story opts back in
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /create-event|discover|mobile/ },
  ],
   webServer: [
    {
      command: `vite_launch.sh`,
      url: `http://127.0.0.1:${FRONTEND_PORT}`,
      name: 'Frontend',
      reuseExistingServer: !process.env.CI,
      timeout: 120 * 1000,
    },
    {
      command: './serve.sh',
      url: `${APP_ORIGIN}/api/health`,
      name: 'Backend',
      reuseExistingServer: !process.env.CI,
      env: { PORT: String(PORT) },
    }
  ],
});
