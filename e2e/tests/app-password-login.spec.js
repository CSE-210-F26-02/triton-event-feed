// Story (#3): a student logs in with their Bluesky handle and an app password, so they
// can post and subscribe without making a new account. Browsing needs no login.
//
// The account is the student seeded on the local PDS (localPds/), a real AT Protocol
// server, so the app's own login code runs for real and no test reaches a real Bluesky
// account. On Windows, where that PDS cannot run, a fake answers instead
// (passwordAccount.js).
import { test, expect } from "@playwright/test";
import { card, detailPane, openFeed } from "./helpers.js";
import { countXrpcCalls, setUpPasswordAccount } from "./passwordAccount.js";

/** An event the seeded backend always lists (backend/seed.py). */
const SEEDED_EVENT = "Engineering Career Fair";

/** The account area of the page header. */
const header = (page) => page.locator("#account");

/** Open the login dialog on its App password tab and return the tab's panel. */
async function openAppPasswordTab(page) {
  await openFeed(page);
  await header(page).getByRole("button", { name: "Log in" }).click();
  return appPasswordPanel(page);
}

/** Switch the open login dialog to its App password tab and return the tab's panel. */
async function appPasswordPanel(page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "App password" }).click();
  return dialog.getByRole("tabpanel", { name: "App password" });
}

/** Fill in and submit the app-password form. */
async function submitAppPassword(panel, { handle, password }) {
  await panel.getByLabel("Bluesky handle").fill(handle);
  await panel.locator("input[type=password]").fill(password);
  await panel.getByRole("button", { name: "Log in" }).click();
}

/** Log in as the account and wait for the header to show it. */
async function logIn(page, account) {
  await submitAppPassword(await openAppPasswordTab(page), {
    handle: account.handle,
    password: account.appPassword,
  });
  await expect(header(page)).toContainText(`@${account.handle}`);
}

/**
 * Turn demo mode off for this story (the e2e backend runs in dev mode, where a
 * logged-out visitor may post to the dev index), so posting needs a login, as on the
 * real site.
 */
async function turnDemoModeOff(context) {
  await context.route("**/api/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), devMode: false },
    });
  });
}

test("logging in with an app password returns to the feed with the handle and avatar in the header", async ({
  page,
  context,
}) => {
  const account = await setUpPasswordAccount(context);
  const createSession = countXrpcCalls(
    page,
    "com.atproto.server.createSession",
  );
  await logIn(page, account);

  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.locator("article.card").first()).toBeVisible();
  await expect(
    header(page).getByRole("button", { name: "Log out" }),
  ).toBeVisible();
  expect(createSession.count).toBe(1);

  // The avatar from the account's profile record, loaded from its PDS.
  const avatar = header(page).locator("img.avatar");
  await expect(avatar).toHaveAttribute("src", new RegExp(account.avatarCid));
  await expect
    .poll(() => avatar.evaluate((image) => image.naturalWidth))
    .toBeGreaterThan(0);

  // Only the tokens are kept, never the app password itself.
  const saved = await page.evaluate(() =>
    JSON.stringify({ ...sessionStorage, ...localStorage }),
  );
  expect(saved).toContain("accessJwt");
  expect(saved).not.toContain(account.appPassword);
});

test("app-password login is marked as a temporary dev login", async ({
  page,
  context,
}) => {
  const account = await setUpPasswordAccount(context);
  const panel = await openAppPasswordTab(page);
  await expect(panel.getByRole("note")).toContainText(
    "Dev login: app passwords are a temporary way to log in",
  );

  await submitAppPassword(panel, {
    handle: account.handle,
    password: account.appPassword,
  });
  await expect(header(page).getByText("Dev login")).toBeVisible();
});

test("the app-password tab links to Bluesky's app password settings", async ({
  page,
  context,
}) => {
  await setUpPasswordAccount(context);
  const panel = await openAppPasswordTab(page);
  const link = panel.getByRole("link", { name: "Open app password settings" });
  await expect(link).toHaveAttribute(
    "href",
    "https://bsky.app/settings/app-passwords",
  );
  await expect(link).toHaveAttribute("target", "_blank");
});

test("a wrong app password shows an error and keeps the login form open", async ({
  page,
  context,
}) => {
  const account = await setUpPasswordAccount(context);
  const panel = await openAppPasswordTab(page);
  await submitAppPassword(panel, {
    handle: account.handle,
    password: "not-the-app-password",
  });

  await expect(panel.getByRole("alert")).toContainText(
    "That app password didn't work",
  );
  await expect(panel.getByLabel("Bluesky handle")).toBeVisible();
  await expect(
    header(page).getByRole("button", { name: "Log in" }),
  ).toBeVisible();
});

test("an unknown handle says the handle was not found", async ({
  page,
  context,
}) => {
  await setUpPasswordAccount(context);
  const panel = await openAppPasswordTab(page);
  await submitAppPassword(panel, {
    handle: "nobody-here.test",
    password: "any-app-password",
  });

  await expect(panel.getByRole("alert")).toContainText(
    "We couldn't find that Bluesky handle",
  );
});

test("an unreachable PDS says so instead of a network error", async ({
  page,
  context,
}) => {
  const account = await setUpPasswordAccount(context, { pdsDown: true });
  const panel = await openAppPasswordTab(page);
  await submitAppPassword(panel, {
    handle: account.handle,
    password: account.appPassword,
  });

  await expect(panel.getByRole("alert")).toContainText(
    "Couldn't reach your Bluesky server (PDS)",
  );
});

test("a logged-in user stays logged in after a reload", async ({
  page,
  context,
}) => {
  const account = await setUpPasswordAccount(context);
  const createSession = countXrpcCalls(
    page,
    "com.atproto.server.createSession",
  );
  await logIn(page, account);

  await page.reload();
  await expect(header(page)).toContainText(`@${account.handle}`);
  // Restored from the saved session, not a new login.
  expect(createSession.count).toBe(1);
});

test("after logging out, Create event and Subscribe ask to log in", async ({
  page,
  context,
}) => {
  await turnDemoModeOff(context);
  const account = await setUpPasswordAccount(context);
  const deleteSession = countXrpcCalls(
    page,
    "com.atproto.server.deleteSession",
  );
  await logIn(page, account);

  await header(page).getByRole("button", { name: "Log out" }).click();
  await expect(
    header(page).getByRole("button", { name: "Log in" }),
  ).toBeVisible();
  await expect(header(page)).not.toContainText(`@${account.handle}`);
  await expect.poll(() => deleteSession.count).toBe(1);

  // Create event leads to the login page (dialog), not the form...
  await header(page).getByRole("button", { name: "Create event" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Log in to create an event.");
  await expect(dialog.getByLabel("Event name")).toHaveCount(0);

  // ...and logging in there opens the form.
  await submitAppPassword(await appPasswordPanel(page), {
    handle: account.handle,
    password: account.appPassword,
  });
  await expect(
    page.getByRole("dialog", { name: "Create event" }).getByLabel("Event name"),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await header(page).getByRole("button", { name: "Log out" }).click();

  // Browsing still works logged out; a write (subscribing) opens the login dialog.
  await card(page, SEEDED_EVENT)
    .getByRole("button", { name: SEEDED_EVENT })
    .click();
  await detailPane(page).getByRole("button", { name: "Subscribe" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "Log in to subscribe to this event.",
  );
});
