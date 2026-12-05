// Story (#4): a student signs in through Bluesky's own authorization screen, so they
// never give their password to a third-party site. App-password login stays available
// as the second tab of the login dialog.
//
// The authorization server is a fake (tests/mockOAuthServer.js); the app and the OAuth
// library run for real. OAuth requires local sites to be opened at 127.0.0.1 (not
// localhost), because that is the only local address a PDS may redirect back to.
import { test, expect } from "@playwright/test";
import { fillPosition, localInput } from "./helpers.js";
import { OAUTH_ACCOUNT, installMockOAuthServer } from "./mockOAuthServer.js";
import {
  OAUTH_BASE_URL,
  logInWithBluesky,
  openLoginDialog,
  startBlueskyLogin,
} from "./oauthHelpers.js";

test.use({ baseURL: OAUTH_BASE_URL });

test("approving on the authorization page returns to the feed, logged in", async ({
  page,
  context,
}) => {
  const seen = await installMockOAuthServer(context);
  await logInWithBluesky(page);

  await expect(page.locator("article.card").first()).toBeVisible();
  await expect(
    page.locator("#account").getByRole("button", { name: "Log out" }),
  ).toBeVisible();
  expect(seen.tokenGrants).toEqual(["authorization_code"]);
});

/** The fake authorization server names its tokens "access-token-N" / "refresh-token-N". */
const ISSUED_TOKEN_MARKERS = ["access-token-", "refresh-token-"];

/**
 * Everything in the page's localStorage and sessionStorage, as one string per storage.
 * @param {import('@playwright/test').Page} page - the logged-in page
 * @returns {Promise<{local: string, session: string, localKeys: string[]}>} - the values
 */
const readWebStorage = (page) =>
  page.evaluate(() => {
    const dump = (storage) =>
      Object.keys(storage)
        .map((key) => `${key}=${storage.getItem(key)}`)
        .join("\n");
    return {
      local: dump(localStorage),
      session: dump(sessionStorage),
      localKeys: Object.keys(localStorage),
    };
  });

/**
 * The `extractable` flag of every private key the OAuth library saved in IndexedDB.
 * @param {import('@playwright/test').Page} page - the logged-in page
 * @returns {Promise<boolean[]>} - one flag per saved private key
 */
const savedPrivateKeyExtractability = (page) =>
  page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("@atproto-oauth-client");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const sessions = await new Promise((resolve, reject) => {
      const request = database
        .transaction("session")
        .objectStore("session")
        .getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const flags = [];
    const visit = (value) => {
      if (value instanceof CryptoKey) {
        if (value.type === "private") flags.push(value.extractable);
      } else if (value && typeof value === "object")
        for (const nestedValue of Object.values(value)) visit(nestedValue);
    };
    visit(sessions);
    database.close();
    return flags;
  });

// Any script running on the page can read localStorage, so login tokens must never be
// kept there. The OAuth library keeps its tokens in IndexedDB, bound (DPoP) to a key
// the page can use but not read: a token copied elsewhere is useless.
test("a Bluesky login keeps no token in localStorage, and its key cannot be read", async ({
  page,
  context,
}) => {
  await installMockOAuthServer(context);
  await logInWithBluesky(page);
  await expect(
    page.locator("#account").getByRole("button", { name: "Log out" }),
  ).toBeVisible();

  const { local, session, localKeys } = await readWebStorage(page);
  for (const tokenMarker of ISSUED_TOKEN_MARKERS) {
    expect(local, "no OAuth token in localStorage").not.toContain(tokenMarker);
    expect(session, "no OAuth token in sessionStorage").not.toContain(
      tokenMarker,
    );
  }
  // The only login trace in localStorage: which account is logged in (its public DID).
  expect(localKeys).toContain("@@atproto/oauth-client-browser(sub)");
  expect(local).toContain(
    `@@atproto/oauth-client-browser(sub)=${OAUTH_ACCOUNT.did}`,
  );

  const extractable = await savedPrivateKeyExtractability(page);
  expect(extractable.length, "the session has a DPoP key").toBeGreaterThan(0);
  expect(
    extractable.every((flag) => flag === false),
    "the DPoP private key cannot be exported",
  ).toBe(true);
});

test('denying consent returns to the site with a "Login cancelled" message', async ({
  page,
  context,
}) => {
  await installMockOAuthServer(context);
  await startBlueskyLogin(page);
  await page.getByRole("button", { name: "Deny" }).click();

  await expect(page.locator("#toasts")).toContainText("Login cancelled.");
  await expect(
    page.locator("#account").getByRole("button", { name: "Log in" }),
  ).toBeVisible();
});

test("the login dialog opens on Bluesky; the app-password form is the second tab", async ({
  page,
}) => {
  const dialog = await openLoginDialog(page);
  // "App password" names both the password field and its tab panel; target the field.
  const passwordField = dialog.locator("input[type=password]");
  await expect(dialog.getByRole("tab", { name: "Bluesky" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(passwordField).toBeHidden();

  await dialog.getByRole("tab", { name: "App password" }).click();
  await expect(passwordField).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Log in with Bluesky" }),
  ).toBeHidden();
});

test("an expired access token is refreshed silently on the next action", async ({
  page,
  context,
}) => {
  const seen = await installMockOAuthServer(context, {
    expireFirstWrite: true,
  });
  await logInWithBluesky(page);

  // The next action is posting an event: the PDS rejects the old token, the OAuth
  // library refreshes it and retries, and the user never sees a login prompt.
  const name = `Refreshed Jam ${Date.now()}`;
  await page.getByRole("button", { name: "Create event" }).click();
  const compose = page
    .getByRole("dialog")
    .filter({ has: page.getByLabel("Event name") });
  await compose.getByLabel("Event name").fill(name);
  await compose.getByLabel("Starts").fill(localInput(1));
  await compose.getByLabel("Ends").fill(localInput(3));
  await compose.getByLabel("Location name").fill("Geisel Library");
  await fillPosition(compose);
  await compose.getByRole("button", { name: "Create event" }).click();

  await expect(page.locator("#toasts")).toContainText("Event posted.");
  expect(seen.tokenGrants).toEqual(["authorization_code", "refresh_token"]);
  expect(seen.recordWrites).toHaveLength(1);
  expect(seen.recordWrites[0]).toMatchObject({
    repo: OAUTH_ACCOUNT.did,
    collection: "app.communitymap.event",
  });
  await expect(
    page.getByRole("dialog", { name: "Log in with Bluesky" }),
  ).toBeHidden();
});
