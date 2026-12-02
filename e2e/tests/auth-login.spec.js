
import path from 'path';
import { test, expect } from '@playwright/test';
import { FRONTEND_PORT } from '../playwright.config';
import { USERNAME, PASSWORD } from '../../../.auth/credentials';
//const authFile = path.join(__dirname, '../playwright/.auth/user.json');

// Runs on the login demo page for now.
test('Local password authentication test', async ({ page }) => {
    // From https://playwright.dev/docs/auth
    await page.goto(`http://127.0.0.1:${FRONTEND_PORT}/src/auth/demo/login.html`);
    await page.getByRole('button', { name: 'Logout' }).click();
    await expect(page.getByRole('heading', { name: 'Successfully logged in' })).not.toBeVisible();
    await page.getByLabel('User Handle').fill(USERNAME);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Submit' }).click();
    // Wait until the page receives the cookies.
    //
    // Sometimes login flow sets cookies in the process of several redirects.
    // Wait for the final URL to ensure that the cookies are actually set.
    //await page.waitForURL('https://github.com/');
    // Alternatively, you can wait until the page reaches a state where all cookies are set.
    await expect(page.getByRole('heading', { name: 'Successfully logged in' })).toBeVisible();

    // End of authentication steps.

    //await page.context().storageState({ path: authFile });
});

// Runs on the login demo page for now.
test('Bluesky OAuth test', async ({ page }) => {
    await page.goto(`http://127.0.0.1:${FRONTEND_PORT}/src/auth/demo/login.html`);
    await page.getByRole('button', { name: 'Logout' }).click();
    await expect(page.getByRole('heading', { name: 'Successfully logged in' })).not.toBeVisible();
    await page.getByLabel('User Handle').fill(USERNAME);
    await page.getByRole('button', { name: 'Login with BlueSky OAuth' }).click();
    // Wait until the page receives the cookies.
    //
    // Sometimes login flow sets cookies in the process of several redirects.
    // Wait for the final URL to ensure that the cookies are actually set.
    await page.waitForURL('https://bsky.social/oauth/authorize*');
    await page.getByTitle('Username or email address').fill(USERNAME, { force: true});
    await page.getByTitle('Password').fill(PASSWORD, { force: true});
    await page.getByRole('button', { name: 'Sign in' }).click();
        await page.getByRole('button', { name: 'Authorize' }).click();
    // Alternatively, you can wait until the page reaches a state where all cookies are set.
    await page.waitForURL(`http://127.0.0.1:${FRONTEND_PORT}/src/auth/demo/login.html*`);
    await expect(page.getByRole('heading', { name: 'Successfully logged in' })).toBeVisible();

    // End of authentication steps.

    //await page.context().storageState({ path: authFile });
});