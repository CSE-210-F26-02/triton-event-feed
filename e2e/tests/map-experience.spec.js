import { createRequire } from 'node:module';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const assetPaths = {
  'leaflet.js': require.resolve('leaflet/dist/leaflet.js'),
  'leaflet.css': require.resolve('leaflet/dist/leaflet.css'),
};

const now = new Date('2026-11-30T18:00:00Z'); // Monday in Pacific time
const today = Array.from({ length: 7 }, (_, i) =>
  makeEvent(
    `Workshop ${i + 1}`,
    new Date(+now + (i + 1) * 3_600_000),
    32.8812,
    -117.2371 + i * 0.0003,
  ),
);
const tomorrow = [
  makeEvent('Tuesday Book Club', '2026-12-01T20:00:00Z', 32.879, -117.234),
  makeEvent('Tuesday Film Night', '2026-12-02T02:00:00Z', 32.877, -117.232),
];
const friday = makeEvent(
  'Friday Beach Cleanup',
  '2026-12-04T20:00:00Z',
  32.8704,
  -117.2501,
);
const upcoming = [...today, ...tomorrow, friday];

function makeEvent(name, start, lat, lng) {
  const startsAt = new Date(start);
  return {
    uri: `at://did:plc:test/app.communitymap.event/${name.toLowerCase().replaceAll(' ', '-')}`,
    name,
    startsAt: startsAt.toISOString(),
    endsAt: new Date(+startsAt + 7_200_000).toISOString(),
    description: `What to expect at ${name}.`,
    group: 'Campus Activities',
    location: { name: 'UC San Diego', lat: String(lat), lng: String(lng) },
    tags: ['social'],
    status: 'upcoming',
    updates: [],
  };
}

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: now });
  // Use the production Leaflet version and local tiles so the UI tests work offline.
  await page.route(
    'https://unpkg.com/leaflet@*/dist/leaflet.*',
    async (route) => {
      const filename = new URL(route.request().url()).pathname
        .split('/')
        .at(-1);
      await route.fulfill({ path: assetPaths[filename] });
    },
  );
  await page.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#dfebea"/></svg>',
    }),
  );
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/events') {
      const before = url.searchParams.get('before');
      const after = url.searchParams.get('after');
      const events = upcoming.filter(
        (event) =>
          (!before || Date.parse(event.startsAt) < Date.parse(before)) &&
          (!after || Date.parse(event.endsAt) >= Date.parse(after)),
      );
      return route.fulfill({ json: { events, cursor: null } });
    }
    if (url.pathname === '/api/event') {
      const event = upcoming.find(
        ({ uri }) => uri === url.searchParams.get('uri'),
      );
      return event
        ? route.fulfill({ json: event })
        : route.fulfill({ status: 404, json: { detail: 'event not found' } });
    }
    if (url.pathname === '/api/config')
      return route.fulfill({ json: { devMode: false } });
    return route.fulfill({ json: [] });
  });
  await page.goto('/');
  await expect(page.locator('.event-map-pin').first()).toBeVisible();
});

const panel = (page) => page.locator('#panel-list');
const map = (page) =>
  page.getByRole('region', { name: 'Event map', exact: true });
const list = (page) => page.locator('#list');
const search = (page) =>
  page.getByPlaceholder('Search events, clubs, or places', { exact: true });
const pin = (page, event) => map(page).getByTitle(event.name, { exact: true });
const details = (page) =>
  page
    .getByRole('region', { name: 'Event details', exact: true })
    .or(page.getByRole('dialog', { name: 'Event details', exact: true }));

const right = (box) => box.x + box.width;
const bottom = (box) => box.y + box.height;

async function surfaceBrightness(page) {
  return page.locator('body').evaluate((body) => {
    const [r, g, b] = getComputedStyle(body)
      .backgroundColor.match(/\d+/g)
      .map(Number);
    return (r + g + b) / 3;
  });
}

async function expectVisibleEvents(page, events) {
  const names = events.map(({ name }) => name).sort();
  await expect
    .poll(async () =>
      (await list(page).locator('.card__title').allTextContents())
        .map((text) => text.trim())
        .sort(),
    )
    .toEqual(names);
  await expect
    .poll(() =>
      map(page)
        .locator('.event-map-pin')
        .evaluateAll((markers) => markers.map((marker) => marker.title).sort()),
    )
    .toEqual(names);
}

test.describe('Desktop map experience', () => {
  test.skip(({ isMobile }) => isMobile, 'Uses the desktop layout');
  test.use({ colorScheme: 'light' });

  test('loads light mode with the event panel left of the map and search above them', async ({
    page,
  }) => {
    await expect.poll(() => surfaceBrightness(page)).toBeGreaterThan(127);
    await expect(
      page.getByRole('button', { name: 'Dark theme', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false');
    const canvas = await map(page).boundingBox();
    const sidebar = await panel(page).boundingBox();
    const field = await search(page).boundingBox();
    const group = await page
      .getByRole('combobox', { name: 'Group' })
      .boundingBox();
    const nearMe = await page
      .getByRole('button', { name: 'Near me' })
      .boundingBox();
    expect(right(sidebar)).toBeLessThan(canvas.x);
    expect(Math.abs(sidebar.y - canvas.y)).toBeLessThanOrEqual(2);
    expect(canvas.width).toBeGreaterThan(sidebar.width);
    expect(bottom(field)).toBeLessThan(sidebar.y);
    expect(right(group)).toBeLessThan(field.x);
    expect(right(field)).toBeLessThan(nearMe.x);
    expect(Math.abs(field.y - group.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(field.y - nearMe.y)).toBeLessThanOrEqual(2);
  });

  test('persists Dark after reload and passes axe color contrast in both themes', async ({
    page,
  }) => {
    async function checkContrast(theme) {
      const { violations } = await new AxeBuilder({ page })
        .withRules(['color-contrast'])
        .analyze();
      expect.soft(violations, `${theme} theme color contrast`).toEqual([]);
    }
    await checkContrast('Light');
    const toggle = page.getByRole('button', {
      name: 'Dark theme',
      exact: true,
    });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => surfaceBrightness(page)).toBeLessThan(127);
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => surfaceBrightness(page)).toBeLessThan(127);
    await checkContrast('Dark');
  });

  test('opens card details, centers and highlights its visible pin, and restores list scroll', async ({
    page,
  }) => {
    const event = today[3];
    const title = list(page).getByRole('button', {
      name: event.name,
      exact: true,
    });
    await title.scrollIntoViewIfNeeded();
    const offset = () => list(page).evaluate((el) => el.scrollTop);
    const before = await offset();
    expect(before).toBeGreaterThan(0);
    const position = async () => {
      const [marker, canvas] = await Promise.all([
        pin(page, event).boundingBox(),
        map(page).boundingBox(),
      ]);
      return Math.hypot(
        marker.x + marker.width / 2 - (canvas.x + canvas.width / 2),
        bottom(marker) - (canvas.y + canvas.height / 2),
      );
    };
    expect(await position()).toBeGreaterThan(12);
    await title.click();
    await expect(
      details(page).getByRole('heading', { name: event.name }),
    ).toBeVisible();
    await expect(pin(page, event)).toHaveClass(/event-map-pin--selected/);
    await expect.poll(position).toBeLessThan(12);
    const [marker, sidebar, canvas] = await Promise.all([
      pin(page, event).boundingBox(),
      panel(page).boundingBox(),
      map(page).boundingBox(),
    ]);
    expect(marker.x).toBeGreaterThan(canvas.x);
    expect(right(marker)).toBeLessThan(right(canvas));
    expect(marker.y).toBeGreaterThan(canvas.y);
    expect(bottom(marker)).toBeLessThan(bottom(canvas));
    expect(
      right(marker) <= sidebar.x ||
        marker.x >= right(sidebar) ||
        bottom(marker) <= sidebar.y ||
        marker.y >= bottom(sidebar),
      'selected pin does not overlap the event panel',
    ).toBe(true);
    await panel(page)
      .getByRole('button', { name: 'Back', exact: true })
      .click();
    await expect(list(page)).toBeVisible();
    await expect.poll(offset).toBe(before);
  });

  test('clicking a different map pin swaps the panel details and shows no popup', async ({
    page,
  }) => {
    await list(page)
      .getByRole('button', { name: today[3].name, exact: true })
      .click();
    await expect(
      details(page).getByRole('heading', { name: today[3].name }),
    ).toBeVisible();
    await pin(page, today[4]).click({ timeout: 5000 });
    await expect(
      details(page).getByRole('heading', { name: today[4].name }),
    ).toBeVisible();
    await expect(pin(page, today[4])).toHaveClass(/event-map-pin--selected/);
    await expect(page.locator('.leaflet-popup')).toHaveCount(0);
  });

  test('Tomorrow filters both views and a Friday calendar selection survives reload', async ({
    page,
  }) => {
    await panel(page)
      .getByRole('button', { name: 'Tomorrow', exact: true })
      .click();
    await expectVisibleEvents(page, tomorrow);
    const calendarButton = panel(page).getByRole('button', {
      name: /filter event dates/i,
    });
    await calendarButton.click();
    const calendar = page.getByRole('dialog', { name: 'Event dates' });
    await calendar.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(calendar).toBeVisible();
    const fridayButton = calendar.getByRole('button', {
      name: 'Dec 4, 2026',
      exact: true,
    });
    await fridayButton.click();
    await calendar.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page).toHaveURL(/[?&]date=2026-12-04(?:&|$)/);
    await expectVisibleEvents(page, [friday]);
    await page.reload();
    await expectVisibleEvents(page, [friday]);
    await calendarButton.click();
    await expect(fridayButton).toHaveAttribute('aria-pressed', 'true');
  });

  test('All upcoming restores the scrollable day-grouped list', async ({
    page,
  }) => {
    await panel(page)
      .getByRole('button', { name: 'Tomorrow', exact: true })
      .click();
    await expectVisibleEvents(page, tomorrow);
    await panel(page)
      .getByRole('button', { name: 'All upcoming', exact: true })
      .click();
    await expectVisibleEvents(page, upcoming);
    const todayGroup = list(page).getByRole('region', {
      name: 'Today',
      exact: true,
    });
    await expect(todayGroup.locator('article.card')).toHaveCount(today.length);
    const tomorrowGroup = list(page).getByRole('region', {
      name: 'Tomorrow',
      exact: true,
    });
    await expect(tomorrowGroup.locator('article.card')).toHaveCount(
      tomorrow.length,
    );
    const laterEvent = list(page)
      .getByRole('region', { name: 'Friday', exact: true })
      .getByRole('button', { name: friday.name, exact: true });
    await laterEvent.scrollIntoViewIfNeeded();
    await expect(laterEvent).toBeInViewport();
    expect(await list(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  });

  test('Back restores the map overview while keeping the selected pin highlighted', async ({
    page,
  }) => {
    const relativePins = () =>
      map(page)
        .locator('.event-map-pin')
        .evaluateAll((pins) => {
          const bounds = pins[0].closest('.map').getBoundingClientRect();
          return pins.map((pin) => {
            const { left, top } = pin.getBoundingClientRect();
            return [
              Math.round(left - bounds.left),
              Math.round(top - bounds.top),
            ];
          });
        });
    const overview = await relativePins();
    await pin(page, friday).click();
    await expect(
      details(page).getByRole('heading', { name: friday.name }),
    ).toBeVisible();
    await expect.poll(relativePins).not.toEqual(overview);
    await panel(page)
      .getByRole('button', { name: 'Back', exact: true })
      .click();
    await expect(list(page)).toBeVisible();
    await expect.poll(relativePins).toEqual(overview);
    await expect(pin(page, friday)).toHaveClass(/event-map-pin--selected/);
  });
});

test.describe('Mobile map experience', () => {
  test.skip(
    ({ isMobile }) => !isMobile,
    'Uses touch input on the mobile viewport',
  );

  test('shows full-width search and opens inline event details from a pin', async ({
    page,
  }) => {
    const field = await search(page).boundingBox();
    const row = await page.locator('.filters__row').boundingBox();
    const group = await page
      .getByRole('combobox', { name: 'Group' })
      .boundingBox();
    const nearMe = await page
      .getByRole('button', { name: 'Near me' })
      .boundingBox();
    expect(Math.abs(field.x - row.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(right(field) - right(row))).toBeLessThanOrEqual(2);
    expect(bottom(field)).toBeLessThan(group.y);
    expect(bottom(field)).toBeLessThan(nearMe.y);
    await pin(page, friday).tap({ timeout: 5000 });
    const info = panel(page).getByRole('region', { name: 'Event details' });
    await expect(
      info.getByRole('heading', { name: friday.name }),
    ).toBeInViewport();
    await expect(
      info.getByText(friday.description, { exact: true }),
    ).toBeVisible();
    await expect(page.locator('.leaflet-popup')).toHaveCount(0);
    await panel(page).getByRole('button', { name: 'Back', exact: true }).tap();
    await expect(list(page)).toBeVisible();
  });
});
