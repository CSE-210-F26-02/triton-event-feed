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

/** Throttle every request the page makes until the page closes. */
export async function throttle(page, profile = SLOW_3G) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', profile);
  return cdp;
}
