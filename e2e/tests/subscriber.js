/**
 * A student who subscribes to an event with their own Bluesky account (#19), for the
 * stories about live notifications.
 *
 * Subscribing saves an app.communitymap.subscription record in the student's own
 * account (here the fake PDS of mockOAuthServer.js). On the real network, Jetstream
 * would then deliver that record to our backend, which learns that this account (its
 * DID) wants notifications about the event. The e2e backend has no Jetstream, so
 * subscribeAndIndex replays the saved record through the dev route, exactly as
 * Jetstream would deliver it. It also publishes the student's DID document (with their
 * signing key) to the backend the same way, so the backend can check the service auth
 * tokens that prove "these notifications are mine" without the real PLC directory.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 */
import { expect } from "@playwright/test";
import { card, commit, detailPane } from "./helpers.js";
import {
  OAUTH_ACCOUNT,
  OAUTH_ACCOUNT_DID_DOCUMENT,
  installMockOAuthServer,
} from "./mockOAuthServer.js";
import { OAUTH_BASE_URL, logInWithBluesky } from "./oauthHelpers.js";

/** The record type of a subscription (its NSID). */
const SUBSCRIPTION_NSID = "app.communitymap.subscription";
/** The backend path of the live notification stream (Server-Sent Events). */
const NOTIFICATION_STREAM_PATH = "/api/notifications/stream";
/** The backend path the app catches up from (the notifications it missed). */
const NOTIFICATIONS_PATH = "/api/notifications";

/**
 * Open a new browser for the student and log them in with Bluesky (OAuth).
 * @param {import('@playwright/test').Browser} browser - the test's browser
 * @returns {Promise<{page: import('@playwright/test').Page, seen: object}>} - the
 *   student's page, and what their fake account server has seen
 */
export async function loggedInStudent(browser) {
  const context = await browser.newContext({ baseURL: OAUTH_BASE_URL });
  const seen = await installMockOAuthServer(context);
  const page = await context.newPage();
  await logInWithBluesky(page);
  return { page, seen };
}

/**
 * Subscribe the student to an event, then deliver their subscription record to the
 * backend as Jetstream would.
 * @param {{page: import('@playwright/test').Page, seen: object}} student - from
 *   loggedInStudent
 * @param {import('@playwright/test').APIRequestContext} request - calls the backend
 * @param {string} eventName - the event to subscribe to (it must be listed)
 * @returns {Promise<void>} - resolves once the backend knows about the subscription
 */
export async function subscribeAndIndex({ page, seen }, request, eventName) {
  const published = await request.post("/api/dev/did-documents", {
    data: OAUTH_ACCOUNT_DID_DOCUMENT,
  });
  expect(
    published.ok(),
    "the backend accepted the student's DID document",
  ).toBe(true);
  await page.getByPlaceholder("Search events").fill(eventName);
  await card(page, eventName).getByRole("button", { name: eventName }).click();
  // After the first subscription the app proves who it is (a service auth token buys a
  // stream ticket) and opens the live stream. Once it is open the app catches up once;
  // on a first visit that catch-up only records "everything so far is old history".
  // Wait for both, so a notification sent afterwards is the only thing that can show.
  const streamOpened = page.waitForRequest(
    (request) => new URL(request.url()).pathname === NOTIFICATION_STREAM_PATH,
  );
  const firstCatchUpDone = page.waitForResponse(
    (response) => new URL(response.url()).pathname === NOTIFICATIONS_PATH,
  );
  await detailPane(page).getByRole("button", { name: "Subscribe" }).click();
  await expect(
    detailPane(page).getByRole("button", { name: "Subscribed ✓" }),
  ).toBeVisible();
  const saved = seen.createdRecords.find(
    (created) => created.collection === SUBSCRIPTION_NSID,
  );
  expect(
    saved,
    "the subscription was saved in the student's account",
  ).toBeTruthy();
  await commit(
    request,
    OAUTH_ACCOUNT.did,
    SUBSCRIPTION_NSID,
    "create",
    saved.rkey,
    saved.record,
  );
  const streamRequest = await streamOpened;
  expect(
    new URL(streamRequest.url()).searchParams.get("ticket"),
    "the stream is opened with a ticket",
  ).toBeTruthy();
  await firstCatchUpDone;
}
