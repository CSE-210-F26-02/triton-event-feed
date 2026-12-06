// `?mock` mode behaves like the real app: a saved change goes to the (fake) account
// server, the (fake) indexer picks it up, and the feed lists the indexed copy, so
// edits, new events and deletes stay put after the save and after a reload.
// (frontend/src/stubs/mockIndexer.js stands in for Jetstream plus the backend.)
import { expect, test } from "@playwright/test";
import {
  backToList,
  card,
  createEvent,
  detailPane,
  logInWithAppPassword,
} from "./helpers.js";

/** A sample event the logged-out demo account ("you") hosts, so it can edit it. */
const DEMO_HOSTED_EVENT = "Taco Tuesday at Price Center";
const EDITED_DESCRIPTION = "Edited in mock mode: tacos moved to 6 PM.";
/**
 * Longer than the app waits before re-reading a saved event from the indexer
 * (INDEXER_RECONCILE_DELAY_MS, 1500 ms, in frontend/src/appConnections.js): before
 * the fake indexer existed, the edit vanished when that re-read came back.
 */
const AFTER_INDEXER_RECONCILE_MS = 2500;

/**
 * Open the `?mock` feed and wait for its first card.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {Promise<void>} - resolves once the feed has rendered
 */
async function openMockFeed(page) {
  await page.goto("/?mock");
  await page.locator("article.card").first().waitFor();
}

test("an edited sample event keeps its new description after saving and after a reload", async ({
  page,
}) => {
  await openMockFeed(page);
  await card(page, DEMO_HOSTED_EVENT).getByRole("button").first().click();
  const detail = detailPane(page);
  await detail.getByRole("button", { name: "Edit" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Description").fill(EDITED_DESCRIPTION);
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator("#toasts")).toContainText("Event saved.");
  await expect(detail).toContainText(EDITED_DESCRIPTION);

  // The app re-reads the event from the indexer shortly after saving.
  // No request to wait on: the mock answers in-page, so wait out the delay.
  await page.waitForTimeout(AFTER_INDEXER_RECONCILE_MS);
  await expect(detail).toContainText(EDITED_DESCRIPTION);

  await page.reload();
  await expect(detailPane(page)).toContainText(EDITED_DESCRIPTION);
});

test("a logged-in host's new event is in the feed after a reload, and gone once deleted", async ({
  page,
}) => {
  const name = `Mock Mode Mixer ${Date.now()}`;
  await openMockFeed(page);
  await logInWithAppPassword(page, "host.test");
  await createEvent(page, { name, location: "Geisel Library" });

  // The reload reopens the new event's detail pane (its #/event/... route), read
  // back from the indexer.
  await page.reload();
  const detail = detailPane(page);
  await expect(detail).toContainText(name);
  await backToList(page);
  await expect(card(page, name)).toBeVisible();

  await card(page, name).getByRole("button", { name }).click();
  await detail.getByRole("button", { name: "Delete" }).click();
  await detail.getByRole("button", { name: "Confirm delete" }).click();
  await expect(card(page, name)).toHaveCount(0);
  await page.reload();
  await page.locator("article.card").first().waitFor();
  await expect(card(page, name)).toHaveCount(0);
});
