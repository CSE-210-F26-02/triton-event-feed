// Smoke test (issue #1): the app shell renders and the seeded feed loads.
// Runs on desktop and mobile, so a broken page fails CI on both viewports.
//
// E2E_FORCE_SMOKE_FAILURE=1 makes the first story fail on purpose, to check that CI
// marks the run red and uploads the Playwright trace (the CI workflow's "Force the
// smoke test to fail" option sets it; see README.md, "End-to-end tests").
import { test, expect } from "@playwright/test";
import { throttle } from "./network.js";
import { LOCAL_PDS_ENABLED, readSeed } from "./localAtproto.js";

/** Set to "1" to make the smoke test fail on purpose (see above). */
const FORCE_FAILURE = process.env.E2E_FORCE_SMOKE_FAILURE === "1";

/**
 * Checks the parts every visit needs: the title, the heading, the filter bar and a
 * loaded feed with at least one event card.
 * @param {import("@playwright/test").Page} page The page to check.
 * @returns {Promise<void>} Resolves once every part is visible.
 */
async function expectShell(page) {
  await expect(page).toHaveTitle(/Triton Event Feed/);
  await expect(
    page.getByRole("heading", { name: "Triton Event Feed", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("search", { name: "Filter events" }),
  ).toBeVisible();
  await expect(page.locator("#list")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("article.card").first()).toBeVisible();
}

test("app shell renders and the feed loads", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await expectShell(page);
  expect(errors, "uncaught errors in the page").toEqual([]);
  expect(
    FORCE_FAILURE,
    "E2E_FORCE_SMOKE_FAILURE is set: this failure is on purpose",
  ).toBe(false);
});

test("the feed shows the events seeded on the local PDS", async ({ page }) => {
  test.skip(!LOCAL_PDS_ENABLED, "the local PDS does not run here");
  const seed = await readSeed();

  await page.goto("/");
  await expectShell(page);
  for (const { record } of seed.events)
    await expect(
      page.locator("article.card", { hasText: record.name }),
    ).toBeVisible();
});

test("app shell still renders on a slow 3G connection", async ({ page }) => {
  test.slow(); // triples the timeout: every request pays ~2 s of latency
  await throttle(page);

  await page.goto("/");
  await expectShell(page);
});
