/* global window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The chat's bounded window (chat-mode C9) on a long synthetic conversation of 700 entries: after
// "Show earlier messages" has filled the window, a new reply is trimmed from the newest side, and
// "Show newer messages" at the bottom brings it back. Back at the bottom the pane follows new
// replies, and it opens at the end even when a diagram at the very end grows after the first
// render. Set SCREENSHOT_DIR to keep a picture of the bottom action.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL('/test/dev/chat-fixture.html?long', base).href);

  const pane = page.locator('[data-chat-pane][data-chat-status="ready"]');
  await pane.waitFor();
  const item = (id) => page.locator(`[data-chat-item="${id}"]`);
  await item('la699').locator('.mermaid-diagram svg').waitFor();
  const atBottom = () =>
    pane.evaluate(
      (element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 2,
    );
  const waitAtBottom = () =>
    page.waitForFunction(
      () => {
        const element = window.document.querySelector('[data-chat-pane]');
        return element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
      },
      undefined,
      { timeout: 2000 },
    );
  // The pane opened at the end and followed the diagram that grew it there.
  await waitAtBottom();

  // Five earlier pages fill the 600-entry window, still reaching the end.
  const earlier = page.locator('[data-chat-earlier]');
  for (let click = 0; click < 5; click += 1) {
    await earlier.click();
    await page.locator('[data-chat-earlier]:not([disabled])').waitFor();
  }
  await item('lq100').waitFor();
  assert.equal(await page.locator('[data-chat-newer]').count(), 0, 'no action at the end');
  assert.equal(await atBottom(), false, 'reading further up');

  // A new reply while reading further up is trimmed from the newest side.
  await page.evaluate(() => window.chatFixture.append(1));
  const newer = page.locator('[data-chat-newer]');
  await newer.waitFor();
  assert.equal(await newer.innerText(), 'Show newer messages');
  assert.equal(await item('lq700').count(), 0, 'the new reply is not in the window yet');

  if (process.env.SCREENSHOT_DIR) {
    for (const [width, height, label] of [
      [390, 844, 'phone'],
      [1280, 800, 'desktop'],
    ]) {
      await page.setViewportSize({ width, height });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => window.chatFixture.theme(value), theme);
        await newer.scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-window-newer-${label}-${theme}.png`),
        });
      }
    }
  }

  // Show newer reads on to the end and the action goes.
  await newer.click();
  await item('lq700').waitFor();
  await newer.waitFor({ state: 'detached' });

  // Back at the bottom the pane follows each new reply, and keeps it in the window.
  await pane.evaluate((element) => (element.scrollTop = element.scrollHeight));
  await waitAtBottom();
  await page.evaluate(() => window.chatFixture.append(2));
  await item('lq702').waitFor();
  assert.equal(await item('la701').count(), 1);
  await waitAtBottom();
  assert.equal(await page.locator('[data-chat-newer]').count(), 0);

  assert.deepEqual(errors, []);
  await page.close();
  console.log('The chat brings back trimmed replies and follows new ones at the bottom.');
} finally {
  await browser.close();
}
