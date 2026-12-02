// Security: only the scripts we choose may run on the page.
//
// The built page carries a Content-Security-Policy (frontend/build/
// contentSecurityPolicyBuild.js) and the backend adds frame-ancestors and nosniff
// (backend/utils/security_headers.py). The map library comes from a CDN with an
// integrity hash (frontend/src/subresourceIntegrity.js), so a tampered copy never runs.
// These stories use the app the way people do and check the browser refused nothing,
// then check that a tampered library really is refused.
import { test, expect } from "@playwright/test";
import { card, detailPane, openFeed } from "./helpers.js";
import { installMockOAuthServer } from "./mockOAuthServer.js";
import { OAUTH_BASE_URL, logInWithBluesky } from "./oauthHelpers.js";

/** The Leaflet script the app loads (frontend/.env.example, VITE_LEAFLET_JS_URL). */
const LEAFLET_SCRIPT_URL = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";

/**
 * Record every Content-Security-Policy violation the page reports, from its first line.
 * @param {import('@playwright/test').Page} page - the page to watch
 * @returns {Promise<void>} - resolves once the recorder is installed
 */
async function recordPolicyViolations(page) {
  await page.addInitScript(() => {
    window.__policyViolations = [];
    document.addEventListener("securitypolicyviolation", (violation) => {
      window.__policyViolations.push(
        `${violation.effectiveDirective} blocked ${violation.blockedURI || "inline"}`,
      );
    });
  });
}

/** Every violation recorded so far on the current page. */
const policyViolations = (page) =>
  page.evaluate(() => window.__policyViolations);

test("the page carries its security policy and headers", async ({ page }) => {
  const response = await page.goto("/");
  expect(response.headers()["content-security-policy"]).toBe(
    "frame-ancestors 'none'",
  );
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  const policy = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute("content");
  expect(policy).toContain(
    "script-src 'self' https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
  );
  expect(policy).toContain("object-src 'none'");
  expect(policy).not.toContain("unsafe-inline");
});

test("using the app breaks no rule of the policy (feed, map, event, forms)", async ({
  page,
}) => {
  await recordPolicyViolations(page);
  await openFeed(page);
  // The map: Leaflet's script and stylesheet (with their integrity), its images, tiles.
  await expect(page.locator("#map .leaflet-container")).toBeVisible();
  await expect(
    page.locator("#map img.leaflet-tile-loaded").first(),
  ).toBeVisible();

  const firstCard = page.locator("article.card").first();
  const eventName = await firstCard
    .locator("h3, .card__title")
    .first()
    .innerText();
  await card(page, eventName).getByRole("button", { name: eventName }).click();
  await expect(detailPane(page).locator("#detail-title")).toHaveText(eventName);

  await page.getByRole("button", { name: "Create event" }).click();
  await page.getByRole("dialog", { name: "Create event" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Log in" }).click();
  await page.getByRole("dialog").waitFor();

  expect(await policyViolations(page)).toEqual([]);
});

test("demo mode, a login and a subscription break no rule of the policy", async ({
  page,
}) => {
  await recordPolicyViolations(page);
  await page.goto("/?mock");
  await page.locator("article.card").first().waitFor();
  await page.getByRole("button", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "App password" }).click();
  const passwordPanel = dialog.getByRole("tabpanel", { name: "App password" });
  await passwordPanel.getByLabel("Bluesky handle").fill("student.test");
  await passwordPanel.locator("input[type=password]").fill("any-app-password");
  await passwordPanel.getByRole("button", { name: "Log in" }).click();
  await page.getByRole("button", { name: "Log out" }).waitFor();
  await page
    .locator("article.card")
    .getByRole("button", { name: "Subscribe" })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "Subscribed ✓" }).first(),
  ).toBeVisible();

  expect(await policyViolations(page)).toEqual([]);
});

test("a Bluesky (OAuth) login breaks no rule of the policy", async ({
  browser,
}) => {
  // The OAuth library runs for real here (with a fake authorization server).
  const context = await browser.newContext({ baseURL: OAUTH_BASE_URL });
  await installMockOAuthServer(context);
  const page = await context.newPage();
  await recordPolicyViolations(page);
  await logInWithBluesky(page);
  await expect(
    page.locator("#account").getByRole("button", { name: "Log out" }),
  ).toBeVisible();
  expect(await policyViolations(page)).toEqual([]);
  await context.close();
});

test("a tampered copy of the map library is refused, and the list still works", async ({
  page,
}) => {
  let servedTamperedCopy = false;
  await page.route(LEAFLET_SCRIPT_URL, async (route) => {
    const genuine = await route.fetch();
    servedTamperedCopy = true;
    await route.fulfill({
      response: genuine,
      body: `${await genuine.text()}\nwindow.__tamperedCodeRan = true;`,
    });
  });
  await openFeed(page);
  await expect(page.locator("#map")).toContainText("The map could not load");
  expect(servedTamperedCopy).toBe(true);
  expect(await page.evaluate(() => window.__tamperedCodeRan ?? false)).toBe(
    false,
  );
  await expect(page.locator("article.card").first()).toBeVisible();
});
