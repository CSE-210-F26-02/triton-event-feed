/**
 * Shared steps for stories where someone logs in with Bluesky (OAuth) against the
 * fake account server in mockOAuthServer.js.
 *
 * OAuth only lets a local site redirect back to 127.0.0.1 (not localhost), so these
 * pages must be opened at OAUTH_BASE_URL.
 */
import { expect } from "@playwright/test";
import { APP_ORIGIN } from "../appOrigin.js";
import { OAUTH_ACCOUNT } from "./mockOAuthServer.js";

/** Where the app must be opened for the OAuth redirect to come back to it. */
export const OAUTH_BASE_URL = APP_ORIGIN;

/**
 * Open the header's login dialog.
 * @param {import('@playwright/test').Page} page - a page of the app
 * @returns {Promise<import('@playwright/test').Locator>} - the dialog
 */
export async function openLoginDialog(page) {
  await page.goto("/");
  await page.locator("article.card").first().waitFor();
  await page
    .locator("#account")
    .getByRole("button", { name: "Log in" })
    .click();
  return page.getByRole("dialog");
}

/**
 * Type the handle on the Bluesky tab and go to the (fake) authorization page.
 * @param {import('@playwright/test').Page} page - a page of the app
 * @returns {Promise<void>} - resolves on the authorization page
 */
export async function startBlueskyLogin(page) {
  const dialog = await openLoginDialog(page);
  const blueskyPanel = dialog.getByRole("tabpanel", { name: "Bluesky" });
  await blueskyPanel.getByLabel("Bluesky handle").fill(OAUTH_ACCOUNT.handle);
  await blueskyPanel
    .getByRole("button", { name: "Log in with Bluesky" })
    .click();
  await page.waitForURL(/auth\.oauth\.test\/oauth\/authorize/);
}

/**
 * Log in through the whole OAuth flow and wait until the app shows the account.
 * @param {import('@playwright/test').Page} page - a page of the app
 * @returns {Promise<void>} - resolves once the header shows the account
 */
export async function logInWithBluesky(page) {
  await startBlueskyLogin(page);
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.locator("#account")).toContainText(
    `@${OAUTH_ACCOUNT.handle}`,
  );
}
