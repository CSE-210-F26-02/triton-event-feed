// Story (Last-minute Larry): he moves his party to a new spot; subscribed attendees hear about it fast.
import { test, expect } from "@playwright/test";
import {
  backToList,
  card,
  createEvent,
  detailPane,
  localInput,
  openFeed,
} from "./helpers.js";
import { OAUTH_ACCOUNT } from "./mockOAuthServer.js";
import { loggedInStudent, subscribeAndIndex } from "./subscriber.js";

/** Where Larry's events start out, and where he moves them (map positions). */
const MISSION_BAY_POSITION = Object.freeze({ lat: "32.776", lng: "-117.233" });
const KELLOGG_PARK_POSITION = Object.freeze({ lat: "32.87", lng: "-117.24" });
/** The OpenStreetMap link of an event at KELLOGG_PARK_POSITION. */
const KELLOGG_PARK_MAP_LINK = /mlat=32\.87&mlon=-117\.24/;
/** Hours from now that the edited event starts and ends. */
const MOVED_START_HOURS = 5;
const MOVED_END_HOURS = 7;
/** How long to wait for the map and its pins (Leaflet loads from a CDN). */
const MAP_TIMEOUT_MS = 10_000;

/**
 * The compose form, once Edit or Create event has opened it.
 * @param {import('@playwright/test').Page} page - the page with the form open
 * @returns {import('@playwright/test').Locator} - the form's dialog
 */
const composeForm = (page) =>
  page.getByRole("dialog").filter({ has: page.getByLabel("Location name") });

/**
 * Narrow the feed to one event and find its map pin (searching first, so the pin is
 * not hidden in a cluster of nearby events).
 * @param {import('@playwright/test').Page} page - a page showing the event list
 * @param {string} name - the event's (unique) name
 * @returns {Promise<import('@playwright/test').Locator>} - the visible pin
 */
async function showOnMap(page, name) {
  await page.getByPlaceholder("Search events").fill(name);
  const marker = page.locator(`#map .leaflet-marker-icon[title="${name}"]`);
  await expect(marker).toBeVisible({ timeout: MAP_TIMEOUT_MS });
  return marker;
}

test("Larry moves his event and the feed shows the new place, flagged as updated", async ({
  browser,
}) => {
  const larry = await (await browser.newContext()).newPage();
  const attendee = await (await browser.newContext()).newPage();
  const name = `Larry's Picnic ${Date.now()}`;

  await openFeed(larry);
  await createEvent(larry, {
    name,
    location: "Mission Bay Park",
    tags: "social, food",
  });

  // createEvent leaves Larry on his new event's detail pane (#8), where he can edit it.
  await expect(detailPane(larry).getByRole("heading", { name })).toBeVisible();
  await detailPane(larry).getByRole("button", { name: "Edit" }).click();
  const form = composeForm(larry);
  await form.getByLabel("Location name").fill("Kellogg Park");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(larry.locator("#toasts")).toContainText("Event saved.");

  // An attendee loading the feed sees the change, flagged as updated.
  await openFeed(attendee);
  await attendee.getByPlaceholder("Search events").fill(name);
  await expect(card(attendee, name)).toContainText("Kellogg Park");
  await expect(card(attendee, name).getByText("Updated")).toBeVisible();
});

// The attendee subscribes with their own Bluesky account (#19): the subscription is a
// record in their account, and the backend notifies their account (its DID).
test("a subscribed attendee gets a live notice when Larry changes the location", async ({
  browser,
  request,
}) => {
  const larry = await (await browser.newContext()).newPage();
  const name = `Larry's Bonfire ${Date.now()}`;
  await openFeed(larry);
  await createEvent(larry, { name, location: "La Jolla Shores" });

  const attendee = await loggedInStudent(browser);
  await subscribeAndIndex(attendee, request, name);

  await detailPane(larry).getByRole("button", { name: "Edit" }).click();
  const form = composeForm(larry);
  await form.getByLabel("Location name").fill("Black's Beach");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(larry.locator("#toasts")).toContainText("Event saved.");

  await expect(attendee.page.locator("#toasts")).toContainText(
    "Location changed: La Jolla Shores → Black's Beach",
  );
});

test("Larry edits the time and place, and details, feed and map all show the change (#9)", async ({
  page,
}) => {
  const name = `Larry's Move ${Date.now()}`;
  await openFeed(page);
  await createEvent(page, {
    name,
    location: "Mission Bay Park",
    position: MISSION_BAY_POSITION,
  });
  const detailTime = detailPane(page).locator("time.detail__when");
  const originalStart = await detailTime.getAttribute("datetime");

  await detailPane(page).getByRole("button", { name: "Edit" }).click();
  const form = composeForm(page);
  await form.getByLabel("Location name").fill("Kellogg Park");
  await form.getByLabel("Starts").fill(localInput(MOVED_START_HOURS));
  await form.getByLabel("Ends").fill(localInput(MOVED_END_HOURS));
  await form.getByLabel("Latitude").fill(KELLOGG_PARK_POSITION.lat);
  await form.getByLabel("Longitude").fill(KELLOGG_PARK_POSITION.lng);
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator("#toasts")).toContainText("Event saved.");

  // Details: the new place, linked to its new map position, and the new start time.
  await expect(detailPane(page)).toContainText("Kellogg Park");
  await expect(
    detailPane(page).getByRole("link", { name: "Kellogg Park" }),
  ).toHaveAttribute("href", KELLOGG_PARK_MAP_LINK);
  await expect(detailTime).not.toHaveAttribute("datetime", originalStart);
  const movedStart = await detailTime.getAttribute("datetime");

  // Feed: the card shows the same new place and start time.
  await backToList(page);
  await expect(card(page, name)).toContainText("Kellogg Park");
  await expect(card(page, name).locator("time")).toHaveAttribute(
    "datetime",
    movedStart,
  );

  // Map: the pin's name (what screen readers hear) has the new place, and pressing
  // the pin opens the event there.
  const marker = await showOnMap(page, name);
  await expect(marker).toHaveAttribute("aria-label", /Kellogg Park/);
  await marker.click();
  await expect(detailPane(page)).toContainText("Kellogg Park");
});

test("another account sees no Edit or Delete on Larry's event (#9)", async ({
  browser,
}) => {
  const larry = await (await browser.newContext()).newPage();
  const attendee = await (await browser.newContext()).newPage();
  const name = `Larry's Private Actions ${Date.now()}`;

  await openFeed(larry);
  await createEvent(larry, { name, location: "Mission Bay Park" });
  await expect(
    detailPane(larry).getByRole("button", { name: "Edit" }),
  ).toBeVisible();

  // The attendee's browser posts as a different demo account (its own DID).
  await openFeed(attendee);
  await attendee.getByPlaceholder("Search events").fill(name);
  await card(attendee, name).getByRole("button", { name }).click();
  await expect(
    detailPane(attendee).getByRole("heading", { name }),
  ).toBeVisible();
  await expect(
    detailPane(attendee).getByRole("button", { name: "Edit" }),
  ).toHaveCount(0);
  await expect(
    detailPane(attendee).getByRole("button", { name: "Delete" }),
  ).toHaveCount(0);
});

test("Larry confirms a delete from the map, and the event leaves the feed and the map (#9)", async ({
  page,
}) => {
  const name = `Larry's Cancelled Event ${Date.now()}`;
  await openFeed(page);
  await createEvent(page, {
    name,
    location: "Mission Bay Park",
    position: MISSION_BAY_POSITION,
  });

  await backToList(page);
  const marker = await showOnMap(page, name);
  await marker.click();
  await detailPane(page).getByRole("button", { name: "Delete" }).click();
  await detailPane(page)
    .getByRole("button", { name: "Confirm delete" })
    .click();

  await expect(card(page, name)).toHaveCount(0);
  await expect(marker).toHaveCount(0);
  await page.reload();
  await page.locator("article.card").first().waitFor();
  await expect(card(page, name)).toHaveCount(0);
});

test("Larry can cancel a delete, and the event stays (#9)", async ({
  page,
}) => {
  const name = `Larry's Kept Event ${Date.now()}`;
  await openFeed(page);
  await createEvent(page, { name, location: "Mission Bay Park" });

  const detail = detailPane(page);
  await detail.getByRole("button", { name: "Delete" }).click();
  await expect(detail.getByRole("alertdialog")).toContainText(
    "This cannot be undone.",
  );
  await detail.getByRole("button", { name: "Cancel" }).click();
  await expect(detail.getByRole("alertdialog")).toBeHidden();
  await expect(detail.getByRole("button", { name: "Edit" })).toBeVisible();
  await backToList(page);
  await expect(card(page, name)).toBeVisible();

  // Nothing was deleted on the server either.
  await page.reload();
  await page.getByPlaceholder("Search events").fill(name);
  await expect(card(page, name)).toBeVisible();
});

test("nobody but the attendee can read the attendee's notifications", async ({
  request,
}) => {
  const asAttendee = { subscriberId: OAUTH_ACCOUNT.did };
  // No proof at all, a made-up token, and the stream without a ticket are all refused.
  expect(
    (await request.get("/api/notifications", { params: asAttendee })).status(),
  ).toBe(401);
  const forged = await request.get("/api/notifications", {
    params: asAttendee,
    headers: { Authorization: "Bearer forged.token.value" },
  });
  expect(forged.status()).toBe(401);
  const stream = await request.get("/api/notifications/stream", {
    params: { ...asAttendee, ticket: "guess" },
  });
  expect(stream.status()).toBe(401);
});
