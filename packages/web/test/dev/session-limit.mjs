/* global document, getComputedStyle */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { contrastRatio } from '../../scripts/contrast.mjs';

// The sidebar badge and session menu of an agent session at its usage limit, in both themes.
// Set SCREENSHOT_DIR to keep one picture per theme.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(new URL('/test/dev/session-limit-fixture.html', base).href);
  const rows = page.locator('[data-session-hover]');
  const badge = rows.nth(0).getByRole('img', { name: 'Usage limit reached' });
  await badge.waitFor();
  const badges = page.getByRole('img', { name: 'Usage limit reached' });
  assert.equal(await badges.count(), 2, 'Only the sessions at their limit are badged');
  assert.equal(await rows.count(), 3);
  assert.equal(await rows.nth(0).locator('[data-session-limit]').count(), 1);
  assert.equal(await rows.nth(1).locator('[data-session-limit]').count(), 0);
  assert.equal(await rows.nth(2).locator('[data-session-limit]').count(), 1);

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await page.mouse.move(600, 460);
    await page.waitForTimeout(100);
    // Resolve the badge's ink and the colour behind it to sRGB through a canvas.
    const colours = await badge.evaluate((icon) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      const hex = (css) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = '#000';
        context.fillStyle = css;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
        return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
      };
      let behind = icon.parentElement;
      while (behind && getComputedStyle(behind).backgroundColor === 'rgba(0, 0, 0, 0)')
        behind = behind.parentElement;
      return {
        ink: hex(getComputedStyle(icon).color),
        background: hex(getComputedStyle(behind ?? document.body).backgroundColor),
        warning: hex(getComputedStyle(document.documentElement).getPropertyValue('--warning')),
      };
    });
    assert.equal(colours.ink, colours.warning, `${theme}: the badge uses the warning token`);
    assert.ok(
      contrastRatio(colours.ink, colours.background) >= 3,
      `${theme}: the badge is legible (${colours.ink} on ${colours.background})`,
    );
    const box = await badge.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, `${theme}: the badge is visible`);

    const shot = (name) =>
      process.env.SCREENSHOT_DIR
        ? page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `${name}-${theme}.png`) })
        : undefined;
    await shot('session-limit');
    await badge.hover();
    const tooltip = page.getByRole('tooltip');
    await tooltip.waitFor();
    assert.match(await tooltip.innerText(), /Usage limit reached\. Continue on another account/);
    await page.waitForTimeout(300);
    await shot('session-limit-tooltip');
    // Leave in steps, as a pointer does. Since 0.6.2 the row's actions no longer cover the
    // badge, so one jump makes the leave point the far corner, and the tooltip's grace area
    // (from that point to its content) still holds the pointer.
    await page.mouse.move(600, 460, { steps: 8 });
    await tooltip.waitFor({ state: 'detached' });
  }

  // The session menu names the action the notification offers, for every session.
  const menuLabel = async (row) => {
    await row.hover();
    await row.getByRole('button', { name: 'Session actions' }).click();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    const labels = await menu.getByRole('menuitem').allInnerTexts();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    // Since 0.6.2 the row's title has a tooltip below it, over the next row. Leave in steps,
    // as a pointer does, so it closes before the next row is hovered.
    await page.mouse.move(600, 460, { steps: 8 });
    await page.waitForFunction(() => !document.querySelector('[role="tooltip"]'));
    return labels.map((label) => label.trim());
  };
  const limited = await menuLabel(rows.nth(0));
  assert.ok(limited.includes('Continue on…'), `menu items: ${limited.join(', ')}`);
  assert.ok(!limited.includes('Move to account…'));
  const plain = await menuLabel(rows.nth(1));
  assert.ok(plain.includes('Continue on…'), `menu items: ${plain.join(', ')}`);
  assert.ok(!plain.includes('Move to account…'));

  // With no other account of its agent, neither the tooltip nor the menu names the action.
  const alone = rows.nth(2).getByRole('img', { name: 'Usage limit reached' });
  await alone.hover();
  const tooltip = page.getByRole('tooltip');
  await tooltip.waitFor();
  assert.equal((await tooltip.innerText()).trim(), 'Usage limit reached');
  // The row's hover ellipsis can cover the badge, so dismiss the tooltip with the keyboard too.
  await page.mouse.move(600, 460);
  await page.keyboard.press('Escape');
  await tooltip.waitFor({ state: 'detached' });
  const lone = await menuLabel(rows.nth(2));
  assert.ok(!lone.includes('Continue on…'), `menu items: ${lone.join(', ')}`);
  assert.ok(!lone.includes('Move to account…'));

  assert.deepEqual(errors, []);
  console.log('Session usage limit badge and menu label check out in both themes.');
} finally {
  await browser.close();
}
