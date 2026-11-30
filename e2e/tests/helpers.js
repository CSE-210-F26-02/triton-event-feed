/** Shared helpers for user-story specs. */

/** Card <article> for an event by name. */
export const card = (page, name) => page.locator('article.card', { hasText: name });

/** Wait until the feed has rendered at least one card. */
export async function openFeed(page) {
  await page.goto('/');
  await page.locator('article.card').first().waitFor();
}

/** ISO string `hours` from now. */
export const inHours = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();

/** A lexicon-valid event record for simulated PDS commits. */
export function eventRecord(name) {
  return {
    $type: 'app.communitymap.event',
    name,
    description: 'Indexer lifecycle test',
    startsAt: inHours(2),
    endsAt: inHours(3),
    location: { name: 'Price Center', lat: '32.88', lng: '-117.24' },
    tags: ['indexer-test'],
    createdAt: new Date().toISOString(),
  };
}

/** datetime-local value (local time, minutes precision) `hours` from now. */
export function localInput(hours) {
  const d = new Date(Date.now() + hours * 3_600_000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Fill and submit the "New event" dialog in demo mode. */
export async function createEvent(page, { name, location, tags = '', hashtag = '' }) {
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Event name').fill(name);
  await dialog.getByLabel('Starts').fill(localInput(1));
  await dialog.getByLabel('Ends').fill(localInput(3));
  await dialog.getByLabel('Location name').fill(location);
  await dialog.getByLabel('Latitude').fill('32.8797');
  await dialog.getByLabel('Longitude').fill('-117.2362');
  if (tags) await dialog.getByLabel('Tags').fill(tags);
  if (hashtag) await dialog.getByLabel(/Bluesky hashtag/).fill(hashtag);
  await dialog.getByRole('button', { name: 'Create event' }).click();
  await card(page, name).waitFor();
}

/** Simulate a Jetstream commit (what the real firehose would deliver). */
export async function commit(request, did, collection, operation, rkey, record) {
  const res = await request.post('/api/dev/records', {
    data: { did, time_us: Date.now() * 1000, kind: 'commit',
      commit: { operation, collection, rkey, cid: `cid-${Date.now()}`, record } },
  });
  if (!res.ok()) throw new Error(`commit failed: ${res.status()}`);
}

/** Read the demo DID the browser is posting as. */
export const demoDid = (page) => page.evaluate(() => localStorage.getItem('cm:demo-did'));
