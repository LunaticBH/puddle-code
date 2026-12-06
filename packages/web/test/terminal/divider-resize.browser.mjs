/* global window */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  for (const orientation of ['horizontal', 'vertical']) {
    await page.goto(
      new URL(
        `/e2e/fixtures/ripple.html?agent=codex&split=${orientation}`,
        process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174',
      ).href,
    );
    const messages = () =>
      page.evaluate(() => window.rippleFixture.messages.filter((m) => m.t === 'resize'));
    const screen = page.locator('.xterm-screen');
    const pane = page.locator('[data-panel]').first();
    const axis = orientation === 'horizontal' ? 'width' : 'height';
    const size = async (locator) => (await locator.boundingBox())[axis];
    await expect(page.locator('.xterm-rows')).toContainText('Ask Codex');
    // Ripple loads its gutter styles with the lazy reader. Begin after the
    // resulting layout and terminal fit have been presented.
    await page.locator('.ripple-boundary').waitFor({ state: 'attached' });
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)),
        ),
    );
    const divider = page.locator('[data-separator]');
    const box = await divider.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const start = await size(screen);
    const originalPane = await size(pane);
    await page.mouse.move(x, y);
    await page.mouse.down();
    const previous = (await messages()).length;
    for (const distance of [48, -64, 80]) {
      await page.mouse.move(
        x + (axis === 'width' ? distance : 0),
        y + (axis === 'height' ? distance : 0),
        { steps: 4 },
      );
      await expect.poll(() => size(pane)).toBeCloseTo(originalPane + distance, 0);
      assert.equal(await size(screen), start);
      assert.equal((await messages()).length, previous);
    }
    await page.evaluate(() => window.rippleFixture.output('\r\nLive output during drag'));
    await expect(page.locator('.xterm-rows')).toContainText('Live output during drag');
    await page.mouse.up();
    await expect.poll(() => size(screen)).toBeGreaterThan(start);
    await expect.poll(async () => (await messages()).length).toBe(previous + 1);
    await divider.focus();
    await page.keyboard.press(axis === 'width' ? 'ArrowLeft' : 'ArrowUp');
    await expect.poll(async () => (await messages()).length).toBe(previous + 2);
  }
  console.log(
    'Horizontal and vertical dividers resize the live terminal once on release and immediately on keyboard input.',
  );
} finally {
  await browser.close();
}
