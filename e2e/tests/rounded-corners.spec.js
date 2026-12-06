// Story: wherever a rounded control sits in the corner of a rounded card, panel,
// dialog or menu, the two corners are concentric. The band between the curves is
// as wide as the straight padding beside it (outer radius - inner radius = padding +
// border), on a laptop and on a phone, in every screen a visitor opens. The check
// itself is proven by bending one corner on purpose.
//
// Uses the ?mock preview (fake API + fake account server), like mobile-layout.spec.js.
import { test, expect } from "@playwright/test";
import {
  cornerProblem,
  unevenCorners,
  unevenCornersOn,
} from "./cornerGeometry.js";
import { card, detailPane } from "./helpers.js";

/** A laptop and a common phone. */
const SCREEN_SIZES = [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
];

/**
 * The mock event the demo account hosts (frontend/src/stubs/mockEventDefinitions.js
 * TACO_TUESDAY): it has coordinates (so "Get directions" and a map) and, being the
 * demo account's own, a Delete button. Opened by name because the feed's order
 * changes with the time of day.
 */
const DEMO_HOSTED_EVENT = "Taco Tuesday at Price Center";

/** A radius no frontend/styles.css container uses, to bend the filter card's corners. */
const BENT_RADIUS = "3px";

/** Layout rounds to fractions of a pixel; edges this close (px) count as flush. */
const FLUSH_TOLERANCE_PX = 1;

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
 * Open the demo account's event's detail pane, then its "Get directions" menu and its
 * delete confirmation, measuring each.
 * @param {import('@playwright/test').Page} page - the app page
 * @param {(screen: string) => Promise<void>} check - measures the page as it is now
 * @returns {Promise<void>} - resolves once every detail screen is measured
 */
async function checkDetailScreens(page, check) {
  await card(page, DEMO_HOSTED_EVENT).getByRole("button").first().click();
  const detail = detailPane(page);
  await detail.getByRole("heading").first().waitFor();
  await check("event detail pane");
  await detail.getByRole("button", { name: "Get directions" }).click();
  await check("directions menu");
  await page.keyboard.press("Escape");
  await detail.getByRole("button", { name: "Delete" }).click();
  await check("delete confirmation");
}

for (const viewport of SCREEN_SIZES) {
  test.describe(`${viewport.width}px wide`, () => {
    test.use({ viewport });

    test("nested rounded corners are concentric on every screen", async ({
      page,
    }) => {
      const problemsByScreen = {};
      const check = async (screen) => {
        problemsByScreen[screen] = await unevenCornersOn(page);
      };

      await openMockFeed(page);
      await check("feed");
      await page.locator("#event-date-filter button").first().click();
      await check("date picker");
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "Log in" }).click();
      await page.getByRole("dialog").waitFor();
      await check("login dialog");
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "Create event" }).click();
      await page.getByRole("dialog", { name: "Create event" }).waitFor();
      await check("compose dialog");
      await page.keyboard.press("Escape");

      await checkDetailScreens(page, check);
      expect(problemsByScreen).toEqual(
        Object.fromEntries(
          Object.keys(problemsByScreen).map((screen) => [screen, []]),
        ),
      );
    });

    // Whether a nearly full row leaves its last button a few pixels short of the
    // corner depends on the machine's fonts (it did on CI's Linux, not on macOS), so
    // the login dialog's buttons must fill their row on every machine.
    test("the login dialog's last button ends flush in its corner", async ({
      page,
    }) => {
      await openMockFeed(page);
      await page.getByRole("button", { name: "Log in" }).click();
      const visibleActionRow = page
        .getByRole("dialog")
        .locator(".card__actions:visible");
      const rowBox = await visibleActionRow.boundingBox();
      const lastButtonBox = await visibleActionRow
        .getByRole("button")
        .last()
        .boundingBox();
      expect(
        Math.abs(
          rowBox.x + rowBox.width - (lastButtonBox.x + lastButtonBox.width),
        ),
      ).toBeLessThanOrEqual(FLUSH_TOLERANCE_PX);
    });
  });
}

test("the check reports a container whose corner is not concentric", async ({
  page,
}) => {
  await openMockFeed(page);
  // Setting a style through the DOM is allowed by the page's Content-Security-Policy.
  await page.locator("#filters").evaluate((filters, radius) => {
    filters.style.borderRadius = radius;
  }, BENT_RADIUS);
  const problems = await unevenCornersOn(page);
  expect(
    problems.some((problem) => problem.startsWith("section#filters")),
  ).toBe(true);
});

test.describe("corner arithmetic", () => {
  const outer = { left: 0, top: 0, right: 100, bottom: 100 };
  const inner = { left: 5, top: 5, right: 50, bottom: 30 };
  const pairWith = (outerRadius, innerRadius) => ({
    outerName: "outer",
    innerName: "inner",
    outer,
    inner,
    outerRadii: Object.fromEntries(
      ["TopLeft", "TopRight", "BottomLeft", "BottomRight"].map((corner) => [
        corner,
        [outerRadius],
      ]),
    ),
    innerRadii: Object.fromEntries(
      ["TopLeft", "TopRight", "BottomLeft", "BottomRight"].map((corner) => [
        corner,
        [innerRadius],
      ]),
    ),
  });
  const topLeft = { name: "TopLeft", horizontal: "left", vertical: "top" };

  test("accepts an outer radius equal to the inner radius plus the gap", () => {
    expect(cornerProblem(pairWith(15, 10), topLeft)).toBeNull();
  });

  test("reports an outer radius that is too small or too large", () => {
    expect(cornerProblem(pairWith(12, 10), topLeft)).toContain(
      "should be 15.0×15.0px",
    );
    expect(cornerProblem(pairWith(20, 10), topLeft)).toContain(
      "should be 15.0×15.0px",
    );
  });

  test("ignores corners the inner box is not in, square corners and pills", () => {
    // The inner box's bottom-right corner is 50 and 70px from the container's.
    expect(unevenCorners([pairWith(15, 10)])).toEqual([]);
    expect(cornerProblem(pairWith(3, 0), topLeft)).toBeNull();
    // 999px on a 25px-tall box is a pill.
    expect(cornerProblem(pairWith(3, 999), topLeft)).toBeNull();
  });
});
