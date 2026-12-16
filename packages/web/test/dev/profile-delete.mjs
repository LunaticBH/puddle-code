/* global document, window, performance, getComputedStyle */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The profile deletion dialog's history state (memory and history M5, protocol 28.77). The UI
// preview's profile holds synthetic conversations, so the preview answers a plain deletion as
// a 28.77 host does: 409 profile_has_history with both counts. Each theme: the dialog opens at
// once, the typed confirmation sends the plain deletion, and the same dialog then shows one
// plain line naming both counts, keeps the typed name and offers the deletion with history.
// Confirming sends the second deletion, which the preview cannot carry out, so it ends with the
// preview's refusal and the dialog closes. Reopening starts in the plain state again. Set
// SCREENSHOT_DIR to keep a picture of the history state in each theme.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
// The dialog mount bound of perf-popups.mjs.
const MOUNT_BUDGET = 100;

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({
      viewport: { width: 1200, height: 820 },
      colorScheme: theme,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(base);
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    const settingsButton = page.getByRole('button', { name: 'Settings', exact: true });
    await settingsButton.waitFor().catch(async (error) => {
      if (shots) await page.screenshot({ path: join(shots, `profile-delete-start-${theme}.png`) });
      throw error;
    });
    await settingsButton.click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: 'Profile', exact: true }).click();
    const open = settings.getByRole('button', { name: 'Delete…', exact: true });
    await open.waitFor();
    const deletions = () =>
      page.evaluate(() =>
        (window.__previewRequestLog ?? []).filter((row) => row.startsWith('DELETE /api/profiles/')),
      );

    // The dialog opens at once, in the plain state.
    const mounted = await page.evaluate(async () => {
      const start = performance.now();
      const button = [...document.querySelectorAll('button')].find(
        (node) => node.textContent?.trim() === 'Delete…',
      );
      button.click();
      for (;;) {
        if (document.getElementById('delete-confirm-name')) return performance.now() - start;
        await new Promise((resolve) => window.requestAnimationFrame(resolve));
      }
    });
    assert.ok(mounted < MOUNT_BUDGET, `the dialog took ${Math.round(mounted)} ms to mount`);
    const dialog = page.getByRole('dialog').filter({ has: page.locator('#delete-confirm-name') });
    assert.equal(await dialog.locator('[data-history-line]').count(), 0);
    const name = (
      await dialog.locator('label[for="delete-confirm-name"] span').textContent()
    ).trim();
    await page.locator('#delete-confirm-name').fill(name);
    await dialog.getByRole('button', { name: 'Delete profile', exact: true }).click();

    // The host named the conversations: the same dialog says so in one line.
    const line = dialog.locator('[data-history-line]');
    await line.waitFor();
    assert.equal(
      (await line.textContent()).trim(),
      'It also holds 12 agent conversations and 348 archived Claude app chats. ' +
        'They are deleted with it and cannot be recovered.',
    );
    assert.equal(await page.locator('#delete-confirm-name').inputValue(), name);
    // The refusal is the dialog's second state, not an error: no toast repeats it.
    assert.equal(await page.getByText('This profile holds', { exact: false }).count(), 0);
    const confirm = dialog.getByRole('button', { name: 'Delete profile and history', exact: true });
    await confirm.waitFor();
    assert.equal(await confirm.isEnabled(), true);
    assert.equal((await deletions()).length, 1);
    const colours = await line.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        colour: style.color,
        background: getComputedStyle(node.closest('[role=dialog]')).backgroundColor,
      };
    });
    assert.notEqual(colours.colour, colours.background);
    await page.mouse.move(5, 810);
    if (shots) {
      await page.screenshot({ path: join(shots, `profile-delete-history-${theme}.png`) });
    }

    // Confirming sends the deletion with history. The preview cannot carry it out.
    await confirm.click();
    await page.getByText('This action needs a daemon', { exact: false }).first().waitFor();
    assert.equal((await deletions()).length, 2);
    await page.locator('#delete-confirm-name').waitFor({ state: 'detached' });

    // Reopened, it starts in the plain state.
    await open.click();
    await page.locator('#delete-confirm-name').waitFor();
    assert.equal(await page.locator('[data-history-line]').count(), 0);
    assert.equal(await page.locator('#delete-confirm-name').inputValue(), '');
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log(
    'The deletion dialog opens at once, shows the named counts in one line after the 409, keeps the typed name, sends history=delete on confirmation and resets when reopened, in both themes.',
  );
} finally {
  await browser.close();
}
