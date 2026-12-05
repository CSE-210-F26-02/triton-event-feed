/**
 * Network throttling for poor-WiFi stories (PRD 4.4 Performance).
 * Chromium only: it uses the DevTools protocol. Both Playwright projects
 * (Desktop Chrome, Pixel 7) run Chromium, so this works in each.
 */

/** Same numbers as Chrome DevTools' "Slow 3G" preset. */
export const SLOW_3G = {
  offline: false,
  latency: 2000, // ms round trip
  downloadThroughput: 50_000, // bytes/s (400 kbit/s)
  uploadThroughput: 50_000,
};

/**
 * Throttles every request the page makes until the page closes.
 * @param {import("@playwright/test").Page} page The page to slow down.
 * @param {typeof SLOW_3G} profile Latency and throughput to emulate.
 * @returns {Promise<import("@playwright/test").CDPSession>} The DevTools session
 *   that applies the throttle, so a story can change or lift it.
 */
export async function throttle(page, profile = SLOW_3G) {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Network.enable");
  await devtools.send("Network.emulateNetworkConditions", profile);
  return devtools;
}
