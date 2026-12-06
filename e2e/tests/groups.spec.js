// Groups (#17): a host creates a group (such as a campus club), adds an event to it,
// and visitors open the group's page from the event to see its upcoming events.
//
// The first stories run against the real backend in demo mode (records are posted to
// the dev route, as Jetstream would deliver them); the last one uses the app's `?mock`
// mode, where a logged-in host writes to the in-browser fake PDS.
import { expect, test } from "@playwright/test";
import {
  card,
  detailPane,
  fillPosition,
  localInput,
  logInWithAppPassword,
  openFeed,
} from "./helpers.js";

/** A sample group from backend/seed.py and the event that belongs to it. */
const SEEDED_GROUP = "ACM at UCSD";
const SEEDED_GROUP_EVENT = "Intro to Rust Workshop";

/**
 * A name no other test run uses, so parallel runs against one backend do not collide.
 * @param {string} prefix - what the name starts with
 * @returns {string} - the unique name
 */
const uniqueName = (prefix) => `${prefix} ${Date.now()}`;

/**
 * The group page region (#17): it replaces the map while a group is open.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {import('@playwright/test').Locator} - the group page region
 */
const groupPane = (page) => page.getByRole("region", { name: "Group" });

/**
 * Create a group with the header's "New group" form; leaves the page on its page.
 * @param {import('@playwright/test').Page} page - the open app
 * @param {string} name - the group's name
 * @returns {Promise<void>} - resolves once the group's page shows its name
 */
async function createGroup(page, name) {
  await page.getByRole("button", { name: "New group" }).click();
  const dialog = page.getByRole("dialog", { name: "New group" });
  await dialog.getByLabel("Group name").fill(name);
  await dialog.getByLabel("Description (optional)").fill("Weekly hikes.");
  await dialog.getByRole("button", { name: "Create group" }).click();
  await expect(groupPane(page).getByRole("heading", { level: 2 })).toHaveText(
    name,
  );
}

/**
 * Create an event in one of the user's groups with the "Create event" form.
 * @param {import('@playwright/test').Page} page - the open app
 * @param {{name: string, groupName: string}} event - the event's and group's names
 * @returns {Promise<void>} - resolves once the saved event's details are open (they
 *   show in the list's place, #13)
 */
async function createEventInGroup(page, { name, groupName }) {
  await page.getByRole("button", { name: "Create event", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create event" });
  await dialog.getByLabel("Event name").fill(name);
  await dialog.getByLabel("Starts").fill(localInput(1));
  await dialog.getByLabel("Ends").fill(localInput(3));
  await dialog.getByLabel("Location name").fill("Torrey Pines");
  await fillPosition(dialog);
  const groupChoice = dialog.getByLabel("Group (optional)");
  // The user's groups load once the form is open.
  await expect(
    groupChoice.getByRole("option", { name: groupName }),
  ).toHaveCount(1);
  await groupChoice.selectOption({ label: groupName });
  await dialog
    .getByRole("button", { name: "Create event", exact: true })
    .click();
  await detailPane(page).getByRole("heading", { name }).waitFor();
}

test.describe("groups", () => {
  test("an event's group name opens the group's page, and All events returns", async ({
    page,
  }) => {
    await openFeed(page);
    await card(page, SEEDED_GROUP_EVENT)
      .getByRole("button", { name: SEEDED_GROUP })
      .click();
    await expect(page).toHaveURL(/#\/group\/did:/);
    const pane = groupPane(page);
    await expect(pane.getByRole("heading", { level: 2 })).toHaveText(
      SEEDED_GROUP,
    );
    await expect(pane.getByText(/^Created by /)).toBeVisible();
    await expect(card(pane, SEEDED_GROUP_EVENT)).toBeVisible();
    await pane.getByRole("button", { name: "← All events" }).click();
    await expect(pane).toBeHidden();
    await expect(page.locator("#map")).toBeVisible();
  });

  test("a host creates a group, adds an event to it, and the group lists it", async ({
    page,
  }) => {
    const groupName = uniqueName("Hiking Club");
    const eventName = uniqueName("Sunset Hike");
    await openFeed(page);
    await createGroup(page, groupName);
    await createEventInGroup(page, { name: eventName, groupName });
    const groupLink = detailPane(page).getByRole("button", { name: groupName });
    await groupLink.click();
    await expect(card(groupPane(page), eventName)).toBeVisible();
  });

  test("a group link that leads nowhere says the group was not found", async ({
    page,
  }) => {
    await page.goto("/#/group/did:plc:nobody/nothing");
    await expect(groupPane(page).getByRole("heading", { level: 2 })).toHaveText(
      "Group not found.",
    );
  });

  test("in ?mock mode a logged-in host's group is saved in their account", async ({
    page,
  }) => {
    const groupName = uniqueName("Chess Club");
    await page.goto("/?mock");
    await logInWithAppPassword(page, "host.test");
    await createGroup(page, groupName);
    await createEventInGroup(page, {
      name: uniqueName("Blitz Night"),
      groupName,
    });
  });
});
