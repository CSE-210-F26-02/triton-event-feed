// Story (#13, by Jessie Zhang in #45): the map and the event panel work as one. Light
// and dark themes (both pass axe's color contrast check), the panel left of the map
// with search above them, details opening in the panel while the map flies to the
// event's red pin, Back restoring the list and the map's overview, quick date filters
// and a calendar selection that survives a reload, and the phone layout.
// The events are served by page.route at a fixed clock (a Monday), so every day group
// and quick filter is predictable; map tiles are plain squares, so no tile server is
// needed.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const ONE_HOUR_MS = 3_600_000;
const EVENT_LENGTH_MS = 2 * ONE_HOUR_MS;

const NOW = new Date("2026-11-30T18:00:00Z"); // Monday 10 AM in Pacific time

/**
 * One event as /api/events lists it.
 * @param {string} name - the event's name (also its record key)
 * @param {string|Date} start - when it starts
 * @param {number} lat - latitude of its place
 * @param {number} lng - longitude of its place
 * @returns {object} - the EventView
 */
function makeEvent(name, start, lat, lng) {
  const startsAt = new Date(start);
  const recordKey = name.toLowerCase().replaceAll(" ", "-");
  return {
    uri: `at://did:plc:test/app.communitymap.event/${recordKey}`,
    cid: `bafy${recordKey}`,
    authorDid: "did:plc:test",
    authorHandle: "campus.test",
    source: "atproto",
    name,
    startsAt: startsAt.toISOString(),
    endsAt: new Date(+startsAt + EVENT_LENGTH_MS).toISOString(),
    description: `What to expect at ${name}.`,
    group: {
      uri: "at://did:plc:test/app.communitymap.group/campus-activities",
      cid: "bafycampusactivities",
    },
    location: { name: "UC San Diego", lat: String(lat), lng: String(lng) },
    tags: ["social"],
    status: "upcoming",
    indexedAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
}

const TODAY_EVENTS = Array.from({ length: 7 }, (_unused, index) =>
  makeEvent(
    `Workshop ${index + 1}`,
    new Date(+NOW + (index + 1) * ONE_HOUR_MS),
    32.8812,
    -117.2371 + index * 0.0003,
  ),
);
const TOMORROW_EVENTS = [
  makeEvent("Tuesday Book Club", "2026-12-01T20:00:00Z", 32.879, -117.234),
  makeEvent("Tuesday Film Night", "2026-12-02T02:00:00Z", 32.877, -117.232),
];
const FRIDAY_EVENT = makeEvent(
  "Friday Beach Cleanup",
  "2026-12-04T20:00:00Z",
  32.8704,
  -117.2501,
);
const UPCOMING_EVENTS = [...TODAY_EVENTS, ...TOMORROW_EVENTS, FRIDAY_EVENT];

const PLAIN_TILE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#dfebea"/></svg>';

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: NOW });
  // Tiles are anonymous CORS images (so the service worker can keep them offline,
  // #30), so a fake tile needs the CORS header the real tile server sends.
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: PLAIN_TILE,
    }),
  );
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/events") {
      const before = url.searchParams.get("before");
      const after = url.searchParams.get("after");
      const events = UPCOMING_EVENTS.filter(
        (event) =>
          (!before || Date.parse(event.startsAt) < Date.parse(before)) &&
          (!after || Date.parse(event.endsAt) >= Date.parse(after)),
      );
      return route.fulfill({ json: { events, cursor: null } });
    }
    if (url.pathname === "/api/event") {
      const event = UPCOMING_EVENTS.find(
        ({ uri }) => uri === url.searchParams.get("uri"),
      );
      return event
        ? route.fulfill({ json: event })
        : route.fulfill({ status: 404, json: { detail: "event not found" } });
    }
    if (url.pathname === "/api/health")
      return route.fulfill({ json: { ok: true } });
    return route.fulfill({ json: [] });
  });
  await page.goto("/");
  // The map loads once it is on screen (on phones it is below the list).
  await page.locator("#map").scrollIntoViewIfNeeded();
  await expect(page.locator("#map .event-map-pin").first()).toBeVisible();
});

const panel = (page) => page.locator("#panel-list");
const map = (page) =>
  page.getByRole("region", { name: "Event map", exact: true });
const list = (page) => page.locator("#list");
const search = (page) =>
  page.getByPlaceholder("Search events, clubs, or places", { exact: true });
const pin = (page, event) => map(page).getByTitle(event.name, { exact: true });
const details = (page) =>
  page.getByRole("region", { name: "Event details", exact: true });

const right = (box) => box.x + box.width;
const bottom = (box) => box.y + box.height;

/**
 * How bright the page's background is (0 black to 255 white).
 * @param {import('@playwright/test').Page} page - the page
 * @returns {Promise<number>} - the mean of the red, green and blue channels
 */
async function surfaceBrightness(page) {
  return page.locator("body").evaluate((body) => {
    const [red, green, blue] = getComputedStyle(body)
      .backgroundColor.match(/\d+/g)
      .map(Number);
    return (red + green + blue) / 3;
  });
}

/**
 * The events on the map: the names of the pins it shows, and how many events its
 * cluster pins hold (nearby events share one numbered pin until the map zooms in).
 * @param {import('@playwright/test').Page} page - the page
 * @returns {Promise<{names: string[], clustered: number}>} - what the map shows
 */
const mapContents = (page) =>
  map(page)
    .locator(".event-map-pin, .marker-cluster")
    .evaluateAll((markers) => ({
      names: markers
        .filter((marker) => marker.classList.contains("event-map-pin"))
        .map((marker) => marker.title)
        .sort(),
      clustered: markers
        .filter((marker) => marker.classList.contains("marker-cluster"))
        .reduce(
          (total, cluster) =>
            total +
            Number(cluster.querySelector('[aria-hidden="true"]').textContent),
          0,
        ),
    }));

/**
 * Wait until the list and the map both show exactly these events.
 * @param {import('@playwright/test').Page} page - the page
 * @param {object[]} events - the events that should be shown
 * @returns {Promise<void>} - resolves once both show them
 */
async function expectVisibleEvents(page, events) {
  const names = events.map(({ name }) => name).sort();
  await expect
    .poll(async () =>
      (await list(page).locator(".card__title").allTextContents())
        .map((text) => text.trim())
        .sort(),
    )
    .toEqual(names);
  await expect
    .poll(async () => {
      const { names: pinNames, clustered } = await mapContents(page);
      const allListed = pinNames.every((name) => names.includes(name));
      return allListed ? pinNames.length + clustered : -1;
    })
    .toBe(names.length);
}

test.describe("Desktop map experience", () => {
  test.skip(({ isMobile }) => isMobile, "Uses the desktop layout");
  test.use({ colorScheme: "light" });

  test("loads light mode with the event panel left of the map and search above them", async ({
    page,
  }) => {
    await expect.poll(() => surfaceBrightness(page)).toBeGreaterThan(127);
    await expect(
      page.getByRole("button", { name: "Dark theme", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    const canvas = await map(page).boundingBox();
    const sidebar = await panel(page).boundingBox();
    const field = await search(page).boundingBox();
    const group = await page
      .getByRole("combobox", { name: "Group" })
      .boundingBox();
    const nearMe = await page
      .getByRole("button", { name: "Near me" })
      .boundingBox();
    expect(right(sidebar)).toBeLessThan(canvas.x);
    expect(Math.abs(sidebar.y - canvas.y)).toBeLessThanOrEqual(2);
    expect(canvas.width).toBeGreaterThan(sidebar.width);
    expect(bottom(field)).toBeLessThan(sidebar.y);
    expect(right(group)).toBeLessThan(field.x);
    expect(right(field)).toBeLessThan(nearMe.x);
    expect(Math.abs(field.y - group.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(field.y - nearMe.y)).toBeLessThanOrEqual(2);
  });

  test("persists Dark after reload and passes axe color contrast in both themes", async ({
    page,
  }) => {
    const checkContrast = async (theme) => {
      const { violations } = await new AxeBuilder({ page })
        .withRules(["color-contrast"])
        .analyze();
      expect.soft(violations, `${theme} theme color contrast`).toEqual([]);
    };
    await checkContrast("Light");
    const toggle = page.getByRole("button", {
      name: "Dark theme",
      exact: true,
    });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => surfaceBrightness(page)).toBeLessThan(127);
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => surfaceBrightness(page)).toBeLessThan(127);
    await checkContrast("Dark");
  });

  test("opens card details, centers and highlights its visible pin, and restores list scroll", async ({
    page,
  }) => {
    const event = TODAY_EVENTS[3];
    const title = list(page).getByRole("button", {
      name: event.name,
      exact: true,
    });
    await title.scrollIntoViewIfNeeded();
    const offset = () => list(page).evaluate((element) => element.scrollTop);
    const before = await offset();
    expect(before).toBeGreaterThan(0);
    const distanceFromCenter = async () => {
      const [marker, canvas] = await Promise.all([
        pin(page, event).boundingBox(),
        map(page).boundingBox(),
      ]);
      return Math.hypot(
        marker.x + marker.width / 2 - (canvas.x + canvas.width / 2),
        bottom(marker) - (canvas.y + canvas.height / 2),
      );
    };
    // Before it opens, the event's pin is off-center, or in the cluster of the
    // workshops next to it.
    if (await pin(page, event).isVisible())
      expect(await distanceFromCenter()).toBeGreaterThan(12);
    await title.click();
    await expect(
      details(page).getByRole("heading", { name: event.name }),
    ).toBeVisible();
    await expect(pin(page, event)).toHaveClass(/event-map-pin--selected/);
    await expect.poll(distanceFromCenter).toBeLessThan(12);
    const [marker, sidebar, canvas] = await Promise.all([
      pin(page, event).boundingBox(),
      panel(page).boundingBox(),
      map(page).boundingBox(),
    ]);
    expect(marker.x).toBeGreaterThan(canvas.x);
    expect(right(marker)).toBeLessThan(right(canvas));
    expect(marker.y).toBeGreaterThan(canvas.y);
    expect(bottom(marker)).toBeLessThan(bottom(canvas));
    expect(
      right(marker) <= sidebar.x ||
        marker.x >= right(sidebar) ||
        bottom(marker) <= sidebar.y ||
        marker.y >= bottom(sidebar),
      "selected pin does not overlap the event panel",
    ).toBe(true);
    await panel(page)
      .getByRole("button", { name: "Back", exact: true })
      .click();
    await expect(list(page)).toBeVisible();
    await expect.poll(offset).toBe(before);
    await expect(title).toBeFocused();
  });

  test("clicking a different map pin swaps the panel details and shows no popup", async ({
    page,
  }) => {
    await list(page)
      .getByRole("button", { name: TODAY_EVENTS[3].name, exact: true })
      .click();
    await expect(
      details(page).getByRole("heading", { name: TODAY_EVENTS[3].name }),
    ).toBeVisible();
    await pin(page, TODAY_EVENTS[4]).click({ timeout: 5000 });
    await expect(
      details(page).getByRole("heading", { name: TODAY_EVENTS[4].name }),
    ).toBeVisible();
    await expect(pin(page, TODAY_EVENTS[4])).toHaveClass(
      /event-map-pin--selected/,
    );
    await expect(pin(page, TODAY_EVENTS[3])).not.toHaveClass(
      /event-map-pin--selected/,
    );
    await expect(page.locator(".leaflet-popup")).toHaveCount(0);
  });

  test("Tomorrow filters both views and a Friday calendar selection survives reload", async ({
    page,
  }) => {
    await panel(page)
      .getByRole("button", { name: "Tomorrow", exact: true })
      .click();
    await expectVisibleEvents(page, TOMORROW_EVENTS);
    const calendarButton = panel(page).getByRole("button", {
      name: /filter event dates/i,
    });
    await calendarButton.click();
    const calendar = page.getByRole("dialog", { name: "Event dates" });
    await calendar.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(calendar).toBeVisible();
    const fridayButton = calendar.getByRole("button", {
      name: "Dec 4, 2026",
      exact: true,
    });
    await fridayButton.click();
    await calendar.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page).toHaveURL(/[?&]date=2026-12-04(?:&|$)/);
    await expectVisibleEvents(page, [FRIDAY_EVENT]);
    await page.reload();
    await expectVisibleEvents(page, [FRIDAY_EVENT]);
    await calendarButton.click();
    await expect(fridayButton).toHaveAttribute("aria-pressed", "true");
  });

  test("All upcoming restores the scrollable day-grouped list", async ({
    page,
  }) => {
    await panel(page)
      .getByRole("button", { name: "Tomorrow", exact: true })
      .click();
    await expectVisibleEvents(page, TOMORROW_EVENTS);
    await panel(page)
      .getByRole("button", { name: "All upcoming", exact: true })
      .click();
    await expectVisibleEvents(page, UPCOMING_EVENTS);
    const todayGroup = list(page).getByRole("region", {
      name: "Today",
      exact: true,
    });
    await expect(todayGroup.locator("article.card")).toHaveCount(
      TODAY_EVENTS.length,
    );
    const tomorrowGroup = list(page).getByRole("region", {
      name: "Tomorrow",
      exact: true,
    });
    await expect(tomorrowGroup.locator("article.card")).toHaveCount(
      TOMORROW_EVENTS.length,
    );
    const laterEvent = list(page)
      .getByRole("region", { name: "Friday", exact: true })
      .getByRole("button", { name: FRIDAY_EVENT.name, exact: true });
    await laterEvent.scrollIntoViewIfNeeded();
    await expect(laterEvent).toBeInViewport();
    expect(
      await list(page).evaluate((element) => element.scrollTop),
    ).toBeGreaterThan(0);
  });

  test("Back restores the map overview while keeping the selected pin highlighted", async ({
    page,
  }) => {
    const relativePins = () =>
      map(page)
        .locator(".event-map-pin")
        .evaluateAll((pins) => {
          const bounds = pins[0].closest(".map").getBoundingClientRect();
          return pins.map((pinElement) => {
            const { left, top } = pinElement.getBoundingClientRect();
            return [
              Math.round(left - bounds.left),
              Math.round(top - bounds.top),
            ];
          });
        });
    const overview = await relativePins();
    await pin(page, FRIDAY_EVENT).click();
    await expect(
      details(page).getByRole("heading", { name: FRIDAY_EVENT.name }),
    ).toBeVisible();
    await expect.poll(relativePins).not.toEqual(overview);
    await panel(page)
      .getByRole("button", { name: "Back", exact: true })
      .click();
    await expect(list(page)).toBeVisible();
    await expect.poll(relativePins).toEqual(overview);
    await expect(pin(page, FRIDAY_EVENT)).toHaveClass(
      /event-map-pin--selected/,
    );
  });
});

test.describe("Mobile map experience", () => {
  test.skip(
    ({ isMobile }) => !isMobile,
    "Uses touch input on the mobile viewport",
  );

  test("shows full-width search and opens inline event details from a pin", async ({
    page,
  }) => {
    const field = await search(page).boundingBox();
    const row = await page.locator(".filters__row").boundingBox();
    const group = await page
      .getByRole("combobox", { name: "Group" })
      .boundingBox();
    const nearMe = await page
      .getByRole("button", { name: "Near me" })
      .boundingBox();
    expect(Math.abs(field.x - row.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(right(field) - right(row))).toBeLessThanOrEqual(2);
    expect(bottom(field)).toBeLessThan(group.y);
    expect(bottom(field)).toBeLessThan(nearMe.y);
    await pin(page, FRIDAY_EVENT).tap({ timeout: 5000 });
    const info = panel(page).getByRole("region", { name: "Event details" });
    await expect(
      info.getByRole("heading", { name: FRIDAY_EVENT.name }),
    ).toBeInViewport();
    await expect(
      info.getByText(FRIDAY_EVENT.description, { exact: true }),
    ).toBeVisible();
    await expect(page.locator(".leaflet-popup")).toHaveCount(0);
    await panel(page).getByRole("button", { name: "Back", exact: true }).tap();
    await expect(list(page)).toBeVisible();
  });
});
