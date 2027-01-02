/* global document, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The profile popover keeps one height while account usage arrives (roadmap responsiveness
// L2, fork protocol 66). Each theme: the popover opens before any usage reply, then the reply
// comes while the host still reads the windows, then the host's account change event brings
// the windows. The popover and every account row measure the same at all three points, and
// the event reads only that account's usage again. The signed-in account also has turns the
// host cannot place between accounts (fork 82, K18): its token line counts them apart, uncut,
// with a hover. Set SCREENSHOT_DIR to keep a picture before and after the values arrive in
// each theme.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/profile-usage-fixture.html', base).href;
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(fixture);
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    const reads = () => page.evaluate(() => [...window.profileUsageFixture.usageReads]);

    await page.locator('.profile-trigger').click();
    const popover = page.locator('[data-radix-popper-content-wrapper]');
    const rows = popover.locator('[data-account-row]');
    await rows.nth(1).waitFor();
    await page.waitForFunction(() => window.profileUsageFixture.usageReads.length === 2);
    const measure = async () => ({
      popover: Math.round((await popover.boundingBox()).height),
      rows: await rows.evaluateAll((list) =>
        list.map((row) => Math.round(row.getBoundingClientRect().height)),
      ),
      lines: await popover
        .locator('[data-usage-line]')
        .evaluateAll((list) => list.map((line) => Math.round(line.getBoundingClientRect().height))),
    });
    const shoot = async (name) => {
      await page.mouse.move(5, 790);
      if (process.env.SCREENSHOT_DIR) {
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `usage-${theme}-${name}.png`),
        });
      }
    };

    // Before any reply: the lines are already there, the windows say they are being read.
    await popover.getByText('Reading usage').waitFor();
    await page.waitForTimeout(150);
    const before = await measure();
    await shoot('before');

    // The reply comes at once from the host's last read, while the windows are still read.
    await page.evaluate(() => window.profileUsageFixture.releaseUsage());
    await popover.getByText(/12\.3k in/).waitFor();
    await page.waitForTimeout(150);
    const replied = await measure();
    assert.equal(await popover.getByText('Reading usage').count(), 1);
    // Turns shared with another account are counted on the same line, apart (fork 82, K18).
    const tokens = popover.locator('[data-usage-line="tokens"]').first();
    assert.equal(
      await tokens.textContent(),
      '12.3k in · 6.1k out · 4.2M cached · 87 msgs · 5 shared',
    );
    assert.match(
      await tokens.getAttribute('title'),
      /^This account: 12\.3k in .* 87 msgs\nShared with another account of this profile: 1\.5k in .* 5 msgs\. Puddle cannot tell which account answered them\.$/,
    );
    const fits = await tokens.evaluate((line) => line.scrollWidth <= line.clientWidth);
    assert.ok(fits, `${theme}: the token line is not cut off`);

    // The host's read ends: the account change event reads that account again.
    await page.evaluate(() => window.profileUsageFixture.deliver());
    await popover.locator('[data-usage-line="window"]').nth(2).waitFor();
    await page.waitForTimeout(150);
    const arrived = await measure();
    await shoot('after');
    assert.equal(await popover.getByText('Reading usage').count(), 0);
    const title = await popover.locator('[data-usage-windows]').getAttribute('title');
    assert.equal(title, 'Read just now');

    console.log(`${theme}: popover ${before.popover} / ${replied.popover} / ${arrived.popover} px`);
    assert.equal(replied.popover, before.popover, `${theme}: the reply keeps the height`);
    assert.equal(arrived.popover, before.popover, `${theme}: the windows keep the height`);
    assert.deepEqual(replied.rows, before.rows, `${theme}: rows keep their heights`);
    assert.deepEqual(arrived.rows, before.rows, `${theme}: rows keep their heights`);
    assert.deepEqual(arrived.lines, before.lines, `${theme}: every usage line is reserved`);
    assert.ok(
      before.lines.length === 7 && before.lines.every((height) => height === before.lines[0]),
      `${theme}: usage lines are one fixed height (${before.lines})`,
    );
    // Two first reads, then one for the account the event named. No polling.
    assert.deepEqual((await reads()).sort(), [1, 1, 2]);
    await page.waitForTimeout(1000);
    assert.equal((await reads()).length, 3, `${theme}: nothing polls`);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('The profile popover keeps its height while usage arrives, in both themes.');
} finally {
  await browser.close();
}
