// Interop of #8 (publish an event to the host's PDS, shown at once) with #14 (event
// detail pane) and #19 (subscriptions saved in the user's own account).
//
// These stories use the app's `?mock` mode: an in-browser fake of a Bluesky account
// server (PDS) plus mock /api/* data, so a real login and a real write to "the host's
// account" happen without a Bluesky account. The mock AppView never indexes new
// events, which is exactly the "posted but not indexed yet" moment #8 handles.
import { test, expect } from '@playwright/test';
import { detailPane, localInput } from './helpers.js';

/** Log in through the header's login dialog (the fake PDS accepts any password). */
async function logIn(page, handle) {
  await page.getByRole('button', { name: 'Log in' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Bluesky handle').fill(handle);
  await dialog.getByLabel('App password').fill('any-app-password');
  await dialog.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'New event' })).toBeVisible();
}

/** Fill and submit the compose dialog, then wait for it to close. */
async function publishEvent(page, name) {
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Event name').fill(name);
  await dialog.getByLabel('Starts').fill(localInput(1));
  await dialog.getByLabel('Ends').fill(localInput(3));
  await dialog.getByLabel('Location name').fill('Geisel Library');
  await dialog.getByRole('button', { name: 'Create event' }).click();
  await expect(dialog).toBeHidden();
}

test('a host publishes an event and sees it at once, before it is indexed (#8 × #14)', async ({ page }) => {
  const name = `Pending Jam ${Date.now()}`;
  await page.goto('/?mock');
  await logIn(page, 'host.test');
  await publishEvent(page, name);

  await expect(page.locator('#toasts')).toContainText('Event posted.');
  await expect(page).toHaveURL(/#\/event\/did:plc:mock-host-test\//);
  const pane = detailPane(page);
  await expect(pane.getByRole('heading', { name })).toBeVisible();
  await expect(pane).toContainText('It can take a few seconds to appear');
  await expect(pane).not.toContainText('Event not found');
  await expect(page.locator('#list')).toContainText(name);
});

test('the host can subscribe to the event they just published (#8 × #19)', async ({ page }) => {
  const name = `Subscribable Jam ${Date.now()}`;
  await page.goto('/?mock');
  await logIn(page, 'host.test');
  await publishEvent(page, name);

  const pane = detailPane(page);
  await pane.getByRole('button', { name: 'Subscribe' }).click();
  await expect(pane.getByRole('button', { name: 'Subscribed ✓' })).toBeVisible();

  // The subscription is a record in the host's (fake) account, not a server row.
  const savedSubscriptions = await page.evaluate(() => localStorage.getItem('cm:mock-pds'));
  expect(savedSubscriptions).toContain('app.communitymap.subscription');
});

test('a demo-mode post opens its detail pane and is listed (#8, real backend)', async ({ page }) => {
  const name = `Demo Post ${Date.now()}`;
  await page.goto('/');
  await page.locator('article.card').first().waitFor();
  await publishEvent(page, name);

  await expect(page.locator('#toasts')).toContainText('Event posted.');
  await expect(detailPane(page).getByRole('heading', { name })).toBeVisible();
  await expect(page.locator('#list')).toContainText(name);
});
