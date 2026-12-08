/* global window, document, requestAnimationFrame, sessionStorage */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The chat's reading position (chat-mode C15) on a synthetic conversation of 5,000 lines: the DOM
// never holds more than 600 items, the item at the reading line moves less than 2 px across every
// older page and across a diagram that renders above it, a reload reopens at the same item through
// a `before` and an `after` page, "Latest" goes back to the newest message, and a reply that arrives
// fades in unless motion is reduced. Set SCREENSHOT_DIR to keep pictures of "Latest".
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/chat-fixture.html?huge', base).href;
const MAX_ITEMS = 600;
const TOLERANCE_PX = 2;

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(fixture);

  const pane = page.locator('[data-chat-pane][data-chat-status="ready"]');
  await pane.waitFor();
  const item = (id) => page.locator(`[data-chat-item="${id}"]`);
  const items = () => page.locator('[data-chat-item]').count();
  const frames = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  /** The top of an item relative to the reading line (the scroller's top edge). */
  const topOf = (id) =>
    page.evaluate((target) => {
      const scroller = document.querySelector('[data-chat-pane]');
      const element = document.querySelector(`[data-chat-item="${target}"]`);
      if (!element) return null;
      return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    }, id);
  /** The first item at the reading line, as the reader sees it. */
  const readingItem = () =>
    page.evaluate(() => {
      const scroller = document.querySelector('[data-chat-pane]');
      const origin = scroller.getBoundingClientRect().top;
      for (const element of document.querySelectorAll('[data-chat-item]')) {
        const rect = element.getBoundingClientRect();
        if (rect.bottom - origin > 0) return element.dataset.chatItem;
      }
      return null;
    });
  const atBottom = () =>
    pane.evaluate(
      (element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 2,
    );
  const scrollTo = async (top) => {
    await pane.evaluate((element, value) => (element.scrollTop = value), top);
    await frames();
  };

  // It opens at the newest message.
  await item('la4999').waitFor();
  await page.waitForFunction(() => {
    const element = document.querySelector('[data-chat-pane]');
    return element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
  });
  assert.ok((await items()) <= MAX_ITEMS);
  assert.equal(await page.locator('[data-chat-latest]').count(), 0, 'no Latest at the bottom');

  // Eight older pages, each read from the top of the window as a reader would. The item at the
  // reading line stays put across every prepend, and the DOM stays within the window.
  const earlier = page.locator('[data-chat-earlier]');
  let diagramChecked = false;
  for (let click = 0; click < 8; click += 1) {
    await scrollTo(0);
    const anchor = await readingItem();
    const before = await topOf(anchor);
    const first = await page.locator('[data-chat-item]').first().getAttribute('data-chat-item');
    // A DOM click, so Playwright does not scroll the button into view first.
    await earlier.evaluate((button) => button.click());
    await page.waitForFunction((previous) => {
      const button = document.querySelector('[data-chat-earlier]');
      const now = document.querySelector('[data-chat-item]')?.dataset.chatItem;
      return now !== previous && (!button || !button.disabled);
    }, first);
    await frames();
    const after = await topOf(anchor);
    assert.ok(
      Math.abs(after - before) < TOLERANCE_PX,
      `older page ${click + 1} moved ${anchor} by ${after - before} px`,
    );
    assert.ok((await items()) <= MAX_ITEMS, `older page ${click + 1} kept the window`);
    if ((await item('la4751').count()) > 0 && !diagramChecked) {
      // The diagram above the reader renders after the prepend and grows its turn.
      await item('la4751').locator('.mermaid-diagram svg').waitFor({ state: 'attached' });
      await frames();
      const grown = await topOf(anchor);
      assert.ok(
        Math.abs(grown - before) < TOLERANCE_PX,
        `the diagram moved ${anchor} by ${grown - before} px`,
      );
      diagramChecked = true;
    }
  }
  assert.ok(diagramChecked, 'the diagram page was read');
  // The window was trimmed at the newest side: Latest and Show newer messages are offered.
  assert.equal(await item('la4999').count(), 0);
  await page.locator('[data-chat-latest]').waitFor();
  await page.locator('[data-chat-newer]').waitFor({ state: 'attached' });

  // A diagram that renders while the reader is below it never moves the reading line either:
  // scroll a little into the window and let content settle.
  await scrollTo(4000);
  const settledAnchor = await readingItem();
  const settledTop = await topOf(settledAnchor);
  await page.waitForTimeout(500);
  assert.ok(Math.abs((await topOf(settledAnchor)) - settledTop) < TOLERANCE_PX);

  if (process.env.SCREENSHOT_DIR) {
    for (const [width, height, label] of [
      [390, 844, 'phone'],
      [1280, 800, 'desktop'],
    ]) {
      await page.setViewportSize({ width, height });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => window.chatFixture.theme(value), theme);
        await page.waitForTimeout(400);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-scroll-latest-${label}-${theme}.png`),
        });
        if (label !== 'desktop') continue;
        // The header and composer bands under a host accent, applied as the app applies it.
        const keys = await page.evaluate(async (value) => {
          const { hostPalette } = await import('/src/features/host/host-palette.ts');
          const { cssTokenReader } = await import('/src/lib/appearance/theme.ts');
          const palette = hostPalette('blue', value, cssTokenReader());
          for (const [key, colour] of Object.entries(palette))
            document.documentElement.style.setProperty(key, colour);
          return Object.keys(palette);
        }, theme);
        await page.waitForTimeout(200);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-scroll-latest-${label}-${theme}-accent.png`),
        });
        await page.evaluate((names) => {
          for (const key of names) document.documentElement.style.removeProperty(key);
        }, keys);
      }
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
  }

  // Reload returns to the same item at the same offset, through the pages around its line.
  await scrollTo(6000);
  await pane.evaluate((element) => (element.scrollTop -= 37));
  await frames();
  const savedItem = await readingItem();
  const savedTop = await topOf(savedItem);
  await page.waitForTimeout(800);
  const stored = await page.evaluate(() => sessionStorage.getItem('puddle.views.chat'));
  assert.ok(stored && stored.includes('"format":1'), 'the position is kept for this tab');
  await page.reload();
  await pane.waitFor();
  await item(savedItem).waitFor({ state: 'attached' });
  await frames();
  const requests = await page.evaluate(() => window.chatFixture.requests());
  assert.equal(requests.length >= 2, true);
  assert.ok(requests[0].after, 'the first request reads from the saved line on');
  assert.equal(requests[1].before, requests[0].after, 'then the page before the same line');
  assert.ok(
    !requests.some((request) => request.before === undefined && request.after === undefined),
    'the newest page is not read',
  );
  const reopened = await topOf(savedItem);
  assert.ok(
    Math.abs(reopened - savedTop) < TOLERANCE_PX,
    `reload moved ${savedItem} by ${reopened - savedTop} px`,
  );
  await page.waitForTimeout(500);
  assert.ok(Math.abs((await topOf(savedItem)) - savedTop) < TOLERANCE_PX, 'and it stays there');
  assert.equal(await atBottom(), false);

  // Latest goes back to the newest message and follows it.
  await page.locator('[data-chat-latest]').click();
  await item('la4999').waitFor({ state: 'attached' });
  await page.waitForFunction(() => {
    const element = document.querySelector('[data-chat-pane]');
    return element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
  });
  await page.locator('[data-chat-latest]').waitFor({ state: 'detached' });
  assert.ok((await items()) <= MAX_ITEMS);

  // A reply that arrives fades in, and the pane follows it.
  const fadeOf = (id) =>
    page.waitForFunction(
      (target) => {
        const element = document.querySelector(`[data-chat-item="${target}"]`);
        return element ? { animations: element.getAnimations().length } : false;
      },
      id,
      { polling: 'raf' },
    );
  await page.evaluate(() => window.chatFixture.append(1));
  const faded = await (await fadeOf('lq5000')).jsonValue();
  assert.equal(faded.animations, 1, 'the new reply fades in');
  await page.waitForFunction(() => {
    const element = document.querySelector('[data-chat-pane]');
    return element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
  });
  // Under reduced motion nothing fades.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => window.chatFixture.append(1));
  const still = await (await fadeOf('la5001')).jsonValue();
  assert.equal(still.animations, 0, 'reduced motion removes the fade');

  assert.deepEqual(errors, []);
  await page.close();

  // At the bottom, a diagram drawn again for a new theme shrinks and regrows the end of the
  // conversation. The browser's clamped scroll arrives after the regrowth and must not read as
  // the reader leaving the bottom.
  const themed = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  themed.on('pageerror', (error) => errors.push(error.message));
  themed.setDefaultTimeout(15000);
  await themed.goto(new URL('/test/dev/chat-fixture.html?long', base).href);
  await themed.locator('[data-chat-item="la699"] .mermaid-diagram svg').waitFor();
  const themedAtBottom = () =>
    themed.waitForFunction(
      () => {
        const element = document.querySelector('[data-chat-pane]');
        return element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
      },
      undefined,
      { timeout: 3000 },
    );
  await themedAtBottom();
  // The race depends on when the diagram lands between frames, so it is given several chances.
  for (const theme of ['light', 'dark', 'light', 'dark', 'light', 'dark', 'light', 'dark']) {
    await themed.evaluate((value) => window.chatFixture.theme(value), theme);
    await themed.waitForTimeout(400);
    await themedAtBottom();
    // A capture between switches, as the screenshot runs take: the race showed up with it.
    await themed.screenshot();
  }
  assert.deepEqual(errors, []);
  await themed.close();
  console.log(
    'The chat keeps its window bounded, its reading line still and its place across a reload.',
  );
} finally {
  await browser.close();
}
