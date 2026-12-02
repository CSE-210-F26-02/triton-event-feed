// Story: a student on bad campus WiFi can still see events they loaded earlier.
import { test, expect } from "@playwright/test";
import { openFeed } from "./helpers.js";

test.use({ serviceWorkers: "allow" });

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
// The list is narrowed to #food first: the cached list must fit on one page (stories
// before this one add events to the shared backend), as an uncached next page is not
// available offline either.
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
  await expect(page.locator(".notice--error")).toHaveCount(0);
});
