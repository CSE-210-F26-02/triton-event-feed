// Story (event indexer, #5): an event written to a host's account (their PDS) reaches
// the feed through the indexer, and later edits and deletes follow it there. Commits
// are simulated through /api/dev/records, as Jetstream would deliver them.
import { test, expect } from "@playwright/test";
import {
  EVENT_COLLECTION,
  card,
  commit,
  eventRecord,
  openFeed,
} from "./helpers.js";

/** The simulated host account the test events belong to. */
const HOST_DID = "did:plc:indexer-e2e";
/** How long to wait for the indexed event to show up in (or leave) the feed. */
const FEED_TIMEOUT_MS = 10_000;

/**
 * Commit an event as the simulated host, reload, and wait for its card in the feed.
 * @param {import('@playwright/test').Page} page - the open feed
 * @param {import('@playwright/test').APIRequestContext} request - for the dev commit
 * @param {{operation: 'create'|'update', recordKey: string, name: string}} change -
 *   what to commit: the operation, the record key and the event's name
 * @returns {Promise<void>} - resolves once the card is visible
 */
async function commitAndExpectCard(
  page,
  request,
  { operation, recordKey, name },
) {
  await commit(
    request,
    HOST_DID,
    EVENT_COLLECTION,
    operation,
    recordKey,
    eventRecord(name),
  );
  await page.reload();
  await expect(card(page, name)).toBeVisible({ timeout: FEED_TIMEOUT_MS });
}

test("a simulated PDS event commit appears in the feed", async ({
  page,
  request,
}) => {
  const name = `Indexer create ${Date.now()}`;
  await openFeed(page);
  await commitAndExpectCard(page, request, {
    operation: "create",
    recordKey: `create${Date.now()}`,
    name,
  });
});

test("an updated simulated PDS commit changes the feed after reload", async ({
  page,
  request,
}) => {
  const name = `Indexer update ${Date.now()}`;
  const recordKey = `update${Date.now()}`;
  await openFeed(page);
  await commitAndExpectCard(page, request, {
    operation: "create",
    recordKey,
    name,
  });
  await commitAndExpectCard(page, request, {
    operation: "update",
    recordKey,
    name: `${name} revised`,
  });
});

test("a deleted simulated PDS commit removes the event from the feed", async ({
  page,
  request,
}) => {
  const name = `Indexer delete ${Date.now()}`;
  const recordKey = `delete${Date.now()}`;
  await openFeed(page);
  await commitAndExpectCard(page, request, {
    operation: "create",
    recordKey,
    name,
  });

  await commit(request, HOST_DID, EVENT_COLLECTION, "delete", recordKey);
  await page.reload();
  await expect(card(page, name)).toHaveCount(0, { timeout: FEED_TIMEOUT_MS });
});
