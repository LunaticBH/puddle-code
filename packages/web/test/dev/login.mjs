/* global document, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The login watch in Settings → Accounts (K21, protocol 28.73): opening the section asks the
// host to re-check the accounts once, without waiting for it. The login dialog says "Signed in"
// and closes by itself when the host reports the sign-in. Its X, Escape and a click outside
// tell the host, which keeps an unverified login running for a few minutes. A refusal stays
// readable. A sign-in the host reports before it answers the login request still closes the
// dialog (K21 review). A host from before 28.73 is asked neither. Both themes. Set
// SCREENSHOT_DIR to keep one picture per state and theme.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const fixture = (query = '') => new URL(`/test/dev/login-fixture.html${query}`, base).href;
const title = 'claude-code/personal — login';

async function open(page) {
  // Only `personal` is logged out, so its button is the one Login (work offers Re-login).
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await page.locator('[role="dialog"][data-login-phase="ready"]').waitFor();
  await dialog.locator('.xterm').waitFor();
  // The terminal's attach opens the socket the account events arrive on.
  await page.waitForFunction(() => window.loginFixture.sockets() > 0);
  return dialog;
}

const requests = (page) => page.evaluate(() => [...window.loginFixture.requests]);
const closes = async (page) =>
  (await requests(page)).filter((row) => row.path === '/api/accounts/2/login/close').length;
const emit = (page, state) =>
  page.evaluate(
    (login_state) =>
      window.loginFixture.emit({
        t: 'account',
        account_id: 2,
        profile_id: window.loginFixture.profile,
        logged_in: login_state === 'signed_in',
        login_state,
      }),
    state,
  );

try {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({
      viewport: { width: 1100, height: 800 },
      colorScheme: theme,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(fixture());
    await page
      .waitForFunction(() => window.loginFixture !== undefined)
      .catch((error) => {
        throw new Error(`The fixture did not mount: ${errors.join(' | ') || error.message}`);
      });
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    const profile = await page.evaluate(() => window.loginFixture.profile);
    await page.getByRole('button', { name: 'Login', exact: true }).waitFor();
    await page.waitForTimeout(300);

    // One background re-check for the opened section, not awaited by anything shown.
    const verify = (await requests(page)).filter((row) => row.path === '/api/accounts/verify');
    assert.deepEqual(verify, [
      { method: 'POST', path: '/api/accounts/verify', body: { profile_id: profile } },
    ]);

    // Signed in while the dialog is open: it says so, then closes by itself, asking nothing.
    let dialog = await open(page);
    await emit(page, 'signed_in');
    await dialog.locator('[role="status"]', { hasText: 'Signed in.' }).waitFor();
    assert.equal(await dialog.getAttribute('data-login-outcome'), 'signed_in');
    if (shots) await page.screenshot({ path: join(shots, `login-signed-in-${theme}.png`) });
    await dialog.waitFor({ state: 'detached', timeout: 4000 });
    assert.equal(await closes(page), 0, 'A verified sign-in sends no close request');

    // Reported while the request is still pending (Login opened again checks at once): kept,
    // and shown once the terminal attaches.
    await page.evaluate(() => window.loginFixture.hold());
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    await page.locator('[role="dialog"][data-login-phase="pending"]').waitFor();
    await page.waitForFunction(() => window.loginFixture.sockets() > 0, null, { timeout: 3000 });
    await emit(page, 'signed_in');
    await page.evaluate(() => window.loginFixture.release());
    dialog = page.getByRole('dialog', { name: title, exact: true });
    await dialog.locator('[role="status"]', { hasText: 'Signed in.' }).waitFor();
    await dialog.waitFor({ state: 'detached', timeout: 4000 });
    assert.equal(await closes(page), 0, 'An early sign-in sends no close request');

    // The X, Escape and a click outside each tell the host, and the dialog closes at once.
    dialog = await open(page);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'detached', timeout: 2000 });
    await page.getByText('The sign-in keeps running for 5 minutes').waitFor();
    await page.waitForTimeout(500); // the notice's entrance
    if (shots) await page.screenshot({ path: join(shots, `login-closed-running-${theme}.png`) });
    assert.equal(await closes(page), 1);
    dialog = await open(page);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached', timeout: 2000 });
    assert.equal(await closes(page), 2);
    dialog = await open(page);
    await page.mouse.click(8, 8);
    await dialog.waitFor({ state: 'detached', timeout: 2000 });
    assert.equal(await closes(page), 3);

    // A refusal stays readable in the dialog until it is closed.
    dialog = await open(page);
    await emit(page, 'refused');
    await dialog.locator('[role="alert"]', { hasText: 'refused this sign-in' }).waitFor();
    await page.waitForTimeout(2000);
    assert.equal(await dialog.count(), 1, 'A refusal keeps the dialog open');
    if (shots) await page.screenshot({ path: join(shots, `login-refused-${theme}.png`) });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'detached', timeout: 2000 });
    assert.equal(await closes(page), 4);
    assert.equal(
      await page.getByText('The sign-in keeps running for 5 minutes').count(),
      1,
      'Repeated closes show one notice',
    );
    assert.deepEqual(errors, []);
    console.log(
      `${theme}: re-check once on open, signed in closes itself (also when reported early), X/Escape/outside sent 3 closes, refusal kept`,
    );
    await context.close();
  }

  // A host from before the watch is asked neither.
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture('?protocol=28.72'));
  await page.waitForFunction(() => window.loginFixture !== undefined);
  await page.getByRole('button', { name: 'Login', exact: true }).waitFor();
  const dialog = await open(page);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 2000 });
  await page.waitForTimeout(300);
  const sent = (await requests(page)).map((row) => row.path);
  assert.deepEqual(sent, ['/api/accounts/2/login'], 'An older host gets the login request only');
  assert.deepEqual(errors, []);
  console.log('28.72 host: no re-check and no close request');
  await context.close();
} finally {
  await browser.close();
}
