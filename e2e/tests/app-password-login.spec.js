// Story (#3): a student logs in with their Bluesky handle and an app password, so they
// can post and subscribe without making a new account. Browsing needs no login.
//
// The account servers are fakes (tests/mockPasswordPds.js); the app's own login code
// runs for real against them, so no test reaches a real Bluesky account.
import { test, expect } from '@playwright/test';
import { card, detailPane, openFeed } from './helpers.js';
import { PASSWORD_ACCOUNT, installMockPasswordPds } from './mockPasswordPds.js';

/** An event the seeded backend always lists (backend/seed.py). */
const SEEDED_EVENT = 'Engineering Career Fair';

/**
 * Open the login dialog on its App password tab.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<import('@playwright/test').Locator>} the tab's panel
 */
async function openAppPasswordTab(page) {
  await openFeed(page);
  await page.locator('#account').getByRole('button', { name: 'Log in' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'App password' }).click();
  return dialog.getByRole('tabpanel', { name: 'App password' });
}

/**
 * Fill in and submit the app-password form.
 * @param {import('@playwright/test').Locator} panel
 * @param {{handle?: string, password?: string}} [credentials]
 */
async function submitAppPassword(panel, { handle = PASSWORD_ACCOUNT.handle, password = PASSWORD_ACCOUNT.appPassword } = {}) {
  await panel.getByLabel('Bluesky handle').fill(handle);
  await panel.locator('input[type=password]').fill(password);
  await panel.getByRole('button', { name: 'Log in' }).click();
}

/** Log in with the seeded account and wait for the header to show it. */
async function logIn(page) {
  await submitAppPassword(await openAppPasswordTab(page));
  await expect(page.locator('#account')).toContainText(`@${PASSWORD_ACCOUNT.handle}`);
}

test('logging in with an app password returns to the feed with the handle in the header', async ({ page, context }) => {
  const seen = await installMockPasswordPds(context);
  await logIn(page);

  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('article.card').first()).toBeVisible();
  await expect(page.locator('#account').getByRole('button', { name: 'Log out' })).toBeVisible();
  expect(seen.createSessionCalls).toBe(1);

  // Only the tokens are kept, never the app password itself.
  const saved = await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }));
  expect(saved).toContain('e2e-access-');
  expect(saved).not.toContain(PASSWORD_ACCOUNT.appPassword);
});

test('the app-password tab links to Bluesky\'s app password settings', async ({ page, context }) => {
  await installMockPasswordPds(context);
  const panel = await openAppPasswordTab(page);
  const link = panel.getByRole('link', { name: 'Open app password settings' });
  await expect(link).toHaveAttribute('href', 'https://bsky.app/settings/app-passwords');
  await expect(link).toHaveAttribute('target', '_blank');
});

test('a wrong app password shows an error and keeps the login form open', async ({ page, context }) => {
  await installMockPasswordPds(context);
  const panel = await openAppPasswordTab(page);
  await submitAppPassword(panel, { password: 'not-the-app-password' });

  await expect(panel.getByRole('alert')).toContainText("That app password didn't work");
  await expect(panel.getByLabel('Bluesky handle')).toBeVisible();
  await expect(page.locator('#account').getByRole('button', { name: 'Log in' })).toBeVisible();
});

test('an unknown handle says the handle was not found', async ({ page, context }) => {
  await installMockPasswordPds(context);
  const panel = await openAppPasswordTab(page);
  await submitAppPassword(panel, { handle: 'nobody-here.test' });

  await expect(panel.getByRole('alert')).toContainText("We couldn't find that Bluesky handle");
});

test('an unreachable PDS says so instead of a network error', async ({ page, context }) => {
  await installMockPasswordPds(context, { pdsDown: true });
  const panel = await openAppPasswordTab(page);
  await submitAppPassword(panel);

  await expect(panel.getByRole('alert')).toContainText("Couldn't reach your Bluesky server (PDS)");
});

test('a logged-in user stays logged in after a reload', async ({ page, context }) => {
  const seen = await installMockPasswordPds(context);
  await logIn(page);

  await page.reload();
  await expect(page.locator('#account')).toContainText(`@${PASSWORD_ACCOUNT.handle}`);
  expect(seen.createSessionCalls).toBe(1); // restored from the saved session, not a new login
});

test('logging out shows Log in again, and subscribing then asks to log in', async ({ page, context }) => {
  const seen = await installMockPasswordPds(context);
  await logIn(page);

  await page.locator('#account').getByRole('button', { name: 'Log out' }).click();
  const account = page.locator('#account');
  await expect(account.getByRole('button', { name: 'Log in' })).toBeVisible();
  await expect(account).not.toContainText(`@${PASSWORD_ACCOUNT.handle}`);
  await expect.poll(() => seen.deletedSessions).toBe(1);

  // Browsing still works logged out; a write (subscribing) opens the login dialog.
  await card(page, SEEDED_EVENT).getByRole('button', { name: SEEDED_EVENT }).click();
  await detailPane(page).getByRole('button', { name: 'Subscribe' }).click();
  await expect(page.getByRole('dialog')).toContainText('Log in to subscribe to this event.');
});
