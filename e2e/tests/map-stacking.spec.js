// Story: a map never covers the page's own pop-ups. The "Get directions" menu opens
// onto the event's small map and every choice in it (Apple Maps included) can be seen
// and clicked; a toast (how announcements and other messages pop up) shows above the
// events map.
//
// The bug this guards: Leaflet gives its map layers z-index 200-1000, and the maps had
// no stacking context of their own, so those layers were painted over the menu
// (z-index 20) and the toasts (z-index 50). See the .leaflet-container rule in
// frontend/styles.css.
//
// Uses the ?mock preview (fake API + fake account server), like rounded-corners.spec.js.
import { test, expect } from "@playwright/test";
import { card, detailPane } from "./helpers.js";

/**
 * The mock event the demo account hosts (frontend/src/stubs/mockEventDefinitions.js
 * TACO_TUESDAY): it has coordinates (so "Get directions" and a map) and, being the
 * demo account's own, a Delete button. Opened by name because the feed's order
 * changes with the time of day.
 */
const DEMO_HOSTED_EVENT = "Taco Tuesday at Price Center";

/** A laptop and a common phone. */
const SCREEN_SIZES = [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
];

/** The laptop size, where the toast sits over the events map. */
const LAPTOP_SCREEN_SIZE = SCREEN_SIZES[0];

/**
 * How far in (px) from an element's edges its edge sample points are taken. The
 * points sit at the middle of each edge, away from the rounded corners, where a point
 * just inside the box can still be outside the curve.
 */
const SAMPLE_INSET_PX = 3;

/** Every choice the "Get directions" menu offers for an event with coordinates. */
const DIRECTIONS_CHOICES = [
  "Google Maps",
  "Apple Maps",
  "OpenStreetMap",
  "Copy coordinates",
];

/**
 * Open the feed in mock mode and wait for its first card.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {Promise<void>} - resolves once the feed is drawn
 */
async function openMockFeed(page) {
  await page.goto("/?mock");
  await page.locator("article.card").first().waitFor();
}

/**
 * Open the demo account's event's detail pane and wait for its small map.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {Promise<import('@playwright/test').Locator>} - the detail pane
 */
async function openEventWithMapDetail(page) {
  await card(page, DEMO_HOSTED_EVENT).getByRole("button").first().click();
  const detail = detailPane(page);
  await detail.locator(".detail__map .leaflet-container").waitFor();
  return detail;
}

/**
 * Let the browser's hit test see every map layer. Leaflet turns pointer events off on
 * its tiles, so without this a tile painted over an element would not be found at that
 * point and the check could not see the bug. Setting a style through the DOM is
 * allowed by the page's Content-Security-Policy.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {Promise<void>} - resolves once every map layer can be hit
 */
const makeMapLayersHitTestable = (page) =>
  page.evaluate(() => {
    for (const mapLayer of document.querySelectorAll(".leaflet-container *"))
      mapLayer.style.pointerEvents = "auto";
  });

/**
 * The points of an element that something else is painted over: its centre and a point
 * just inside the middle of each edge.
 * @param {import('@playwright/test').Locator} locator - the element to check
 * @param {number} sampleInset - how far in from the edges to sample (px)
 * @returns {Promise<string[]>} - "x,y covered by <element>" per covered point (empty
 *   when the element is on top everywhere)
 */
const coveredPoints = (locator, sampleInset) =>
  locator.evaluate((element, inset) => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    const middleX = (left + right) / 2;
    const middleY = (top + bottom) / 2;
    const samplePoints = [
      [middleX, middleY],
      [left + inset, middleY],
      [right - inset, middleY],
      [middleX, top + inset],
      [middleX, bottom - inset],
    ];
    return samplePoints.flatMap(([pointX, pointY]) => {
      const topmostElement = document.elementFromPoint(pointX, pointY);
      if (element.contains(topmostElement)) return [];
      const coveringName = topmostElement
        ? topmostElement.localName +
          [...topmostElement.classList].map((name) => `.${name}`).join("")
        : "nothing (off screen)";
      return [
        `${Math.round(pointX)},${Math.round(pointY)} covered by ${coveringName}`,
      ];
    });
  }, sampleInset);

/**
 * Whether two elements' boxes overlap on screen.
 * @param {import('@playwright/test').Locator} first - one element
 * @param {import('@playwright/test').Locator} second - another element
 * @returns {Promise<boolean>} - true when some part of both is at the same place
 */
async function boxesOverlap(first, second) {
  const firstBox = await first.boundingBox();
  const secondBox = await second.boundingBox();
  if (!firstBox || !secondBox) return false;
  return (
    firstBox.x < secondBox.x + secondBox.width &&
    secondBox.x < firstBox.x + firstBox.width &&
    firstBox.y < secondBox.y + secondBox.height &&
    secondBox.y < firstBox.y + firstBox.height
  );
}

for (const viewport of SCREEN_SIZES) {
  test.describe(`${viewport.width}px wide`, () => {
    test.use({ viewport });

    test("every Get directions choice shows above the event's map", async ({
      page,
    }) => {
      await openMockFeed(page);
      const detail = await openEventWithMapDetail(page);
      await detail.getByRole("button", { name: "Get directions" }).click();
      const menuPanel = page.locator("#detail-directions-menu");
      const smallMap = detail.locator(".detail__map");
      // The case the bug needs: the open menu lies over the map.
      expect(await boxesOverlap(menuPanel, smallMap)).toBe(true);
      await makeMapLayersHitTestable(page);

      const coveredByChoice = {};
      for (const choiceName of DIRECTIONS_CHOICES) {
        const choice = menuPanel.getByText(choiceName, { exact: true });
        await choice.scrollIntoViewIfNeeded();
        coveredByChoice[choiceName] = await coveredPoints(
          choice,
          SAMPLE_INSET_PX,
        );
      }
      expect(coveredByChoice).toEqual(
        Object.fromEntries(DIRECTIONS_CHOICES.map((name) => [name, []])),
      );
    });
  });
}

test.describe(`${LAPTOP_SCREEN_SIZE.width}px wide toast`, () => {
  test.use({ viewport: LAPTOP_SCREEN_SIZE });

  test("a toast shows above the events map", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openMockFeed(page);
    const detail = await openEventWithMapDetail(page);
    // "Copy link" pops up a toast; going back to the map leaves it on screen.
    await detail.getByRole("button", { name: "Copy link" }).click();
    await detail.getByRole("button", { name: "Back", exact: true }).click();
    const eventsMap = page.locator(".events-map .leaflet-container");
    await eventsMap.waitFor();
    const toast = page.locator(".toast").first();
    await toast.waitFor();
    // The case the bug needs: the toast lies over the map.
    expect(await boxesOverlap(toast, eventsMap)).toBe(true);
    await makeMapLayersHitTestable(page);

    expect(await coveredPoints(toast, SAMPLE_INSET_PX)).toEqual([]);
  });
});
