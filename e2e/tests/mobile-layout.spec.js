// Story: on a small phone every button stays inside its card or dialog. Buttons are
// flex boxes whose long text wraps onto a second line instead of spilling out, and the
// page never scrolls sideways. A row that scrolls sideways on purpose (the tag chips)
// may hold buttons beyond its edge: they are reached by scrolling that row.
//
// Uses the ?mock preview (fake API + fake account server) so the logged-in screens
// can be checked without a Bluesky account.
import { test, expect } from "@playwright/test";

/** Narrowest phones we support (Galaxy Fold folded) and a common small phone. */
const PHONE_WIDTHS = [280, 320];
const PHONE_HEIGHT = 740;

/** Everything that looks or acts like a button. */
const BUTTON_SELECTOR = "button, .button, .chip, [role=tab]";

/** Containers a button must stay inside. */
const CONTAINER_SELECTOR =
  ".filters, .card, .detail, dialog, .account, .date-picker, .site-header";

/**
 * Describe every visible button that overflows its own box, its container or the
 * screen, and whether the page scrolls sideways.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>} one line per problem (empty when the layout fits)
 */
const layoutProblems = (page) =>
  page.evaluate(
    ({ buttonSelector, containerSelector }) => {
      const problems = [];
      const scrollsSideways = (element) =>
        ["auto", "scroll"].includes(getComputedStyle(element).overflowX);
      for (const button of document.querySelectorAll(buttonSelector)) {
        const box = button.getBoundingClientRect();
        if (!box.width || !button.offsetParent) continue; // not shown
        let ancestor = button.parentElement;
        while (ancestor && !scrollsSideways(ancestor))
          ancestor = ancestor.parentElement;
        if (ancestor) {
          // Inside a sideways-scrolling row: only its own text must fit.
          if (button.scrollWidth > button.clientWidth + 1)
            problems.push(
              `"${button.textContent.trim()}": text wider than the button`,
            );
          continue;
        }
        const container = (
          button.closest(containerSelector) ?? button.parentElement
        ).getBoundingClientRect();
        const name = (
          button.textContent ||
          button.getAttribute("aria-label") ||
          ""
        )
          .trim()
          .slice(0, 30);
        if (button.scrollWidth > button.clientWidth + 1)
          problems.push(`"${name}": text wider than the button`);
        if (box.left < container.left - 1 || box.right > container.right + 1)
          problems.push(`"${name}": outside its container`);
        if (box.right > window.innerWidth + 1)
          problems.push(`"${name}": off the screen`);
      }
      if (document.documentElement.scrollWidth > window.innerWidth + 1)
        problems.push(
          `the page scrolls sideways (${document.documentElement.scrollWidth}px)`,
        );
      return problems;
    },
    { buttonSelector: BUTTON_SELECTOR, containerSelector: CONTAINER_SELECTOR },
  );

for (const width of PHONE_WIDTHS) {
  test(`every button fits on a ${width}px-wide phone`, async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width, height: PHONE_HEIGHT },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const problemsByScreen = {};
    const check = async (screen) => {
      problemsByScreen[screen] = await layoutProblems(page);
    };

    await page.goto("/?mock");
    await page.locator("article.card").first().waitFor();
    await check("feed, logged out");

    await page.getByRole("button", { name: "Log in" }).click();
    // Dialogs are loaded the first time they open, so wait for them before measuring.
    const loginDialog = page.getByRole("dialog");
    await loginDialog.waitFor();
    await check("login dialog");
    // Bluesky (OAuth) is the first tab; this check logs in on the App password tab.
    await loginDialog.getByRole("tab", { name: "App password" }).click();
    const passwordPanel = loginDialog.getByRole("tabpanel", {
      name: "App password",
    });
    await passwordPanel
      .getByLabel("Bluesky handle")
      .fill("a-rather-long-handle-name.bsky.social");
    await passwordPanel
      .locator("input[type=password]")
      .fill("any-app-password");
    await passwordPanel.getByRole("button", { name: "Log in" }).click();
    await page
      .locator("#account")
      .getByRole("button", { name: "Log out" })
      .waitFor();
    await check("feed, logged in with a long handle");

    await page
      .locator("article.card")
      .first()
      .getByRole("button")
      .first()
      .click();
    await page.getByRole("region", { name: "Event details" }).waitFor();
    await check("event detail pane");

    await page.getByRole("button", { name: "Create event" }).click();
    const composeDialog = page.getByRole("dialog", { name: "Create event" });
    await composeDialog.waitFor();
    await check("compose dialog");
    await page.keyboard.press("Escape");
    await composeDialog.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "My subscriptions" }).click();
    await check("My subscriptions");

    // Back to the feed (on phones the event list, with its date button, is hidden
    // while My subscriptions is open).
    await page.goto("/?mock");
    await page.locator("article.card").first().waitFor();
    await page.locator("#event-date-filter button").first().click();
    await check("date picker");

    await context.close();
    expect(problemsByScreen).toEqual(
      Object.fromEntries(
        Object.keys(problemsByScreen).map((screen) => [screen, []]),
      ),
    );
  });
}
