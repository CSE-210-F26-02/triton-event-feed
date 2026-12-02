// Story: a new/transfer student browses what's happening on campus and filters by interest.
import { test, expect } from '@playwright/test';
import { card, openFeed } from './helpers.js';

test.describe('Student discovers events', () => {
  test('feed is grouped by day, soonest first', async ({ page }) => {
    await openFeed(page);
    await expect(page.getByRole('heading', { name: 'Today', level: 2 })).toBeVisible();
    await expect(page.locator('article.card').first()).toContainText('Late Night Study Jam');
  });

  test('filter by tag shows only matching events', async ({ page }) => {
    await openFeed(page);
    await page.getByRole('search').getByRole('button', { name: '#music' }).click();
    const cards = page.locator('article.card');
    await expect(cards.first()).toBeVisible();
    for (const tags of await cards.locator('ul.chips').allInnerTexts()) {
      expect(tags).toContain('#music');
    }
  });

  test('text search narrows the feed', async ({ page }) => {
    await openFeed(page);
    await page.getByPlaceholder('Search events').fill('rust');
    await expect(page.locator('article.card')).toHaveCount(1);
    await expect(card(page, 'Intro to Rust Workshop')).toBeVisible();
  });

  test('opening an event shows its details inline', async ({ page }) => {
    await openFeed(page);
    await card(page, 'Engineering Career Fair').locator('.card__time').click();
    const detail = page.locator('#panel-list').getByRole('region', { name: 'Event details' });
    await expect(detail.getByRole('heading', { name: 'Engineering Career Fair' })).toBeVisible();
    await expect(detail.getByText('Starts:', { exact: true })).toBeVisible();
    await expect(detail.getByText('Ends:', { exact: true })).toBeVisible();
    await expect(detail.getByText('Location:', { exact: true })).toBeVisible();
    await expect(detail.getByText('Updates')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Map', exact: true })).toBeVisible();
  });

  test('Back keeps the selected event in the same place in the list', async ({ page }) => {
    await openFeed(page);
    const list = page.locator('#list');
    const selectedCard = list.locator('article.card').nth(3);
    const title = selectedCard.locator('.card__title button');
    await title.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const cardPosition = () => selectedCard.evaluate((element) => {
      const container = element.closest('#list');
      return {
        scroll: container.scrollTop,
        offset: element.getBoundingClientRect().top - container.getBoundingClientRect().top,
      };
    });
    const before = await cardPosition();
    expect(before.scroll).toBeGreaterThan(0);
    await title.click();
    await expect(list).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Events', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(title).toBeFocused();
    const after = await cardPosition();
    expect(after.offset).toBeCloseTo(before.offset, 0);
    expect(after.scroll).toBe(before.scroll);
  });

  test('layout fits the screen without horizontal scrolling', async ({ page }) => {
    await openFeed(page);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
