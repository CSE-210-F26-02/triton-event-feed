// Story: a new/transfer student browses what's happening on campus and filters by interest.
import { test, expect } from "@playwright/test";
import { card, detailPane, openFeed } from "./helpers.js";

test.describe("Student discovers events", () => {
  test("feed is grouped by day, soonest first", async ({ page }) => {
    await openFeed(page);
    await expect(
      page.getByRole("heading", { name: "Today", level: 2 }),
    ).toBeVisible();
    await expect(page.locator("article.card").first()).toContainText(
      "Late Night Study Jam",
    );
  });

  test("filter by tag shows only matching events", async ({ page }) => {
    await openFeed(page);
    await page
      .getByRole("search")
      .getByRole("button", { name: "#music" })
      .click();
    const cards = page.locator("article.card");
    await expect(cards.first()).toBeVisible();
    for (const tags of await cards.locator("ul.chips").allInnerTexts()) {
      expect(tags).toContain("#music");
    }
  });

  // The group filter is applied by the backend (?group=), and in ?mock mode by the
  // in-browser stand-in (frontend/src/stubs/mockApi.js), which must filter the same way.
  // A group is a link to a group record; until group records exist (#17) its label is
  // the record's key, e.g. "acm-at-ucsd". The option's value is the record's address.
  for (const { path, group } of [
    { path: "/", group: "acm-at-ucsd" },
    { path: "/?mock", group: "rec-club" },
  ]) {
    test(`choosing a group shows only that group's events (${path})`, async ({
      page,
    }) => {
      await page.goto(path);
      await page.locator("article.card").first().waitFor();
      const cardCountBefore = await page.locator("article.card").count();
      const option = page.locator("#filter-group option", {
        hasText: `${group} (`,
      });
      await page
        .locator("#filter-group")
        .selectOption(await option.getAttribute("value"));
      const cards = page.locator("article.card");
      await expect(cards.first()).toBeVisible();
      await expect.poll(() => cards.count()).toBeLessThan(cardCountBefore);
      for (const shownGroup of await cards
        .locator(".card__group")
        .allInnerTexts()) {
        expect(shownGroup).toBe(group);
      }
      expect(await cards.locator(".card__group").count()).toBe(
        await cards.count(),
      );
    });
  }

  test("text search narrows the feed", async ({ page }) => {
    await openFeed(page);
    await page.getByPlaceholder("Search events").fill("rust");
    await expect(page.locator("article.card")).toHaveCount(1);
    await expect(card(page, "Intro to Rust Workshop")).toBeVisible();
  });

  test("opening an event shows its details", async ({ page }) => {
    await openFeed(page);
    // Search first: events other stories add can push a seeded event off the first page.
    await page
      .getByPlaceholder("Search events")
      .fill("Engineering Career Fair");
    await card(page, "Engineering Career Fair")
      .getByRole("button", { name: "Engineering Career Fair" })
      .click();
    const pane = detailPane(page);
    await expect(
      pane.getByRole("heading", { name: "Engineering Career Fair" }),
    ).toBeVisible();
    await expect(pane.getByRole("heading", { name: "Updates" })).toBeVisible();
    await expect(page).toHaveURL(/#\/event\//);
  });

  test("layout fits the screen without horizontal scrolling", async ({
    page,
  }) => {
    await openFeed(page);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
