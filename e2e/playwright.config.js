import { defineConfig, devices } from "@playwright/test";
import { APP_ORIGIN, E2E_PORT } from "./appOrigin.js";
import {
  LOCAL_PDS_ENABLED,
  LOCAL_SEED_URL,
} from "./localPds/localPdsConfig.js";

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

/** The seeded backend that serves the app (serve.sh). */
const BACKEND_SERVER = {
  command: "./serve.sh",
  url: `${APP_ORIGIN}/api/health`,
  reuseExistingServer: REUSE_RUNNING_SERVER,
  env: { PORT: String(E2E_PORT) },
};

/**
 * The local AT Protocol network (#1): a real PLC directory and PDS with seeded test
 * accounts and events (localPds/network.js). Its seed URL answers once seeding is
 * done. It does not run on Windows (see localPds/localPdsConfig.js).
 */
const LOCAL_PDS_SERVER = {
  command: "node localPds/network.js",
  url: LOCAL_SEED_URL,
  reuseExistingServer: !process.env.CI,
  timeout: 120_000,
};

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false, // stories share one seeded backend
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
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
      testMatch: /smoke|create-event|discover|mobile/,
    },
  ],
  webServer: LOCAL_PDS_ENABLED
    ? [BACKEND_SERVER, LOCAL_PDS_SERVER]
    : [BACKEND_SERVER],
  // Hands the local PDS's seeded events to the backend, as Jetstream would.
  globalSetup: "./localPds/deliverSeed.js",
});
