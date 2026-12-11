/* global window, getComputedStyle */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The chat's markers (chat-mode C12) on a short synthetic conversation, with a recording fixture
// socket behind the real WebSocket manager. Every kind shows in transcript order as one quiet
// line with a glyph and its time in the tooltip, with no border or fill, brightening on hover. The
// conflict copy note names the kept copy. A `/clear` recorded with no new line arrives with one
// pull and shows last. A command the switch cut short reads as stopped (K15). Set SCREENSHOT_DIR to keep one picture per theme and width.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const expected = [
  ['resume', 'Continued from an earlier conversation after /resume'],
  ['compaction', 'Conversation compacted'],
  ['summary', 'Summary of the earlier conversation'],
  ['account', 'Moved from Work to Home'],
  ['resumed', 'Resumed'],
];
try {
  for (const [width, height, label] of [
    [1280, 800, 'desktop'],
    [390, 844, 'phone'],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(new URL('/test/dev/chat-fixture.html?markers&live', base).href);
    await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
    const fixture = (name, ...args) =>
      page.evaluate(([call, values]) => window.chatFixture[call](...values), [name, args]);
    const markers = () =>
      page
        .locator('[data-chat-marker]')
        .evaluateAll((nodes) => nodes.map((node) => [node.dataset.chatMarker, node.textContent]));

    // Every marker, in order, between the right messages.
    await page.waitForFunction((count) => {
      return window.document.querySelectorAll('[data-chat-marker]').length === count;
    }, expected.length);
    assert.deepEqual(await markers(), expected);
    const order = await page
      .locator('[data-chat-turn]')
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          node.dataset.chatTurnRole === 'divider'
            ? node.querySelector('[data-chat-marker]').dataset.chatMarker
            : node.dataset.chatTurnRole,
        ),
      );
    assert.deepEqual(order, [
      'resume',
      'user',
      'assistant',
      'user',
      'assistant',
      'compaction',
      'account',
      'user',
      'assistant',
      'resumed',
      'user',
      'assistant',
    ]);
    // A command the account switch cut short reads as stopped in the existing quiet line, and
    // the host's tail, which still lists it open, raises no permission banner (K15).
    const cut = page.locator('[data-chat-tool="mt3"]');
    assert.equal(await cut.getAttribute('data-chat-tool-state'), 'stopped');
    assert.match(await cut.textContent(), /sleep 40\. Stopped/);
    assert.equal(await page.locator('[data-chat-attention]').count(), 0);
    assert.equal(await page.locator('[data-chat-status-line="tool"]').count(), 0);

    // Accounts by label only, and the summary text stays out of the line.
    assert.equal(await page.getByText('Synthetic summary').count(), 0);

    // Each marker has its time in the tooltip, a glyph hidden from screen readers, and no box.
    const first = page.locator('[data-chat-marker]').first();
    assert.ok((await first.getAttribute('title'))?.match(/\d/), 'the time is in the tooltip');
    assert.equal(await first.locator('svg[aria-hidden="true"]').count(), 1);
    const style = await first.evaluate((node) => {
      const css = getComputedStyle(node);
      return {
        border: css.borderTopWidth,
        background: css.backgroundColor,
        colour: css.color,
      };
    });
    assert.equal(style.border, '0px');
    assert.match(style.background, /rgba\(0, 0, 0, 0\)|transparent/);
    await first.hover();
    await page.waitForTimeout(200);
    const hovered = await first.evaluate((node) => getComputedStyle(node).color);
    assert.notEqual(hovered, style.colour, 'a marker brightens on hover');
    await page.mouse.move(0, 0);

    // The conflict copy kept beside the transcript is named once.
    assert.equal(
      await page.locator('[data-chat-conflict-copies]').textContent(),
      'An earlier copy of this conversation is kept beside it: work.',
    );

    // A marker line wraps at phone width rather than losing its end.
    const fits = await first.evaluate((node) => node.scrollWidth <= node.clientWidth + 1);
    assert.ok(fits, 'the whole marker line is shown');

    if (process.env.SCREENSHOT_DIR) {
      const pane = page.locator('[data-chat-pane]');
      for (const theme of ['light', 'dark']) {
        await fixture('theme', theme);
        await page.waitForTimeout(300);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-markers-${label}-${theme}.png`),
        });
        await pane.evaluate((element) => (element.scrollTop = 0));
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-markers-top-${label}-${theme}.png`),
        });
        await pane.evaluate((element) => (element.scrollTop = element.scrollHeight));
      }
    }

    // A `/clear` recorded with no new line: one pull, and the marker shows last.
    await page.waitForFunction(() =>
      window.chatFixture.sent().some((message) => message.t === 'subscribe-transcript'),
    );
    const pullsBefore = (await fixture('requests')).filter((query) => query.after).length;
    const items = await page.locator('[data-chat-item]').count();
    await fixture('mark');
    await page.waitForFunction(
      (count) => window.document.querySelectorAll('[data-chat-marker]').length === count,
      expected.length + 1,
    );
    assert.deepEqual((await markers()).at(-1), [
      'clear',
      'Continued in a new conversation after /clear',
    ]);
    const pullsAfter = (await fixture('requests')).filter((query) => query.after).length;
    assert.equal(pullsAfter, pullsBefore + 1, 'one pull for the marker');
    assert.equal(await page.locator('[data-chat-item]').count(), items + 1, 'no entry added');
    const last = await page
      .locator('[data-chat-turn]')
      .last()
      .evaluate((node) => node.dataset.chatTurnRole);
    assert.equal(last, 'divider');

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('The chat shows every marker in place, quietly, and a recorded switch live.');
} finally {
  await browser.close();
}
