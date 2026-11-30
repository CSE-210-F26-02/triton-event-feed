// Story (Last-minute Larry): he moves his party to a new spot; subscribed attendees hear about it fast.
import { test, expect } from '@playwright/test';
import { card, createEvent, localInput, openFeed } from './helpers.js';

test('attendee gets a live notice when Larry changes the location', async ({ browser }) => {
  const larry = await (await browser.newContext()).newPage();
  const attendee = await (await browser.newContext()).newPage();
  const name = `Larry's Picnic ${Date.now()}`;

  await openFeed(larry);
  await createEvent(larry, { name, location: 'Mission Bay Park', tags: 'social, food' });

  await openFeed(attendee);
  await attendee.getByPlaceholder('Search events').fill(name);
  await card(attendee, name).getByRole('button', { name: 'Subscribe' }).click();
  await expect(card(attendee, name).getByRole('button', { name: 'Subscribed' })).toBeVisible();

  // Larry edits the event: the tables were taken, moving to Kellogg Park.
  await larry.getByRole('button', { name }).click();
  await larry.getByRole('dialog').getByRole('button', { name: 'Edit' }).click();
  const form = larry.getByRole('dialog').filter({ has: larry.getByLabel('Location name') });
  await form.getByLabel('Location name').fill('Kellogg Park');
  await form.getByRole('button', { name: 'Save changes' }).click();

  await expect(attendee.locator('#toasts')).toContainText('Kellogg Park', { timeout: 10_000 });

  // The feed reflects the change after a refresh, flagged as updated.
  await attendee.reload();
  await attendee.getByPlaceholder('Search events').fill(name);
  await expect(card(attendee, name)).toContainText('Kellogg Park');
  await expect(card(attendee, name).getByText('Updated')).toBeVisible();
});

test('host edits the event time and location shown in details, feed, and map', async ({
  page,
}) => {
  const name = `Larry's Move ${Date.now()}`;
  await openFeed(page);
  await createEvent(page, {
    name,
    location: 'Mission Bay Park',
    coordinates: { lat: 32.776, lng: -117.233 },
  });

  await card(page, name).getByRole('button', { name }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Edit' }).click();
  const dialog = page.getByRole('dialog');
  const form = dialog.filter({ has: page.getByLabel('Location name') });
  const startsAt = localInput(5);
  const expectedStart = new Date(startsAt).toISOString().replace('.000Z', 'Z');
  await form.getByLabel('Location name').fill('Kellogg Park');
  await form.getByLabel('Starts').fill(startsAt);
  await form.getByLabel('Ends').fill(localInput(7));
  await form.getByLabel('Latitude (optional)').fill('32.87');
  await form.getByLabel('Longitude (optional)').fill('-117.24');
  await form.getByRole('button', { name: 'Save changes' }).click();

  const updatedCard = card(page, name);
  await expect(updatedCard).toContainText('Kellogg Park', { timeout: 10_000 });
  await expect(updatedCard.locator('time')).toHaveAttribute(
    'datetime',
    expectedStart,
  );
  await updatedCard.getByRole('button', { name }).click();
  const detail = page.getByRole('dialog');
  await expect(detail).toContainText('Kellogg Park');
  await expect(detail.getByText('Updated')).toBeVisible();
  await expect(detail.locator('time').first()).toHaveAttribute(
    'datetime',
    expectedStart,
  );
  const updatedTime = await detail.locator('time').first().textContent();
  await expect(
    detail.getByRole('link', { name: 'Kellogg Park' }),
  ).toHaveAttribute('href', /mlat=32\.87&mlon=-117\.24/);

  await detail.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('tab', { name: 'Map' }).click();
  const marker = page.locator(`.leaflet-marker-icon[title="${name}"]`);
  await expect(marker).toBeVisible({ timeout: 10_000 });
  await marker.click();
  const popup = page.locator('.leaflet-popup-content');
  await expect(popup).toContainText('Kellogg Park');
  await expect(popup).toContainText(updatedTime);
});

test('another account cannot edit or delete the host event', async ({
  browser,
}) => {
  const host = await (await browser.newContext()).newPage();
  const attendee = await (await browser.newContext()).newPage();
  const name = `Larry's Private Actions ${Date.now()}`;

  await openFeed(host);
  await createEvent(host, { name, location: 'Mission Bay Park' });
  await openFeed(attendee);
  await attendee.getByPlaceholder('Search events').fill(name);
  await card(attendee, name).getByRole('button', { name }).click();

  const detail = attendee.getByRole('dialog');
  await expect(detail.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Delete' })).toHaveCount(0);
});

test('host confirms deletion and the event disappears from feed and map', async ({
  page,
}) => {
  const name = `Larry's Cancelled Event ${Date.now()}`;
  await openFeed(page);
  await createEvent(page, {
    name,
    location: 'Mission Bay Park',
    coordinates: { lat: 32.776, lng: -117.233 },
  });
  await page.getByPlaceholder('Search events').fill(name);
  await page.getByRole('tab', { name: 'Map' }).click();
  const marker = page.locator(`.leaflet-marker-icon[title="${name}"]`);
  await expect(marker).toBeVisible({ timeout: 10_000 });
  await marker.click();
  await page
    .locator('.leaflet-popup-content')
    .getByRole('button', { name: 'Details' })
    .click();
  const detail = page.getByRole('dialog');
  await detail.getByRole('button', { name: 'Delete' }).click();
  await detail.getByRole('button', { name: 'Confirm delete' }).click();

  await expect(marker).toHaveCount(0);
  await page.getByRole('tab', { name: 'List' }).click();
  await expect(card(page, name)).toHaveCount(0);
});

test('host can cancel deletion without removing the event', async ({
  page,
}) => {
  const name = `Larry's Kept Event ${Date.now()}`;
  await openFeed(page);
  await createEvent(page, { name, location: 'Mission Bay Park' });
  await card(page, name).getByRole('button', { name }).click();
  const detail = page.getByRole('dialog');
  await detail.getByRole('button', { name: 'Delete' }).click();
  await detail.getByRole('button', { name: 'Confirm delete' }).waitFor();
  await detail.getByRole('button', { name: 'Cancel' }).click();

  await expect(card(page, name)).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Edit' })).toBeVisible();
});
