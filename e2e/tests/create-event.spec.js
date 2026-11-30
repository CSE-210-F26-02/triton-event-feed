import { expect, test } from '@playwright/test';
import { card, detailPane } from './helpers.js';

// Freeze the app clock so “tomorrow” and the DST offset cannot change during a run.
// At this instant both Pacific and Eastern time are on December 1.
const NOW = '2026-12-01T20:00:00Z';
const TOMORROW = '2026-12-02';
const EVENT_NAME = 'Geisel Study Jam';
const DESCRIPTION = 'Bring your notes and meet other students.';
const LOCATION = 'Geisel Library';
const START = `${TOMORROW}T18:00`;
const END = `${TOMORROW}T20:00`;

test.use({ locale: 'en-US', timezoneId: 'Asia/Tokyo' });

async function openCreateForm(page) {
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto('/?mock');
  const createButton = page.getByRole('button', {
    name: 'Create event',
    exact: true,
  });
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  const login = page.getByRole('dialog');
  await login.getByRole('tab', { name: 'App password' }).click();
  const passwordPanel = login.getByRole('tabpanel', { name: 'App password' });
  await passwordPanel.getByLabel('Bluesky handle').fill('henry.test');
  await passwordPanel.getByLabel('App password').fill('test-app-password');
  await passwordPanel
    .getByRole('button', { name: 'Log in', exact: true })
    .click();
  await expect(page.locator('#account')).toContainText('@henry.test');
  await createButton.click();
  return page.getByRole('dialog', { name: 'Create event' });
}

async function fillEvent(
  dialog,
  { name = EVENT_NAME, start = START, end = END } = {},
) {
  if (name) await dialog.getByLabel('Event name').fill(name);
  await dialog.getByLabel('Description').fill(DESCRIPTION);
  await dialog.getByLabel('Location name').fill(LOCATION);
  await dialog.getByLabel('Starts').fill(start);
  await dialog.getByLabel('Ends').fill(end);
}

const submitButton = (dialog) =>
  dialog.getByRole('button', { name: 'Create event', exact: true });

async function expectFieldError(dialog, label, message) {
  const input = dialog.getByLabel(label, { exact: true });
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAccessibleDescription(message);
  const inlineError = input.locator('..').locator('.field__error');
  await expect(inlineError).toBeVisible();
  await expect(inlineError).toHaveText(message);
  await expect(
    dialog.getByRole('status').filter({ hasText: message }),
  ).toHaveText(message);
}

test('host publishes tomorrow 6–8 PM and sees Pacific time on the posted event', async ({
  page,
  isMobile,
}) => {
  const dialog = await openCreateForm(page);
  const zone = dialog.getByLabel('Event time zone');
  await expect(zone).toHaveValue('America/Los_Angeles');
  await zone.selectOption('America/New_York');
  await fillEvent(dialog);
  await expect(
    dialog.getByText(`${DESCRIPTION.length} / 3000 characters`),
  ).toBeVisible();
  await expect(dialog.getByLabel('Starts')).toHaveValue(START);
  await expect(dialog.getByLabel('Ends')).toHaveValue(END);

  if (isMobile) {
    const layout = await dialog.evaluate((element) => {
      const dialogBounds = element.getBoundingClientRect();
      const inputs = [
        ...element.querySelectorAll('input[type=datetime-local]'),
      ];
      const fits = (bounds) =>
        bounds.left >= 0 && bounds.right <= window.innerWidth;
      return {
        pickerCount: inputs.length,
        dialogFits:
          fits(dialogBounds) && dialogBounds.height <= window.innerHeight,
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
    expect(layout).toEqual({
      pickerCount: 2,
      dialogFits: true,
      pickersFit: true,
      noHorizontalOverflow: true,
    });
  }

  await expect(submitButton(dialog)).toBeEnabled();
  await submitButton(dialog).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#toasts')).toContainText('Event posted.');
  const details = detailPane(page);
  await expect(
    details.getByRole('heading', { name: EVENT_NAME }),
  ).toBeVisible();
  await expect(details).toContainText(DESCRIPTION);
  await expect(details).toContainText(LOCATION);
  await expect(details).toContainText(
    'December 2, 2026 · 3:00 PM – 5:00 PM PST',
  );
  await expect(card(page, EVENT_NAME)).toContainText('3:00 PM – 5:00 PM');
});

test('an end before the start shows an inline error and blocks submission', async ({
  page,
}) => {
  const dialog = await openCreateForm(page);
  await fillEvent(dialog, { end: `${TOMORROW}T17:00` });
  await expectFieldError(dialog, 'Ends', 'End must be after start.');
  await expect(submitButton(dialog)).toBeDisabled();
  await dialog.getByLabel('Ends').fill(END);
  await expect(dialog.getByLabel('Ends')).toHaveAttribute(
    'aria-invalid',
    'false',
  );
  await expect(submitButton(dialog)).toBeEnabled();
});

test('a blank title shows a required-field error and focuses the title', async ({
  page,
}) => {
  const dialog = await openCreateForm(page);
  await fillEvent(dialog, { name: '' });
  await submitButton(dialog).click();
  await expectFieldError(dialog, 'Event name', 'Title is required.');
  await expect(dialog.getByLabel('Event name')).toBeFocused();
  await expect(dialog).toBeVisible();
});

test('a past start shows an inline error and blocks submission', async ({
  page,
}) => {
  const dialog = await openCreateForm(page);
  await fillEvent(dialog, { start: '2026-11-30T18:00' });
  await expectFieldError(dialog, 'Starts', 'Start cannot be in the past.');
  await expect(submitButton(dialog)).toBeDisabled();
});
