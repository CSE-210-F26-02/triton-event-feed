// Live notifications for someone logged in with an app password (#19).
//
// Opening the live stream needs a service auth token from the user's own PDS
// (com.atproto.server.getServiceAuth), which the PDS only issues to the logged-in
// account. App-password logins send their other reads without credentials (records are
// public), so this one read must go through the session. In `?mock` mode the in-browser
// fake PDS refuses getServiceAuth without the access token, like a real PDS, and the mock
// backend sells a stream ticket for any token: so the stream is opened (with that
// ticket) only when the token request carried the session.
import { test, expect } from "@playwright/test";
import { detailPane, logInWithAppPassword } from "./helpers.js";

/** The backend path of the live notification stream (Server-Sent Events). */
const NOTIFICATION_STREAM_PATH = "/api/notifications/stream";
/** The ticket the ?mock backend sells (frontend/src/stubs/mockApi.js). */
const MOCK_STREAM_TICKET = "mock-stream-ticket";
/** A mock event that is always upcoming (mock events are timed relative to now). */
const UPCOMING_EVENT = "Taco Tuesday at Price Center";

test("an app-password user who subscribes opens the live notification stream", async ({
  page,
}) => {
  await page.goto("/?mock");
  await logInWithAppPassword(page, "app-password-subscriber.test");
  await page
    .locator("article.card", { hasText: UPCOMING_EVENT })
    .getByRole("button", { name: UPCOMING_EVENT })
    .click();

  const streamOpened = page.waitForRequest(
    (request) => new URL(request.url()).pathname === NOTIFICATION_STREAM_PATH,
  );
  const pane = detailPane(page);
  await pane.getByRole("button", { name: "Subscribe" }).click();
  await expect(
    pane.getByRole("button", { name: "Subscribed ✓" }),
  ).toBeVisible();

  const streamRequest = await streamOpened;
  expect(
    new URL(streamRequest.url()).searchParams.get("ticket"),
    "the stream is opened with a ticket bought with a service auth token",
  ).toBe(MOCK_STREAM_TICKET);
});
