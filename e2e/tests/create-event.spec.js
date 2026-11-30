// Create event form (#6): a host publishes an event with times in a chosen U.S. time
// zone, and the site shows it in Pacific time; missing, reversed and past times are
// flagged inline, announced, and block submission.
//
// These stories use the app's `?mock` mode (an in-browser fake PDS plus mock /api/*
// data), so a real login and a real write to the host's account happen without a
// Bluesky account.
import { expect, test } from '@playwright/test';
import { card, fillPosition, logInWithAppPassword } from './helpers.js';

// Freeze the app clock so "tomorrow" and the DST offset cannot change during a run.
// At this instant both Pacific and Eastern time are on December 1.
const NOW = '2026-12-01T20:00:00Z';
const TOMORROW = '2026-12-02';
const EVENT_NAME = 'Geisel Study Jam';
const DESCRIPTION = 'Bring your notes and meet other students.';
const LOCATION = 'Geisel Library';
const START = `${TOMORROW}T18:00`;
const END = `${TOMORROW}T20:00`;
const DESCRIPTION_LIMIT = 3000;
/** Where the `?mock` fake PDS keeps every account's records (frontend/src/stubs/mockPds.js). */
const MOCK_PDS_STORAGE_KEY = 'cm:mock-pds';
const EVENT_NSID = 'app.communitymap.event';

/**
 * The event records saved in the fake PDS, across every mock account.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {Promise<object[]>} - the saved event records
 */
async function savedEventRecords(page) {
  const repos = await page.evaluate(
    (storageKey) => JSON.parse(localStorage.getItem(storageKey) || '{}'),
    MOCK_PDS_STORAGE_KEY,
  );
  return Object.values(repos).flatMap((collections) =>
    Object.values(collections[EVENT_NSID] ?? {}).map((entry) => entry.value),
  );
}

// A viewer far from California: the form and the feed must not depend on it.
test.use({ locale: 'en-US', timezoneId: 'Asia/Tokyo' });

/**
 * Open the app at the frozen time, log in, and open the "Create event" form.
 * @param {import('@playwright/test').Page} page - the app page
 * @returns {Promise<import('@playwright/test').Locator>} - the compose dialog
 */
async function openCreateForm(page) {
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto('/?mock');
  // Log in so the event is written to the host's (fake) account, not demo mode.
  await logInWithAppPassword(page, 'host.test');
  await page.getByRole('button', { name: 'Create event', exact: true }).click();
  return page.getByRole('dialog', { name: 'Create event' });
}

/**
 * Fill in the form; leave the name blank by passing `name: ''`.
 * @param {import('@playwright/test').Locator} dialog - the compose dialog
 * @param {{name?: string, start?: string, end?: string}} [fields] - values to use
 * @returns {Promise<void>} - resolves once every field is filled
 */
async function fillEvent(dialog, { name = EVENT_NAME, start = START, end = END } = {}) {
  if (name) await dialog.getByLabel('Event name').fill(name);
  await dialog.getByLabel('Description').fill(DESCRIPTION);
  await dialog.getByLabel('Location name').fill(LOCATION);
  await fillPosition(dialog);
  await dialog.getByLabel('Starts').fill(start);
  await dialog.getByLabel('Ends').fill(end);
}

const submitButton = (dialog) => dialog.getByRole('button', { name: 'Create event', exact: true });

/**
 * Check that a field shows `message` inline, is marked invalid, is described by the
 * message, and that the message was announced in the form's status line.
 * @param {import('@playwright/test').Locator} dialog - the compose dialog
 * @param {string} label - the field's label
 * @param {string} message - the expected error
 * @returns {Promise<void>} - resolves once every check passed
 */
async function expectFieldError(dialog, label, message) {
  const input = dialog.getByLabel(label, { exact: true });
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAccessibleDescription(message);
  const inlineError = input.locator('..').locator('.field__error');
  await expect(inlineError).toBeVisible();
  await expect(inlineError).toHaveText(message);
  await expect(dialog.getByRole('status').filter({ hasText: message })).toHaveText(message);
}

/**
 * Measure whether the dialog and both time pickers fit a phone screen without
 * scrolling sideways.
 * @param {import('@playwright/test').Locator} dialog - the compose dialog
 * @returns {Promise<object>} - what fits
 */
function measureMobileLayout(dialog) {
  return dialog.evaluate((element) => {
    const dialogBounds = element.getBoundingClientRect();
    const inputs = [...element.querySelectorAll('input[type=datetime-local]')];
    const fits = (bounds) => bounds.left >= 0 && bounds.right <= window.innerWidth;
    return {
      pickerCount: inputs.length,
      dialogFits: fits(dialogBounds) && dialogBounds.height <= window.innerHeight,
      pickersFit: inputs.every((input) => {
        const bounds = input.getBoundingClientRect();
        return (
          bounds.width > 0 &&
          fits(bounds) &&
          bounds.left >= dialogBounds.left &&
          bounds.right <= dialogBounds.right
        );
      }),
      noHorizontalOverflow: element.scrollWidth <= element.clientWidth,
    };
  });
}

test('host publishes tomorrow 6–8 PM Eastern and sees Pacific time on the posted event', async ({
  page,
  isMobile,
}) => {
  const dialog = await openCreateForm(page);
  const zone = dialog.getByLabel('Event time zone');
  await expect(zone).toHaveValue('America/Los_Angeles');
  await zone.selectOption('America/New_York');
  await fillEvent(dialog);
  await expect(
    dialog.getByText(`${DESCRIPTION.length} / ${DESCRIPTION_LIMIT} characters`),
  ).toBeVisible();
  await expect(dialog.getByLabel('Starts')).toHaveValue(START);
  await expect(dialog.getByLabel('Ends')).toHaveValue(END);

  if (isMobile)
    expect(await measureMobileLayout(dialog)).toEqual({
      pickerCount: 2,
      dialogFits: true,
      pickersFit: true,
      noHorizontalOverflow: true,
    });

  await expect(submitButton(dialog)).toBeEnabled();
  await submitButton(dialog).click();
  await expect(dialog).toBeHidden();
  const record = (await savedEventRecords(page)).find(({ name }) => name === EVENT_NAME);
  expect(record).toMatchObject({
    name: EVENT_NAME,
    description: DESCRIPTION,
    location: { name: LOCATION },
    startsAt: '2026-12-02T23:00:00.000Z',
    endsAt: '2026-12-03T01:00:00.000Z',
  });
  expect(record).not.toHaveProperty('timeZone');
  await expect(page.locator('#toasts')).toContainText('Event posted.');
  await expect(card(page, EVENT_NAME)).toContainText('3:00 PM – 5:00 PM');
});

test('an end before the start shows an inline error and blocks submission', async ({ page }) => {
  const dialog = await openCreateForm(page);
  await fillEvent(dialog, { end: `${TOMORROW}T17:00` });
  await expectFieldError(dialog, 'Ends', 'End must be after start.');
  await expect(submitButton(dialog)).toBeDisabled();
  await dialog.getByLabel('Ends').fill(END);
  await expect(dialog.getByLabel('Ends')).toHaveAttribute('aria-invalid', 'false');
  await expect(submitButton(dialog)).toBeEnabled();
});

test('a blank name shows a required-field error and focuses the name', async ({ page }) => {
  const dialog = await openCreateForm(page);
  await fillEvent(dialog, { name: '' });
  await submitButton(dialog).click();
  await expectFieldError(dialog, 'Event name', 'Name is required.');
  await expect(dialog.getByLabel('Event name')).toBeFocused();
  await expect(dialog).toBeVisible();
});

test('a past start shows an inline error and blocks submission', async ({ page }) => {
  const dialog = await openCreateForm(page);
  await fillEvent(dialog, { start: '2026-11-30T18:00' });
  await expectFieldError(dialog, 'Starts', 'Start cannot be in the past.');
  await expect(submitButton(dialog)).toBeDisabled();
});

test('closing a form with unsaved changes asks first, and keeps the draft on "Cancel"', async ({
  page,
}) => {
  const dialog = await openCreateForm(page);
  await dialog.getByLabel('Event name').fill('Unsaved draft');
  page.once('dialog', (prompt) => prompt.dismiss());
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Event name')).toHaveValue('Unsaved draft');
  page.once('dialog', (prompt) => prompt.accept());
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});
