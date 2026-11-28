// Story (Last-minute Larry): he moves his party to a new spot; subscribed attendees hear about it fast.
import { test, expect } from '@playwright/test';
import { card, createEvent, detailPane, openFeed } from './helpers.js';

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

// Subscriptions (#19) are now records in each attendee's own account, so subscribing
// needs a login, and the backend only learns who to notify once the indexer (#5)
// ingests app.communitymap.subscription records. Until then, the live notice part of
// this story cannot run end to end.
test.fixme('a subscribed attendee gets a live notice when Larry changes the location (needs #5)', async () => {});
