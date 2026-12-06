import { defineConfig, devices } from "@playwright/test";
import { APP_ORIGIN, E2E_PORT } from "./appOrigin.js";

/*
 * APP_ORIGIN is 127.0.0.1, not localhost: Bluesky login (OAuth) only redirects a local
 * site back to the IP address, so on "localhost" the login code moves the page to
 * 127.0.0.1 once it loads (frontend/src/login/oauthClientAdapter.js). The page shows
 * events before that code loads, so on localhost a story could catch the page mid-move.
 *
 * With E2E_PORT set (parallel runs in separate worktrees), a server already listening on
 * that port is never reused: it could be another run's server, serving other code.
 */
const REUSE_RUNNING_SERVER = !process.env.CI && !process.env.E2E_PORT;

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false, // stories share one seeded backend
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  // The HTML report is written on every run, so `npm run report` works locally too.
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: APP_ORIGIN,
    serviceWorkers: "block", // the offline story opts back in
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    {
      name: "mobile",
      use: { ...devices["Pixel 7"] },
      testMatch: /smoke|create-event|discover|map-experience|mobile/,
    },
  ],
  webServer: {
    command: "./serve.sh",
    url: `${APP_ORIGIN}/api/health`,
    reuseExistingServer: REUSE_RUNNING_SERVER,
    env: { PORT: String(E2E_PORT) },
  },
});
