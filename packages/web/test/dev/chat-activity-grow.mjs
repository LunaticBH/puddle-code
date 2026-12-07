/* global document, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// A live activity group that grows (chat-mode C13 review). A lone running call is its own line.
// The owner opens it with Enter, then Claude starts a second call in the same reply, so the line
// becomes a group of two. The group opens around the call the owner opened, that call stays open
// with its focus kept, and the new call's line starts closed. A group the owner closes stays
// closed when a third call joins. Set SCREENSHOT_DIR to keep one picture per theme and width.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
try {
  for (const [width, height, label] of [
    [1280, 800, 'desktop'],
    [390, 844, 'phone'],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(new URL('/test/dev/chat-fixture.html?growing', base).href);
    await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
    const fixture = (name, ...args) =>
      page.evaluate(([call, values]) => window.chatFixture[call](...values), [name, args]);

    // The lone running call is its own line, with no group around it.
    const first = page.locator('details[data-chat-tool="gc2"]');
    await first.waitFor();
    assert.equal(await first.getAttribute('data-chat-item'), 'gc2');
    assert.equal(await first.locator(':scope > summary').innerText(), 'Ran pnpm test. Running');

    // Enter opens it to its input.
    await first.locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    await first.locator(':scope > div').waitFor();
    assert.match(await first.innerText(), /"command": "pnpm test"/);

    // A second call joins the reply: the line becomes a group of two.
    await fixture('append', 1);
    const group = page.locator('details[data-chat-item="gc2"]:not([data-chat-tool])');
    await group.waitFor();
    assert.equal(
      await group.locator(':scope > summary').innerText(),
      'Used Bash, Read. Running Bash, Read',
    );
    assert.equal(await group.evaluate((node) => node.open), true, 'the group opens around it');
    const inner = group.locator('details[data-chat-tool="gc2"]');
    assert.equal(await inner.evaluate((node) => node.open), true, 'the opened call stays open');
    assert.match(await inner.innerText(), /"command": "pnpm test"/);
    assert.equal(
      await inner.locator(':scope > summary').evaluate((node) => node === document.activeElement),
      true,
      'the opened call keeps its focus',
    );
    const second = group.locator('details[data-chat-tool="gc3"]');
    assert.equal(await second.evaluate((node) => node.open), false, 'the new call starts closed');

    if (process.env.SCREENSHOT_DIR)
      for (const theme of ['light', 'dark']) {
        await fixture('theme', theme);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-activity-grow-${label}-${theme}.png`),
        });
      }

    // A group the owner closed stays closed when a third call joins.
    await group.locator(':scope > summary').click();
    assert.equal(await group.evaluate((node) => node.open), false);
    await fixture('append', 1);
    await group
      .locator(':scope > summary', { hasText: 'Used Bash, Read, Grep. Running Bash, Read, Grep' })
      .waitFor();
    assert.equal(await group.evaluate((node) => node.open), false, 'a closed group stays closed');

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('chat activity grow: ok');
} finally {
  await browser.close();
}
