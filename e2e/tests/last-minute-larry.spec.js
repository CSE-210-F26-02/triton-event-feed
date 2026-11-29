// Story (Last-minute Larry): he moves his party to a new spot; subscribed attendees hear about it fast.
import { test, expect } from '@playwright/test';
import { card, createEvent, detailPane, openFeed } from './helpers.js';
import { OAUTH_ACCOUNT } from './mockOAuthServer.js';
import { loggedInStudent, subscribeAndIndex } from './subscriber.js';

test('Larry moves his event and the feed shows the new place, flagged as updated', async ({ browser }) => {
  const larry = await (await browser.newContext()).newPage();
  const attendee = await (await browser.newContext()).newPage();
  const name = `Larry's Picnic ${Date.now()}`;

  await openFeed(larry);
  await createEvent(larry, { name, location: 'Mission Bay Park', tags: 'social, food' });

  // createEvent leaves Larry on his new event's detail pane (#8), where he can edit it.
  await expect(detailPane(larry).getByRole('heading', { name })).toBeVisible();
  await detailPane(larry).getByRole('button', { name: 'Edit' }).click();
  const form = larry.getByRole('dialog').filter({ has: larry.getByLabel('Location name') });
  await form.getByLabel('Location name').fill('Kellogg Park');
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(larry.locator('#toasts')).toContainText('Event saved.');

  // An attendee loading the feed sees the change, flagged as updated.
  await openFeed(attendee);
  await attendee.getByPlaceholder('Search events').fill(name);
  await expect(card(attendee, name)).toContainText('Kellogg Park');
  await expect(card(attendee, name).getByText('Updated')).toBeVisible();
});

// The attendee subscribes with their own Bluesky account (#19): the subscription is a
// record in their account, and the backend notifies their account (its DID).
test('a subscribed attendee gets a live notice when Larry changes the location', async ({ browser, request }) => {
  const larry = await (await browser.newContext()).newPage();
  const name = `Larry's Bonfire ${Date.now()}`;
  await openFeed(larry);
  await createEvent(larry, { name, location: 'La Jolla Shores' });

  const attendee = await loggedInStudent(browser);
  await subscribeAndIndex(attendee, request, name);

  await detailPane(larry).getByRole('button', { name: 'Edit' }).click();
  const form = larry.getByRole('dialog').filter({ has: larry.getByLabel('Location name') });
  await form.getByLabel('Location name').fill("Black's Beach");
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(larry.locator('#toasts')).toContainText('Event saved.');

  await expect(attendee.page.locator('#toasts')).toContainText("Location changed: La Jolla Shores → Black's Beach");
});

test("nobody but the attendee can read the attendee's notifications", async ({ request }) => {
  const asAttendee = { subscriberId: OAUTH_ACCOUNT.did };
  // No proof at all, a made-up token, and the stream without a ticket are all refused.
  expect((await request.get('/api/notifications', { params: asAttendee })).status()).toBe(401);
  const forged = await request.get('/api/notifications', {
    params: asAttendee,
    headers: { Authorization: 'Bearer forged.token.value' },
  });
  expect(forged.status()).toBe(401);
  const stream = await request.get('/api/notifications/stream', { params: { ...asAttendee, ticket: 'guess' } });
  expect(stream.status()).toBe(401);
});
