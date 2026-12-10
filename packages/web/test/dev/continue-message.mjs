/* global window, document */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// Settings → Sessions, "Continue on another account", against a Windows host whose agent starts
// through cmd.exe (W4). A message the host refuses shows its reason beside the field, not as a
// toast, and the field does not move when the reason shows or goes. An edit clears the reason,
// and a message the host takes is saved. Synthetic data only. Runs in light and dark. Set
// SCREENSHOT_DIR to keep a picture of each theme with the reason shown.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const browser = await chromium.launch({ headless: true });

try {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(new URL('/test/dev/continue-message-fixture.html', base).href);
    await page.evaluate((name) => window.continueMessage.theme(name), theme);
    const field = page.locator('#auto-continue-template');
    await field.waitFor();
    const editor = field.locator('xpath=..');
    const save = editor.getByRole('button', { name: 'Save' });
    const reason = page.locator('#auto-continue-template-refusal');
    const below = page.getByText('Tab title', { exact: true });
    // Positions relative to the field, since a click may scroll the page.
    const layout = async () => {
      const top = (await field.boundingBox()).y;
      return {
        editor: (await editor.boundingBox()).height,
        field: (await field.boundingBox()).height,
        below: (await below.boundingBox()).y - top,
      };
    };

    const before = await layout();
    assert.equal(await reason.textContent(), '', 'No reason before a save');
    // The neutral default, with nothing to reset.
    assert.equal(await field.inputValue(), 'Continue.');
    assert.equal(await editor.getByRole('button', { name: 'Reset to default' }).isEnabled(), false);

    await field.fill('Use 100% of it.');
    await save.click();
    await page.waitForFunction(
      () => document.querySelector('#auto-continue-template-refusal')?.textContent !== '',
    );
    assert.equal(
      await reason.textContent(),
      "Claude Code starts through cmd.exe on this host, so the continue message cannot contain '%'.",
    );
    assert.equal(await field.getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('[data-sonner-toast]').count(), 0, 'No toast for a refusal');
    assert.deepEqual(await layout(), before, 'The field does not move when the reason shows');
    if (shots)
      await page.screenshot({ path: join(shots, `continue-message-refused-${theme}.png`) });

    // An edit clears the reason, and the field still does not move.
    await field.fill('Keep going.');
    assert.equal(await reason.textContent(), '');
    assert.equal(await field.getAttribute('aria-invalid'), null);
    assert.deepEqual(await layout(), before, 'The field does not move when the reason goes');

    await save.click();
    await page.waitForFunction(() => window.continueMessage.patches.length === 2);
    assert.deepEqual(await page.evaluate(() => window.continueMessage.patches), [
      { autoContinueTemplate: 'Use 100% of it.' },
      { autoContinueTemplate: 'Keep going.' },
    ]);
    assert.equal(await reason.textContent(), '');
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`continue message ${theme}: reason beside the field, no movement`);
  }

  // A profile that saved the retired default text reads as the default: nothing to reset.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(new URL('/test/dev/continue-message-fixture.html?stored=retired', base).href);
  const field = page.locator('#auto-continue-template');
  await field.waitFor();
  assert.equal(await field.inputValue(), 'Continue.');
  assert.equal(
    await field.locator('xpath=..').getByRole('button', { name: 'Reset to default' }).isEnabled(),
    false,
  );
  await context.close();
  console.log('continue message: a stored retired default reads as Continue.');
} finally {
  await browser.close();
}
