// Story (#30): a student on spotty UCSD WiFi can still load the app and see the events
// they already viewed, instead of a spinner; writing (posting, subscribing) waits for
// a connection, and says so.
import { test, expect } from "@playwright/test";
import {
  EVENT_COLLECTION,
  backToList,
  card,
  commit,
  detailPane,
  eventRecord,
  inHours,
  openFeed,
} from "./helpers.js";

test.use({ serviceWorkers: "allow" });

/** A seeded event that is on now (backend/seed.py), so it tops the first page. */
const SEEDED_EVENT_NAME = "Late Night Study Jam";

/** The offline banner's text (OFFLINE_BANNER_MESSAGE in src/views/offlineBanner.js). */
const OFFLINE_BANNER_TEXT = "You're offline — showing saved events.";

/** The toast for Create event offline (src/connectionGuard.js). */
const POSTING_NEEDS_CONNECTION_TEXT = "Posting an event needs a connection.";

/** The toast for Subscribe offline (src/connectionGuard.js). */
const SUBSCRIBING_NEEDS_CONNECTION_TEXT =
  "Subscribing and unsubscribing need a connection.";

/** The account the "fresh data" event is committed under. */
const FRESH_EVENT_HOST_DID = "did:plc:offline-e2e";

/** The map tile server of frontend/.env.example. */
const TILE_SERVER_URL_PATTERN = "https://tile.openstreetmap.org/**";

/** A plain tile, so the stories never depend on the real tile server. */
const PLAIN_TILE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#dfebea"/></svg>';

/** How long to wait for the map (Leaflet loads from a CDN the first time). */
const MAP_TIMEOUT_MS = 20_000;

/**
 * The offline banner at the top of the page.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {import('@playwright/test').Locator} - the banner
 */
const offlineBanner = (page) => page.locator("#offline-banner");

/**
 * The note the offline notice adds when only part of the saved list is available
 * (SAVED_LIST_INCOMPLETE_NOTE in frontend/src/views/list/listView.js).
 */
const SAVED_LIST_INCOMPLETE_NOTE_TEXT =
  "More events may appear once you're back online.";

/**
 * Load the feed with the service worker in control, so it has cached the page and the
 * unfiltered event list.
 * @param {import('@playwright/test').Page} page - the page to prepare
 * @returns {Promise<void>} - resolves once the cached feed shows its cards
 */
async function openFeedUnderServiceWorker(page) {
  await openFeed(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // let the service worker control the page and cache /api responses
  await page.locator("article.card").first().waitFor();
}

test("feed still loads from cache when the network drops", async ({
  page,
  context,
}) => {
  await openFeedUnderServiceWorker(page);

  await context.setOffline(true);
  await page.reload();
  await expect(
    page.locator("article.card", { hasText: "Late Night Study Jam" }),
  ).toBeVisible();
  await expect(page.locator(".notice--stale")).toBeVisible();
});

// The date filter asks the server for a time range (before/after), a URL never cached:
// offline, the app filters the cached list without the date range by the chosen days.
// The list is narrowed to #food first, so the cached list fits on one page (stories
// before this one add events to the shared backend) and is complete: with an uncached
// next page the app would list only the saved pages and add a back-online note.
test("the date filter still works offline, from the cached list", async ({
  page,
  context,
}) => {
  await openFeedUnderServiceWorker(page);
  await page
    .locator('[aria-label="Filter by tag"] button[data-tag="food"]')
    .click();
  // Four days ahead (backend/seed.py): listed now, never on today's list.
  const foodTruckNight = page.locator("article.card", {
    hasText: "Warren Mall Food Truck Night",
  });
  await expect(foodTruckNight).toBeVisible();

  await context.setOffline(true);
  await page.getByRole("button", { name: "Choose event dates" }).click();
  await page.locator('.date-picker__day[aria-current="date"]').click();
  await page.getByRole("button", { name: "Apply" }).click();

  await expect(
    page.getByRole("button", { name: /^Filter event dates:/ }),
  ).toBeVisible();
  await expect(
    page.locator("article.card", { hasText: "Late Night Study Jam" }),
  ).toBeVisible();
  await expect(foodTruckNight).toHaveCount(0);
  await expect(page.locator(".notice--stale")).toBeVisible();
  // The whole cached list was saved, so no "more events may appear" note.
  await expect(page.locator(".notice--stale")).not.toContainText(
    SAVED_LIST_INCOMPLETE_NOTE_TEXT,
  );
  await expect(page.locator(".notice--error")).toHaveCount(0);
});

test("the app shell, the feed and an event viewed earlier still show offline, with the banner", async ({
  page,
  context,
}) => {
  await openFeedUnderServiceWorker(page);
  await card(page, SEEDED_EVENT_NAME)
    .getByRole("button", { name: SEEDED_EVENT_NAME })
    .click();
  await expect(
    detailPane(page).getByRole("heading", { name: SEEDED_EVENT_NAME }),
  ).toBeVisible();
  await expect(offlineBanner(page)).toBeHidden();

  await context.setOffline(true);
  await page.reload(); // still on the event's address

  await expect(
    page.getByRole("heading", { name: "Triton Event Feed", level: 1 }),
  ).toBeVisible();
  await expect(offlineBanner(page)).toBeVisible();
  await expect(offlineBanner(page)).toContainText(OFFLINE_BANNER_TEXT);
  await expect(
    detailPane(page).getByRole("heading", { name: SEEDED_EVENT_NAME }),
  ).toBeVisible();
  await backToList(page);
  await expect(card(page, SEEDED_EVENT_NAME)).toBeVisible();
});

test("offline, Create event and Subscribe explain that they need a connection", async ({
  page,
  context,
}) => {
  await openFeedUnderServiceWorker(page);
  await context.setOffline(true);
  await page.reload();
  await expect(offlineBanner(page)).toBeVisible();

  await page.getByRole("button", { name: "Create event" }).click();
  await expect(page.locator("#toasts")).toContainText(
    POSTING_NEEDS_CONNECTION_TEXT,
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await card(page, SEEDED_EVENT_NAME)
    .getByRole("button", { name: "Subscribe" })
    .click();
  await expect(page.locator("#toasts")).toContainText(
    SUBSCRIBING_NEEDS_CONNECTION_TEXT,
  );
});

test("back online, the banner goes and fresh events load", async ({
  page,
  context,
  request,
}) => {
  await openFeedUnderServiceWorker(page);
  await context.setOffline(true);
  await page.reload();
  await expect(offlineBanner(page)).toBeVisible();
  await expect(page.locator(".notice--stale")).toBeVisible();

  // Posted elsewhere while this browser was offline. Already on, so it lists near the
  // top of the first page, next to the seeded event that is on now.
  const freshEventName = `Back Online Social ${Date.now()}`;
  await commit(
    request,
    FRESH_EVENT_HOST_DID,
    EVENT_COLLECTION,
    "create",
    `online${Date.now()}`,
    { ...eventRecord(freshEventName), startsAt: inHours(-0.5) },
  );
  await expect(card(page, freshEventName)).toHaveCount(0);

  await context.setOffline(false);
  await expect(offlineBanner(page)).toBeHidden();
  await expect(card(page, freshEventName)).toBeVisible();
  await expect(page.locator(".notice--stale")).toHaveCount(0);
});

test("map tiles viewed earlier still draw offline", async ({
  page,
  context,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "the map is on screen from the start only in the wide layout",
  );
  await context.route(TILE_SERVER_URL_PATTERN, (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: PLAIN_TILE,
    }),
  );
  await openFeedUnderServiceWorker(page);
  const loadedTile = page.locator("#map img.leaflet-tile-loaded").first();
  await expect(loadedTile).toBeVisible({ timeout: MAP_TIMEOUT_MS });

  // From now on the tile server cannot answer: only the worker's copies can.
  await context.unroute(TILE_SERVER_URL_PATTERN);
  await context.route(TILE_SERVER_URL_PATTERN, (route) => route.abort());
  await context.setOffline(true);
  await page.reload();
  await expect(offlineBanner(page)).toBeVisible();
  await expect(page.locator("#map .leaflet-container")).toBeVisible({
    timeout: MAP_TIMEOUT_MS,
  });
  await expect(loadedTile).toBeVisible({ timeout: MAP_TIMEOUT_MS });
});

test("the app can be installed (web app manifest and service worker)", async ({
  page,
}) => {
  await openFeedUnderServiceWorker(page);
  const devtools = await page.context().newCDPSession(page);
  const { installabilityErrors } = await devtools.send(
    "Page.getInstallabilityErrors",
  );
  expect(installabilityErrors).toEqual([]);
});
