/** Shared helpers for user-story specs. */
import { BROWSER_STORAGE_KEY_PREFIX } from "../../frontend/src/browserStorageKeyPrefix.js";

/**
 * Where the `?mock` fake PDS keeps every account's records (frontend/src/stubs/mockPds.js
 * MOCK_PDS_STORAGE_KEY), built from the app's own prefix so the two cannot drift.
 */
export const MOCK_PDS_STORAGE_KEY = `${BROWSER_STORAGE_KEY_PREFIX}mock-pds`;

/** Where demo mode keeps its made-up account DID (frontend/src/records/devWriter.js). */
const DEMO_DID_STORAGE_KEY = `${BROWSER_STORAGE_KEY_PREFIX}demo-did`;

/** Microseconds in one millisecond: Jetstream commit times are in microseconds. */
const MICROSECONDS_PER_MILLISECOND = 1000;

/**
 * Card <article> for an event by name.
 * @param {import('@playwright/test').Page} page - the app page
 * @param {string} name - the event's name (any part of the card's text)
 * @returns {import('@playwright/test').Locator} - the event's card in the feed
 */
export const card = (page, name) =>
  page.locator("article.card", { hasText: name });

/**
 * The event detail pane (#14). It replaced the old detail dialog: opening an event
 * routes to #/event/<host DID>/<record key> and shows the event in this region.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {import('@playwright/test').Locator} - the detail pane region
 */
export const detailPane = (page) =>
  page.getByRole("region", { name: "Event details" });

/**
 * Close the open event with its Back button. While an event is open its details take
 * the event list's place (#13), so the list shows again only after this.
 * @param {import('@playwright/test').Page} page - a page showing an event's details
 * @returns {Promise<void>} - resolves once the list is back
 */
export async function backToList(page) {
  await detailPane(page).getByRole("button", { name: "Back" }).click();
  await page.locator("#list").waitFor();
}

/**
 * Open the feed and wait until it has rendered at least one card.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {Promise<void>} - resolves once the first card is in the page
 */
export async function openFeed(page) {
  await page.goto("/");
  await page.locator("article.card").first().waitFor();
}

/** Milliseconds in one hour. */
const ONE_HOUR_MS = 3_600_000;

/**
 * ISO string `hours` from now.
 * @param {number} hours - how many hours from now (negative for the past)
 * @returns {string} - the instant as an ISO 8601 string in UTC
 */
export const inHours = (hours) =>
  new Date(Date.now() + hours * ONE_HOUR_MS).toISOString();

/** The time zone the compose form defaults to (see frontend/src/events/eventTimeZones.js EVENT_DISPLAY_TIME_ZONE). */
const PACIFIC_TIME_ZONE = "America/Los_Angeles";

/** Formats an instant as Pacific wall-clock parts, for building datetime-local values. */
const pacificWallClockFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: PACIFIC_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * datetime-local value in the form's default Pacific time, `hours` from now.
 * @param {number} hours - how many hours from now the value should be
 * @returns {string} - a "YYYY-MM-DDTHH:mm" string in Pacific wall-clock time
 */
export function localInput(hours) {
  const wallClockParts = pacificWallClockFormatter.formatToParts(
    Date.now() + hours * ONE_HOUR_MS,
  );
  const { year, month, day, hour, minute } = Object.fromEntries(
    wallClockParts.map(({ type, value }) => [type, value]),
  );
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

/** A spot on campus (Geisel Library), for events that need a map position. */
export const CAMPUS_POSITION = Object.freeze({
  lat: "32.8812",
  lng: "-117.2375",
});

/** The event record type (NSID), as simulated commits name their collection. */
export const EVENT_COLLECTION = "app.communitymap.event";

/**
 * A lexicon-valid event record (lexicons/app/communitymap/event.json), for simulated
 * PDS commits sent with commit(). It starts in two hours and lasts an hour.
 * @param {string} name - the event's name (make it unique per test run)
 * @returns {object} - the record, ready to commit
 */
export function eventRecord(name) {
  return {
    $type: EVENT_COLLECTION,
    name,
    description: "Indexer lifecycle test",
    startsAt: inHours(2),
    endsAt: inHours(3),
    location: { name: "Price Center", ...CAMPUS_POSITION },
    tags: ["indexer-test"],
    createdAt: new Date().toISOString(),
  };
}

/**
 * Fill in an event's map position on the compose form: every event needs one
 * (lexicons/app/communitymap/event.json requires location.lat and .lng).
 * @param {import('@playwright/test').Locator} form - the compose dialog
 * @param {{lat: string, lng: string}} [position] - where the event is
 * @returns {Promise<void>} - resolves once both fields are filled
 */
export async function fillPosition(form, position = CAMPUS_POSITION) {
  await form.getByLabel("Latitude").fill(position.lat);
  await form.getByLabel("Longitude").fill(position.lng);
}

/**
 * Log in on the login dialog's App password tab. In `?mock` mode the in-browser fake
 * PDS accepts any password, so no Bluesky account is needed.
 * @param {import('@playwright/test').Page} page - the app page
 * @param {string} handle - the handle to log in as, e.g. "host.test"
 * @returns {Promise<void>} - resolves once the header offers "Log out" (Create event is
 *   offered either way: logged out, it asks to log in)
 */
export async function logInWithAppPassword(page, handle) {
  await page.getByRole("button", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "App password" }).click();
  const panel = dialog.getByRole("tabpanel", { name: "App password" });
  await panel.getByLabel("Bluesky handle").fill(handle);
  await panel.locator("input[type=password]").fill("any-app-password");
  await panel.getByRole("button", { name: "Log in" }).click();
  await page
    .locator("#account")
    .getByRole("button", { name: "Log out" })
    .waitFor();
}

/**
 * Fill and submit the "Create event" dialog in demo mode. Leaves the page on the new
 * event's detail pane (#8).
 * @param {import('@playwright/test').Page} page - the open feed
 * @param {{name: string, location: string, tags?: string, hashtag?: string,
 *   position?: {lat: string, lng: string}}} event - what to type: the name, place name,
 *   comma-separated tags, Bluesky hashtag, and map position (default: CAMPUS_POSITION)
 * @returns {Promise<void>} - resolves once the new event's details show
 */
export async function createEvent(
  page,
  { name, location, tags = "", hashtag = "", position = CAMPUS_POSITION },
) {
  await page.getByRole("button", { name: "Create event" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Event name").fill(name);
  await dialog.getByLabel("Starts").fill(localInput(1));
  await dialog.getByLabel("Ends").fill(localInput(3));
  await dialog.getByLabel("Location name").fill(location);
  await fillPosition(dialog, position);
  if (tags) await dialog.getByLabel("Tags").fill(tags);
  if (hashtag) await dialog.getByLabel(/Bluesky hashtag/).fill(hashtag);
  await dialog.getByRole("button", { name: "Create event" }).click();
  await detailPane(page).getByRole("heading", { name }).waitFor();
}

/**
 * Simulate a Jetstream commit (what the real firehose would deliver).
 * @param {import('@playwright/test').APIRequestContext} request - Playwright's API client
 * @param {string} did - the account (DID) whose repo the commit is in
 * @param {string} collection - the record type (NSID), e.g. EVENT_COLLECTION
 * @param {string} operation - "create", "update" or "delete"
 * @param {string} rkey - the record key within the collection
 * @param {object} [record] - the record's new value (none for a delete)
 * @returns {Promise<void>} - resolves once the backend has applied the commit
 */
export async function commit(
  request,
  did,
  collection,
  operation,
  rkey,
  record,
) {
  const response = await request.post("/api/dev/records", {
    data: {
      did,
      time_us: Date.now() * MICROSECONDS_PER_MILLISECOND,
      kind: "commit",
      commit: { operation, collection, rkey, cid: `cid-${Date.now()}`, record },
    },
  });
  if (!response.ok()) throw new Error(`commit failed: ${response.status()}`);
}

/**
 * Read the demo DID the browser is posting as.
 * @param {import('@playwright/test').Page} page - the app page, in demo mode
 * @returns {Promise<string|null>} - the saved demo DID, or null before the first post
 */
export const demoDid = (page) =>
  page.evaluate(
    (storageKey) => localStorage.getItem(storageKey),
    DEMO_DID_STORAGE_KEY,
  );
