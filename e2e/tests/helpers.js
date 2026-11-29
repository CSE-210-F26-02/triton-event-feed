/** Shared helpers for user-story specs. */

/** Card <article> for an event by name. */
export const card = (page, name) => page.locator('article.card', { hasText: name });

/**
 * The event detail pane (#14). It replaced the old detail dialog: opening an event
 * routes to #/event/<host DID>/<record key> and shows the event in this region.
 */
export const detailPane = (page) => page.getByRole('region', { name: 'Event details' });

/** Wait until the feed has rendered at least one card. */
export async function openFeed(page) {
  await page.goto('/');
  await page.locator('article.card').first().waitFor();
}

/** Milliseconds in one hour. */
const ONE_HOUR_MS = 3_600_000;

/** ISO string `hours` from now. */
export const inHours = (hours) => new Date(Date.now() + hours * ONE_HOUR_MS).toISOString();

/** datetime-local value (local time, minutes precision) `hours` from now. */
export function localInput(hours) {
  const date = new Date(Date.now() + hours * ONE_HOUR_MS);
  const padToTwoDigits = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${padToTwoDigits(date.getMonth() + 1)}-${padToTwoDigits(date.getDate())}T${padToTwoDigits(date.getHours())}:${padToTwoDigits(date.getMinutes())}`;
}

/** A spot on campus (Geisel Library), for events that need a map position. */
export const CAMPUS_POSITION = Object.freeze({ lat: '32.8812', lng: '-117.2375' });

/**
 * Fill in an event's map position on the compose form: every event needs one
 * (lexicons/app/communitymap/event.json requires location.lat and .lng).
 * @param {import('@playwright/test').Locator} form - the compose dialog
 * @param {{lat: string, lng: string}} [position] - where the event is
 * @returns {Promise<void>} - resolves once both fields are filled
 */
export async function fillPosition(form, position = CAMPUS_POSITION) {
  await form.getByLabel('Latitude').fill(position.lat);
  await form.getByLabel('Longitude').fill(position.lng);
}

/** Fill and submit the "New event" dialog in demo mode. */
export async function createEvent(page, { name, location, tags = '', hashtag = '' }) {
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Event name').fill(name);
  await dialog.getByLabel('Starts').fill(localInput(1));
  await dialog.getByLabel('Ends').fill(localInput(3));
  await dialog.getByLabel('Location name').fill(location);
  await fillPosition(dialog);
  if (tags) await dialog.getByLabel('Tags').fill(tags);
  if (hashtag) await dialog.getByLabel(/Bluesky hashtag/).fill(hashtag);
  await dialog.getByRole('button', { name: 'Create event' }).click();
  await card(page, name).waitFor();
}

/** Simulate a Jetstream commit (what the real firehose would deliver). */
export async function commit(request, did, collection, operation, rkey, record) {
  const response = await request.post('/api/dev/records', {
    data: { did, time_us: Date.now() * 1000, kind: 'commit',
      commit: { operation, collection, rkey, cid: `cid-${Date.now()}`, record } },
  });
  if (!response.ok()) throw new Error(`commit failed: ${response.status()}`);
}

/** Read the demo DID the browser is posting as. */
export const demoDid = (page) => page.evaluate(() => localStorage.getItem('cm:demo-did'));
