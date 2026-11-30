// Story (Host Henry, #7): he sets exactly where his event is, by searching for a place
// or by dropping a pin, so attendees can find it on the map.
//
// Runs on the shared e2e harness (#1) against the seeded demo-mode backend. Only the
// geocoder (Photon, see docs/adr/0003-geocoding-provider.md) is mocked, so the specs
// never depend on a third-party service.
import { test, expect } from '@playwright/test';

/** Geisel Library, as Photon returns it. */
const GEISEL = { lat: 32.88106, lng: -117.23755 };
const PHOTON_GEISEL = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [GEISEL.lng, GEISEL.lat] },
    properties: {
      name: 'Geisel Library', housenumber: '9500', street: 'Gilman Drive',
      city: 'San Diego', state: 'California', postcode: '92093',
    },
  }],
};

/** datetime-local value (local time) `hours` from now. */
function localInput(hours) {
  const date = new Date(Date.now() + hours * 3_600_000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Open "New event", fill the required non-location fields, wait for the mini-map. */
async function openCompose(page, name) {
  await page.goto('/');
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await dialog.getByLabel('Event name').fill(name);
  await dialog.getByLabel('Starts').fill(localInput(1));
  await dialog.getByLabel('Ends').fill(localInput(3));
  await dialog.locator('#c-location-map.leaflet-container').waitFor();
  return dialog;
}

/** The event's pin on the main map (markers carry data-lat / data-lng). */
const mainMapPin = (page, name) => page.locator(`#map .leaflet-marker-icon[title="${name}"]`);

async function pinPosition(pin) {
  return {
    lat: Number(await pin.getAttribute('data-lat')),
    lng: Number(await pin.getAttribute('data-lng')),
  };
}

const searchBox = (dialog) => dialog.getByRole('combobox', { name: /Search for a place/ });
const coordsText = (dialog) => dialog.locator('#c-location-coords');

test('search "Geisel Library", pick the first suggestion: the pin is at Geisel on the main map', async ({ page }) => {
  await page.route('https://photon.komoot.io/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PHOTON_GEISEL) }));
  const name = `Study night ${Date.now()}`;
  const dialog = await openCompose(page, name);

  await searchBox(dialog).fill('Geisel Library');
  const first = dialog.getByRole('option').first();
  await expect(first).toContainText('Geisel Library');
  await first.click();

  await expect(coordsText(dialog)).toHaveText('Pin at 32.88106, -117.23755');
  await expect(dialog.locator('#c-location-map .leaflet-marker-icon')).toHaveCount(1);

  await dialog.getByRole('button', { name: 'Create event' }).click();
  const pin = mainMapPin(page, name);
  await expect(pin).toHaveCount(1);
  const at = await pinPosition(pin);
  expect(at.lat).toBeCloseTo(GEISEL.lat, 5);
  expect(at.lng).toBeCloseTo(GEISEL.lng, 5);
});

test('drop pin: click the mini-map, drag the pin, coordinates update and match the main map', async ({ page }) => {
  const name = `Pin party ${Date.now()}`;
  const dialog = await openCompose(page, name);
  await dialog.getByRole('radio', { name: 'Drop pin' }).check();

  const map = dialog.locator('#c-location-map');
  await map.click({ position: { x: 120, y: 110 } });
  await expect(coordsText(dialog)).toHaveText(/^Pin at /);
  const afterClick = await coordsText(dialog).textContent();

  const box = await map.locator('.leaflet-marker-icon').boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height - 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 30, { steps: 16 });
  await page.mouse.up();
  await expect(coordsText(dialog)).not.toHaveText(afterClick);
  const [lat, lng] = (await coordsText(dialog).textContent()).replace('Pin at ', '').split(', ').map(Number);

  await dialog.getByRole('button', { name: 'Create event' }).click();
  const pin = mainMapPin(page, name);
  await expect(pin).toHaveCount(1);
  const at = await pinPosition(pin);
  expect(at.lat).toBeCloseTo(lat, 4);
  expect(at.lng).toBeCloseTo(lng, 4);
});

test('submitting without a location shows "Location is required"', async ({ page }) => {
  const dialog = await openCompose(page, `No place ${Date.now()}`);
  await dialog.getByRole('button', { name: 'Create event' }).click();
  await expect(dialog.getByText('Location is required.')).toBeVisible();
  await expect(searchBox(dialog)).toBeFocused();
  await expect(dialog).toBeVisible(); // nothing was posted
});

test('geocoder down: Henry sees an error and can still drop a pin', async ({ page }) => {
  await page.route('https://photon.komoot.io/**', (route) => route.fulfill({ status: 503, body: 'unavailable' }));
  const name = `Fallback ${Date.now()}`;
  const dialog = await openCompose(page, name);

  await searchBox(dialog).fill('Geisel Library');
  await expect(dialog.getByRole('alert')).toContainText('Search is unavailable');

  await dialog.getByRole('radio', { name: 'Drop pin' }).check();
  await dialog.locator('#c-location-map').click({ position: { x: 200, y: 100 } });
  await expect(coordsText(dialog)).toHaveText(/^Pin at /);
  await dialog.getByRole('button', { name: 'Create event' }).click();
  await expect(mainMapPin(page, name)).toHaveCount(1);
});
