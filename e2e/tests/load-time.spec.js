// Measurement (#30, PRD 3.1.2: "average load time of our site on stable internet, weak
// internet, and a slow congested cellular network"): how long until the feed is usable
// (the first event card is on screen), on three network profiles:
//   - stable: no throttling, first visit (nothing cached);
//   - slow 3G: Chrome DevTools' Slow 3G numbers (e2e/tests/network.js), first visit;
//   - offline: a repeat visit with no network at all, answered by the service worker.
// It is a measurement, not a pass/fail check, so it only runs when asked:
//   cd e2e && npm run measure:load-time
// and prints a table (also attached to the HTML report as load-times.json) to copy into
// CONTRIBUTING.md ("Offline support and performance").
import { test, expect } from "@playwright/test";
import { APP_ORIGIN } from "../appOrigin.js";
import { throttle } from "./network.js";

/** Set to "1" (by `npm run measure:load-time`) to take the measurements. */
const MEASUREMENT_REQUESTED = process.env.MEASURE_LOAD_TIME === "1";

/** Visits measured per profile; the table reports their median, fastest and slowest. */
const RUNS_PER_PROFILE = 5;

/** The whole measurement's time limit: slow 3G visits take tens of seconds each. */
const MEASUREMENT_TIMEOUT_MS = 10 * 60_000;

/** The longest one visit may take before the measurement gives up on it. */
const VISIT_TIMEOUT_MS = 90_000;

/** What "the feed is usable" means: an event card is on screen. */
const FEED_READY_SELECTOR = "article.card";

/**
 * Wait until the feed is usable, and read when that happened.
 * @param {import('@playwright/test').Page} page - a page that started loading the app
 * @returns {Promise<{feedReadyMs: number, domContentLoadedMs: number}>} - milliseconds
 *   from the start of the page load to the first card, and to DOMContentLoaded
 */
async function readFeedReadyTimes(page) {
  const feedReadyHandle = await page.waitForFunction(
    (selector) => document.querySelector(selector) && performance.now(),
    FEED_READY_SELECTOR,
    { timeout: VISIT_TIMEOUT_MS, polling: "raf" },
  );
  const feedReadyMs = await feedReadyHandle.jsonValue();
  const domContentLoadedMs = await page.evaluate(
    () =>
      performance.getEntriesByType("navigation")[0]?.domContentLoadedEventEnd ??
      0,
  );
  return { feedReadyMs, domContentLoadedMs };
}

/**
 * A first visit, optionally throttled to slow 3G, in a fresh browser context.
 * @param {import('@playwright/test').Browser} browser - the browser
 * @param {{slow3g: boolean}} options - whether to throttle the network
 * @returns {Promise<{feedReadyMs: number, domContentLoadedMs: number}>} - the times
 */
async function measureFirstVisit(browser, { slow3g }) {
  const context = await browser.newContext({
    baseURL: APP_ORIGIN,
    serviceWorkers: "block",
  });
  try {
    const page = await context.newPage();
    if (slow3g) await throttle(page);
    await page.goto("/", { timeout: VISIT_TIMEOUT_MS });
    return await readFeedReadyTimes(page);
  } finally {
    await context.close();
  }
}

/**
 * A repeat visit with no network: the first visits let the service worker save the app
 * and the feed, then the browser goes offline and the page is loaded again.
 * @param {import('@playwright/test').Browser} browser - the browser
 * @returns {Promise<{feedReadyMs: number, domContentLoadedMs: number}>} - the times
 */
async function measureOfflineVisit(browser) {
  const context = await browser.newContext({
    baseURL: APP_ORIGIN,
    serviceWorkers: "allow",
  });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // now controlled by the worker, which saves the feed
    await page.locator(FEED_READY_SELECTOR).first().waitFor();
    await context.setOffline(true);
    await page.reload({ timeout: VISIT_TIMEOUT_MS });
    return await readFeedReadyTimes(page);
  } finally {
    await context.close();
  }
}

/**
 * The median, fastest and slowest of some numbers, rounded to whole milliseconds.
 * @param {number[]} values - the measured milliseconds (at least one)
 * @returns {{medianMs: number, fastestMs: number, slowestMs: number}} - the summary
 */
function summarize(values) {
  const sorted = [...values].sort((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2;
  return {
    medianMs: Math.round(median),
    fastestMs: Math.round(sorted[0]),
    slowestMs: Math.round(sorted.at(-1)),
  };
}

/**
 * Measure one profile RUNS_PER_PROFILE times.
 * @param {() => Promise<{feedReadyMs: number, domContentLoadedMs: number}>} visit -
 *   one measured visit
 * @returns {Promise<{feedReady: object, domContentLoaded: object}>} - the summaries
 */
async function measureProfile(visit) {
  const runs = [];
  for (let runNumber = 0; runNumber < RUNS_PER_PROFILE; runNumber += 1)
    runs.push(await visit()); // one at a time, so visits never compete
  return {
    feedReady: summarize(runs.map((run) => run.feedReadyMs)),
    domContentLoaded: summarize(runs.map((run) => run.domContentLoadedMs)),
  };
}

/**
 * The results as a Markdown table, ready for CONTRIBUTING.md.
 * @param {Record<string, {feedReady: object, domContentLoaded: object}>} resultsByProfile -
 *   the summaries, by profile name
 * @returns {string} - the table
 */
const markdownTable = (resultsByProfile) =>
  [
    "| Profile | Feed usable (median) | Fastest – slowest | DOMContentLoaded (median) |",
    "|---|---|---|---|",
    ...Object.entries(resultsByProfile).map(
      ([profileName, { feedReady, domContentLoaded }]) =>
        `| ${profileName} | ${feedReady.medianMs} ms | ${feedReady.fastestMs} – ${feedReady.slowestMs} ms | ${domContentLoaded.medianMs} ms |`,
    ),
  ].join("\n");

test("load time on stable, slow 3G and offline profiles", async ({
  browser,
}, testInfo) => {
  test.skip(
    !MEASUREMENT_REQUESTED,
    "a measurement: run it with `npm run measure:load-time`",
  );
  test.setTimeout(MEASUREMENT_TIMEOUT_MS);
  const resultsByProfile = {
    Stable: await measureProfile(() =>
      measureFirstVisit(browser, { slow3g: false }),
    ),
    "Slow 3G": await measureProfile(() =>
      measureFirstVisit(browser, { slow3g: true }),
    ),
    "Offline (repeat visit)": await measureProfile(() =>
      measureOfflineVisit(browser),
    ),
  };
  await testInfo.attach("load-times.json", {
    body: JSON.stringify(resultsByProfile, null, 2),
    contentType: "application/json",
  });
  console.log(`\n${markdownTable(resultsByProfile)}\n`);
  for (const { feedReady } of Object.values(resultsByProfile))
    expect(feedReady.medianMs).toBeGreaterThan(0);
});
