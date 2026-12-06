// Stories: Tourist Timmy opens an event in the map app he already uses to plan his route
// (Get directions, #21), and a student adds an event to their calendar in one click
// (Add to calendar, #22). Both run entirely in the browser.
import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import {
  CAMPUS_POSITION,
  EVENT_COLLECTION,
  card,
  commit,
  detailPane,
  eventRecord,
  openFeed,
} from "./helpers.js";

/** The simulated host account the test events belong to. */
const HOST_DID = "did:plc:trip-e2e";
/** How the coordinates appear in links ("lat,lng") and when copied ("lat, lng"). */
const COORDINATE_PAIR = `${CAMPUS_POSITION.lat},${CAMPUS_POSITION.lng}`;
const COPIED_COORDINATES = `${CAMPUS_POSITION.lat}, ${CAMPUS_POSITION.lng}`;
/** The map apps a new tab may open; stubbed so the tests never leave this machine. */
const EXTERNAL_PAGES = /^https:\/\/(www\.google\.com|calendar\.google\.com)\//;
/** How long to wait for the map and its pins (Leaflet loads from a CDN). */
const MAP_TIMEOUT_MS = 10_000;
/** One hour, to place the browser's clock after an event has ended. */
const ONE_HOUR_MS = 3_600_000;

/**
 * Index a new event (a simulated PDS commit) with a unique name.
 * @param {import('@playwright/test').APIRequestContext} request - for the dev commit
 * @param {string} label - what the test is about, part of the name
 * @returns {Promise<{name: string, recordKey: string, record: object}>} - the event
 */
async function indexEvent(request, label) {
  const name = `Trip ${label} ${Date.now()}`;
  const recordKey = `trip${Date.now()}`;
  const record = eventRecord(name);
  await commit(
    request,
    HOST_DID,
    EVENT_COLLECTION,
    "create",
    recordKey,
    record,
  );
  return { name, recordKey, record };
}

/**
 * Open an event's detail pane from the feed.
 * @param {import('@playwright/test').Page} page - the browser page
 * @param {string} name - the event's (unique) name
 * @returns {Promise<import('@playwright/test').Locator>} - the detail pane
 */
async function openEventDetail(page, name) {
  await openFeed(page);
  await page.getByPlaceholder("Search events").fill(name);
  await card(page, name).getByRole("button", { name }).click();
  await expect(detailPane(page).getByRole("heading", { name })).toBeVisible();
  return detailPane(page);
}

/**
 * Choose a menu item that opens a new tab, and return that tab once it has loaded.
 * @param {import('@playwright/test').Page} page - the page with the menu
 * @param {import('@playwright/test').Locator} item - the link to click
 * @returns {Promise<import('@playwright/test').Page>} - the new tab
 */
async function openInNewTab(page, item) {
  const [newTab] = await Promise.all([
    page.waitForEvent("popup"),
    item.click(),
  ]);
  await newTab.waitForLoadState();
  return newTab;
}

/**
 * An ISO time as an iCalendar UTC date-time, e.g. "20261212T020000Z".
 * @param {string} isoDateTime - the ISO time
 * @returns {string} - the iCalendar form
 */
const icsUtc = (isoDateTime) =>
  new Date(isoDateTime)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replaceAll(/[-:]/g, "");

test.beforeEach(async ({ context }) => {
  await context.route(EXTERNAL_PAGES, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<p>Map app stand-in</p>",
    }),
  );
});

test.describe("Get directions (#21)", () => {
  test("Google Maps opens in a new tab at the event's coordinates", async ({
    page,
    request,
  }) => {
    const { name } = await indexEvent(request, "Google Maps");
    const detail = await openEventDetail(page, name);
    await detail.getByRole("button", { name: "Get directions" }).click();
    const mapTab = await openInNewTab(
      page,
      detail.getByRole("link", { name: "Google Maps" }),
    );
    expect(new URL(mapTab.url()).searchParams.get("destination")).toBe(
      COORDINATE_PAIR,
    );
  });

  test('Copy coordinates puts "lat, lng" on the clipboard and says so', async ({
    page,
    context,
    request,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const { name } = await indexEvent(request, "Copy");
    const detail = await openEventDetail(page, name);
    await detail.getByRole("button", { name: "Get directions" }).click();
    await detail.getByRole("button", { name: "Copy coordinates" }).click();
    await expect(page.locator("#toasts")).toContainText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      COPIED_COORDINATES,
    );
  });

  test("a map pin opens the event in the side panel, with the same directions menu", async ({
    page,
    request,
  }) => {
    const { name } = await indexEvent(request, "Map Pin");
    await openFeed(page);
    await page.getByPlaceholder("Search events").fill(name);
    const marker = page.locator(`#map .leaflet-marker-icon[title="${name}"]`);
    await expect(marker).toBeVisible({ timeout: MAP_TIMEOUT_MS });
    // Pressing a pin opens its event beside the map, and marks the pin (#13).
    await marker.click();
    await expect(marker).toHaveClass(/event-map-pin--selected/);

    const detail = detailPane(page);
    await expect(detail.getByRole("heading", { name })).toBeVisible();
    const directions = detail.getByRole("button", { name: "Get directions" });
    await expect(directions).toHaveAttribute("aria-expanded", "false");
    await directions.click();
    await expect(directions).toHaveAttribute("aria-expanded", "true");
    // The panel the button controls (the pin map has its own "OpenStreetMap" credit link).
    const menuPanel = page.locator(
      `#${await directions.getAttribute("aria-controls")}`,
    );
    for (const linkName of ["Google Maps", "Apple Maps", "OpenStreetMap"])
      await expect(
        menuPanel.getByRole("link", { name: linkName }),
      ).toBeVisible();
    await expect(
      menuPanel.getByRole("button", { name: "Copy coordinates" }),
    ).toBeVisible();
  });
});

test.describe("Add to calendar (#22)", () => {
  test("Download .ics saves a VEVENT with the title, times and place", async ({
    page,
    request,
  }) => {
    const { name, record } = await indexEvent(request, "Ics");
    const detail = await openEventDetail(page, name);
    await detail.getByRole("button", { name: "Add to calendar" }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      detail.getByRole("button", { name: "Download .ics" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^trip-ics-\d+\.ics$/);
    const ics = (await readFile(await download.path(), "utf8")).replaceAll(
      "\r\n ",
      "",
    );
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain(`SUMMARY:${name}`);
    expect(ics).toContain(`DTSTART:${icsUtc(record.startsAt)}`);
    expect(ics).toContain(`DTEND:${icsUtc(record.endsAt)}`);
    expect(ics).toContain(`LOCATION:${record.location.name}`);
  });

  test("Google Calendar opens a new tab with the title and dates filled in", async ({
    page,
    request,
  }) => {
    const { name, record } = await indexEvent(request, "Google Calendar");
    const detail = await openEventDetail(page, name);
    await detail.getByRole("button", { name: "Add to calendar" }).click();
    const calendarTab = await openInNewTab(
      page,
      detail.getByRole("link", { name: "Google Calendar" }),
    );
    const parameters = new URL(calendarTab.url()).searchParams;
    expect(parameters.get("text")).toBe(name);
    expect(parameters.get("dates")).toBe(
      `${icsUtc(record.startsAt)}/${icsUtc(record.endsAt)}`,
    );
  });

  test("an expired event offers no Add to calendar", async ({
    page,
    request,
  }) => {
    const { name, recordKey, record } = await indexEvent(request, "Expired");
    // The server still lists the event; this browser's clock says it is already over.
    await page.clock.install({
      time: new Date(Date.parse(record.endsAt) + ONE_HOUR_MS),
    });
    await page.goto(`/#/event/${HOST_DID}/${recordKey}`);
    const detail = detailPane(page);
    await expect(detail.getByRole("heading", { name })).toBeVisible();
    await expect(
      detail.getByRole("button", { name: "Get directions" }),
    ).toBeVisible();
    await expect(
      detail.getByRole("button", { name: "Add to calendar" }),
    ).toHaveCount(0);
  });
});
