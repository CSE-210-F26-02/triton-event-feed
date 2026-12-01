// Smoke test (issue #1): the app shell renders and the seeded feed loads.
// Runs on desktop and mobile, so a broken page fails CI on both viewports.
import { test, expect } from '@playwright/test';
import { throttle } from './network.js';

async function expectShell(page) {
  await expect(page).toHaveTitle(/Triton Event Feed/);
  await expect(page.getByRole('heading', { name: 'Triton Event Feed', level: 1 })).toBeVisible();
  await expect(page.getByRole('search', { name: 'Filter events' })).toBeVisible();
  await expect(page.locator('#list')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('article.card').first()).toBeVisible();
}

test('app shell renders and the feed loads', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto('/');
  await expectShell(page);
  expect(errors, 'uncaught errors in the page').toEqual([]);
});

test('app shell still renders on a slow 3G connection', async ({ page }) => {
  test.slow(); // triples the timeout: every request pays ~2 s of latency
  await throttle(page);

  await page.goto('/');
  await expectShell(page);
});
