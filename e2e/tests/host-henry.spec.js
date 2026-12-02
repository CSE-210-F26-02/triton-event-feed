// Story (Host Henry): he announces on Bluesky and the event listing stays in sync automatically.
import { test, expect } from "@playwright/test";
import {
  card,
  commit,
  createEvent,
  demoDid,
  detailPane,
  openFeed,
} from "./helpers.js";
import { loggedInStudent, subscribeAndIndex } from "./subscriber.js";

test("Henry's Bluesky post with the event hashtag appears as an update", async ({
  page,
  browser,
  request,
}) => {
  const name = `Henry's Hack Night ${Date.now()}`;
  const hashtag = `hack${Date.now()}`;

  await openFeed(page);
  await createEvent(page, {
    name,
    location: "CSE Building",
    tags: "tech",
    hashtag,
  });
  const did = await demoDid(page);
  expect(did).toMatch(/^did:plc:demo-/);

  // Henry posts on Bluesky (delivered via the firehose; simulated here).
  const text = `Pizza just arrived, come by room 1202! #${hashtag}`;
  await commit(
    request,
    did,
    "app.bsky.feed.post",
    "create",
    `post${Date.now()}`,
    {
      $type: "app.bsky.feed.post",
      text,
      createdAt: new Date().toISOString(),
    },
  );

  // A student opening the event sees the post as an announcement.
  const student = await (await browser.newContext()).newPage();
  await openFeed(student);
  await student.getByPlaceholder("Search events").fill(name);
  await card(student, name).getByRole("button", { name }).click();
  await expect(detailPane(student).getByText(text)).toBeVisible();
});

// The student subscribes with their own Bluesky account (#19): the subscription is a
// record in their account, and the backend notifies their account (its DID).
test("a subscribed student gets a live toast for Henry's announcement", async ({
  page,
  browser,
  request,
}) => {
  const name = `Henry's Robot Demo ${Date.now()}`;
  const hashtag = `robots${Date.now()}`;
  await openFeed(page);
  await createEvent(page, { name, location: "Atkinson Hall", hashtag });
  const henryDid = await demoDid(page);

  const student = await loggedInStudent(browser);
  await subscribeAndIndex(student, request, name);

  const text = `The robots are warmed up, doors open now! #${hashtag}`;
  await commit(
    request,
    henryDid,
    "app.bsky.feed.post",
    "create",
    `post${Date.now()}`,
    {
      $type: "app.bsky.feed.post",
      text,
      createdAt: new Date().toISOString(),
    },
  );
  await expect(student.page.locator("#toasts")).toContainText(text);
});

test("posts from someone else using Henry's hashtag are ignored", async ({
  page,
  request,
}) => {
  const name = `Henry's Board Games ${Date.now()}`;
  const hashtag = `games${Date.now()}`;
  await openFeed(page);
  await createEvent(page, { name, location: "Price Center", hashtag });

  await commit(
    request,
    "did:plc:stranger",
    "app.bsky.feed.post",
    "create",
    "p1",
    {
      text: `Event cancelled lol #${hashtag}`,
      createdAt: new Date().toISOString(),
    },
  );

  // createEvent leaves Henry on his new event's detail pane (#8); reopen it from the
  // feed so the pane reloads with the latest announcements.
  await page.reload();
  await page.getByPlaceholder("Search events").fill(name);
  await card(page, name).getByRole("button", { name }).click();
  await expect(
    detailPane(page).getByText("No announcements yet."),
  ).toBeVisible();
});
