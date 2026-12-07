/* global document, getComputedStyle, navigator, requestAnimationFrame, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// Code blocks in the chat (chat-mode C14) on a short synthetic conversation. A TypeScript block is
// coloured by Monaco's tokenisers with the editor theme's colours, and its text is still exactly
// the source. Its Copy action is reached with Tab, works with Enter and copies the exact code, as
// does the action of a block whose tabs, trailing spaces and entities must survive. An unknown
// language and a block over 2,000 lines stay plain. Code inside thinking is coloured too. On a touch
// screen Copy is at least 32 pixels tall. Set
// SCREENSHOT_DIR to keep one picture per theme and width.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
// The Copy action's text size with a mouse, which a touch screen keeps.
let mouseFontSize = '';
try {
  for (const [width, height, label] of [
    [1280, 800, 'desktop'],
    [390, 844, 'phone'],
  ]) {
    const context = await browser.newContext({ viewport: { width, height } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(base).origin,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(new URL('/test/dev/chat-fixture.html?code', base).href);
    await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
    const fixture = (name, ...args) =>
      page.evaluate(([call, values]) => window.chatFixture[call](...values), [name, args]);
    const samples = await fixture('code');
    const pane = page.locator('[data-chat-pane]');
    // The reply's own blocks, not those inside thinking.
    const blocks = page.locator(
      '[data-chat-item-kind="assistant"] [data-chat-code]:not(details *)',
    );
    await blocks.first().waitFor();
    // Thinking stays closed, so its block is not in the page yet.
    assert.equal(await page.locator('[data-chat-code]').count(), 4);
    assert.equal(await blocks.count(), 4);
    const ts = blocks.first();
    assert.equal(await ts.getAttribute('data-chat-code-language'), 'ts');
    const exact = blocks.nth(1);
    const unknown = page.locator('[data-chat-code][data-chat-code-language="not-a-language"]');
    const long = page.locator('[data-chat-code][data-chat-code-language="python"]');
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    const colourOf = (variable) =>
      page.evaluate((name) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${name})`;
        document.body.append(probe);
        const colour = getComputedStyle(probe).color;
        probe.remove();
        return colour;
      }, variable);

    // The TypeScript block is coloured once it is in view, and still reads as its source.
    await ts.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await ts.locator('pre[data-chat-code-state="coloured"]').waitFor();
    assert.equal(await ts.locator('code').evaluate((node) => node.textContent), samples.ts);
    const keyword = ts.locator('.chat-code-keyword', { hasText: 'export' }).first();
    assert.equal(
      await keyword.evaluate((node) => getComputedStyle(node).color),
      await colourOf('--ansi-blue'),
    );
    const comment = ts.locator('.chat-code-comment').first();
    assert.equal(await comment.innerText(), '// Splits a pane in two.');
    assert.equal(await comment.evaluate((node) => getComputedStyle(node).fontStyle), 'italic');
    assert.ok((await ts.locator('.chat-code-string').count()) >= 2, 'strings are coloured');
    assert.equal(await ts.locator('.chat-code-header').innerText(), 'ts\nCopy');

    // An unknown language and a block over 2,000 lines stay plain, even in view. Each is scrolled
    // into view and given two frames for its observer to fire. Opening the thinking then colours its
    // block, and blocks are coloured one at a time in order, so once that block is coloured any
    // colouring the plain blocks asked for has settled.
    const frames = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
    await unknown.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await frames();
    await long.evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await frames();
    const thinking = page.locator('details[data-chat-segment="thinking"]');
    await thinking.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await thinking.locator(':scope > summary').click();
    // Code inside thinking is coloured the same way once the thinking is opened.
    const thought = thinking.locator('[data-chat-code][data-chat-code-language="ts"]');
    await thought.locator('pre[data-chat-code-state="coloured"]').waitFor();
    assert.equal(
      await thought.locator('code').evaluate((node) => node.textContent),
      samples.thinking,
    );
    for (const plain of [unknown, long, exact]) {
      assert.equal(await plain.locator('pre').getAttribute('data-chat-code-state'), 'plain');
      assert.equal(await plain.locator('code span').count(), 0);
    }
    assert.equal(
      await unknown.locator('code').evaluate((node) => node.textContent),
      samples.unknown,
    );
    // A block with no language shows no name, only its Copy action.
    assert.equal(await exact.locator('.chat-code-header').innerText(), 'Copy');
    assert.equal(await exact.locator('code').evaluate((node) => node.textContent), samples.exact);

    // The Copy action is reached with Tab from the message above it and copies with Enter.
    await ts.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.locator('[data-chat-item-kind="user"]').first().click();
    const copyTs = ts.locator('[data-chat-code-copy]');
    let reached = false;
    for (let presses = 0; presses < 20 && !reached; presses += 1) {
      await page.keyboard.press('Tab');
      reached = await copyTs.evaluate((node) => node === document.activeElement);
    }
    assert.ok(reached, 'Tab reaches the Copy action');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.textContent === 'Copied', undefined, {
      timeout: 3000,
    });
    // Read before the clipboard: "Copied" reads "Copy" again after two seconds.
    assert.equal(await copyTs.getAttribute('aria-label'), 'Copied');
    assert.equal(await clipboard(), samples.ts);

    // The block whose whitespace and entities must survive copies exactly too.
    await exact.locator('[data-chat-code-copy]').click();
    await exact.locator('[data-chat-code-copy][aria-label="Copied"]').waitFor();
    assert.equal(await clipboard(), samples.exact);

    // The action has no border and changes its fill on hover.
    const copyExact = exact.locator('[data-chat-code-copy]');
    await page.mouse.move(0, 0);
    await page.waitForTimeout(200);
    const rest = await copyExact.evaluate((node) => {
      const css = getComputedStyle(node);
      return { border: css.borderTopWidth, background: css.backgroundColor };
    });
    assert.equal(rest.border, '0px');
    await copyExact.hover();
    await page.waitForTimeout(250);
    assert.notEqual(
      await copyExact.evaluate((node) => getComputedStyle(node).backgroundColor),
      rest.background,
      'Copy changes its fill on hover',
    );
    assert.equal(await copyExact.evaluate((node) => getComputedStyle(node).cursor), 'pointer');
    mouseFontSize = await copyExact.evaluate((node) => getComputedStyle(node).fontSize);
    await page.mouse.move(0, 0);

    // Nothing scrolls sideways: a long line scrolls inside its own block.
    const overflow = await page.evaluate(() => {
      const element = document.querySelector('[data-chat-pane]');
      return {
        page: document.scrollingElement.scrollWidth - window.innerWidth,
        pane: element.scrollWidth - element.clientWidth,
      };
    });
    assert.ok(overflow.page <= 0 && overflow.pane <= 0, `overflow ${JSON.stringify(overflow)}`);

    if (process.env.SCREENSHOT_DIR) {
      for (const theme of ['light', 'dark']) {
        await fixture('theme', theme);
        await page.waitForTimeout(300);
        await ts.evaluate((element) => element.scrollIntoView({ block: 'start' }));
        await pane.evaluate((element) => (element.scrollTop -= 80));
        await ts.locator('pre[data-chat-code-state="coloured"]').waitFor();
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-code-${label}-${theme}.png`),
        });
      }
    }

    assert.deepEqual(errors, []);
    await context.close();
  }

  // On a touch screen at phone width, Copy is at least 32 pixels tall, so a thumb lands on it and
  // not on the code beside it. Its text keeps the same size.
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const touchPage = await touch.newPage();
  touchPage.setDefaultTimeout(15000);
  await touchPage.goto(new URL('/test/dev/chat-fixture.html?code', base).href);
  await touchPage.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
  assert.ok(
    await touchPage.evaluate(() => window.matchMedia('(pointer: coarse)').matches),
    'the touch context has a coarse pointer',
  );
  const touchCopy = touchPage.locator('[data-chat-code] [data-chat-code-copy]').first();
  await touchCopy.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const box = await touchCopy.boundingBox();
  assert.ok(box && box.height >= 32, `Copy is ${box?.height}px tall on a touch screen`);
  assert.equal(await touchCopy.evaluate((node) => getComputedStyle(node).fontSize), mouseFontSize);
  if (process.env.SCREENSHOT_DIR) {
    for (const theme of ['light', 'dark']) {
      await touchPage.evaluate((value) => window.chatFixture.theme(value), theme);
      await touchPage.waitForTimeout(300);
      await touchPage.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `chat-code-touch-${theme}.png`),
      });
    }
  }
  await touch.close();
  console.log('Code blocks are coloured, stay exact and copy their code by keyboard.');
} finally {
  await browser.close();
}
