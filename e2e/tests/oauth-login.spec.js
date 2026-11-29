// Story (#4): a student signs in through Bluesky's own authorization screen, so they
// never give their password to a third-party site. App-password login stays available
// as the second tab of the login dialog.
//
// The authorization server is a fake (tests/mockOAuthServer.js); the app and the OAuth
// library run for real. OAuth requires local sites to be opened at 127.0.0.1 (not
// localhost), because that is the only local address a PDS may redirect back to.
import { test, expect } from '@playwright/test';
import { fillPosition, localInput } from './helpers.js';
import { OAUTH_ACCOUNT, installMockOAuthServer } from './mockOAuthServer.js';
import { OAUTH_BASE_URL, logInWithBluesky, openLoginDialog, startBlueskyLogin } from './oauthHelpers.js';

test.use({ baseURL: OAUTH_BASE_URL });

test('approving on the authorization page returns to the feed, logged in', async ({ page, context }) => {
  const seen = await installMockOAuthServer(context);
  await logInWithBluesky(page);

  await expect(page.locator('article.card').first()).toBeVisible();
  await expect(page.locator('#account').getByRole('button', { name: 'Log out' })).toBeVisible();
  expect(seen.tokenGrants).toEqual(['authorization_code']);
});

test('denying consent returns to the site with a "Login cancelled" message', async ({ page, context }) => {
  await installMockOAuthServer(context);
  await startBlueskyLogin(page);
  await page.getByRole('button', { name: 'Deny' }).click();

  await expect(page.locator('#toasts')).toContainText('Login cancelled.');
  await expect(page.locator('#account').getByRole('button', { name: 'Log in' })).toBeVisible();
});

test('the login dialog opens on Bluesky; the app-password form is the second tab', async ({ page }) => {
  const dialog = await openLoginDialog(page);
  // "App password" names both the password field and its tab panel; target the field.
  const passwordField = dialog.locator('input[type=password]');
  await expect(dialog.getByRole('tab', { name: 'Bluesky' })).toHaveAttribute('aria-selected', 'true');
  await expect(passwordField).toBeHidden();

  await dialog.getByRole('tab', { name: 'App password' }).click();
  await expect(passwordField).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Log in with Bluesky' })).toBeHidden();
});

test('an expired access token is refreshed silently on the next action', async ({ page, context }) => {
  const seen = await installMockOAuthServer(context, { expireFirstWrite: true });
  await logInWithBluesky(page);

  // The next action is posting an event: the PDS rejects the old token, the OAuth
  // library refreshes it and retries, and the user never sees a login prompt.
  const name = `Refreshed Jam ${Date.now()}`;
  await page.getByRole('button', { name: 'New event' }).click();
  const compose = page.getByRole('dialog').filter({ has: page.getByLabel('Event name') });
  await compose.getByLabel('Event name').fill(name);
  await compose.getByLabel('Starts').fill(localInput(1));
  await compose.getByLabel('Ends').fill(localInput(3));
  await compose.getByLabel('Location name').fill('Geisel Library');
  await fillPosition(compose);
  await compose.getByRole('button', { name: 'Create event' }).click();

  await expect(page.locator('#toasts')).toContainText('Event posted.');
  expect(seen.tokenGrants).toEqual(['authorization_code', 'refresh_token']);
  expect(seen.recordWrites).toHaveLength(1);
  expect(seen.recordWrites[0]).toMatchObject({
    repo: OAUTH_ACCOUNT.did,
    collection: 'app.communitymap.event',
  });
  await expect(page.getByRole('dialog', { name: 'Log in with Bluesky' })).toBeHidden();
});
