import { test, expect } from '@playwright/test';
import { card, commit, eventRecord, openFeed } from './helpers.js';

const DID = 'did:plc:indexer-e2e';
const COLLECTION = 'app.communitymap.event';

test('a simulated PDS event commit appears in the feed', async ({ page, request }) => {
  const name = `Indexer create ${Date.now()}`;
  await openFeed(page);
  await commit(request, DID, COLLECTION, 'create', `create${Date.now()}`, eventRecord(name));
  await page.reload();
  await expect(card(page, name)).toBeVisible({ timeout: 10_000 });
});

test('an updated simulated PDS commit changes the feed after reload', async ({ page, request }) => {
  const name = `Indexer update ${Date.now()}`;
  const rkey = `update${Date.now()}`;
  await openFeed(page);
  await commit(request, DID, COLLECTION, 'create', rkey, eventRecord(name));
  await page.reload();
  await expect(card(page, name)).toBeVisible({ timeout: 10_000 });

  await commit(request, DID, COLLECTION, 'update', rkey, eventRecord(`${name} revised`));
  await page.reload();
  await expect(card(page, `${name} revised`)).toBeVisible({ timeout: 10_000 });
});

test('a deleted simulated PDS commit removes the event from the feed', async ({ page, request }) => {
  const name = `Indexer delete ${Date.now()}`;
  const rkey = `delete${Date.now()}`;
  await openFeed(page);
  await commit(request, DID, COLLECTION, 'create', rkey, eventRecord(name));
  await page.reload();
  await expect(card(page, name)).toBeVisible({ timeout: 10_000 });

  await commit(request, DID, COLLECTION, 'delete', rkey);
  await page.reload();
  await expect(card(page, name)).toHaveCount(0, { timeout: 10_000 });
});
