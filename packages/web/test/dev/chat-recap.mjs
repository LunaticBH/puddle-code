/* global window, document, getComputedStyle */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The recap note (fork 119, finding R4), on the chat fixture's `?switch` conversation: an automatic
// switch whose target first wrote Claude Code's recap of where things stood, then the continue
// message and a reply. The recap reads as one quiet line with its whole text, at its place after
// the marker, with no box and no border, in the chat's muted secondary colour. No row says a
// record is not shown, the continue message stays folded into the marker, and no bubble of the
// owner shows it. Synthetic data only. Runs in light and dark. Set SCREENSHOT_DIR to keep a picture
// of each theme.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const browser = await chromium.launch({ headless: true });
const RECAP =
  'The session list was split into a row, a group and a rail. Moving the shared parts into one module was asked for next and has not started. The old file names are to be kept.';

try {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(new URL('/test/dev/chat-fixture.html?switch', base).href);
    await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
    const call = (name, ...args) =>
      page.evaluate(([method, rest]) => window.chatFixture[method](...rest), [name, args]);
    await call('theme', theme);
    await call('update', { status: 'running', limit_reached_at: null });
    await call('recapped');

    const recap = page.locator('[data-chat-item-kind="recap"]');
    await page
      .getByText('under the old file names')
      .waitFor()
      .catch(async (error) => {
        const shown = await page.locator('[data-chat-pane]').innerText();
        throw new Error(`The reply did not show: ${errors.join('; ') || error.message}\n${shown}`);
      });
    await recap.waitFor();
    assert.equal(await recap.count(), 1, 'One recap note');
    assert.equal((await recap.textContent()).trim(), `Recap: ${RECAP}`);

    const look = await recap.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        tag: node.tagName,
        border: [
          style.borderTopWidth,
          style.borderRightWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
        ],
        background: style.backgroundColor,
        whiteSpace: style.whiteSpace,
        overflow: style.textOverflow,
        lines: Math.round(node.getBoundingClientRect().height / parseFloat(style.lineHeight)),
        className: node.className,
      };
    });
    assert.deepEqual(look.border, ['0px', '0px', '0px', '0px'], 'No border');
    assert.equal(look.background, 'rgba(0, 0, 0, 0)', 'No box behind it');
    assert.notEqual(look.overflow, 'ellipsis', 'Not cut to one line');
    assert.ok(look.className.split(/\s+/).includes('chat-secondary'), look.className);
    assert.ok(look.lines >= 1, `Lines: ${look.lines}`);

    // Same colour as another muted secondary line of the chat: the shared token, no literal.
    const colours = await page.evaluate(() => {
      const recapNode = document.querySelector('[data-chat-item-kind="recap"]');
      const probe = document.createElement('p');
      probe.className = 'chat-secondary';
      recapNode.parentElement.append(probe);
      const pair = [getComputedStyle(recapNode).color, getComputedStyle(probe).color];
      probe.remove();
      return pair;
    });
    assert.equal(colours[0], colours[1], 'The recap uses the chat secondary colour');

    const text = await page.locator('[data-chat-pane]').innerText();
    assert.doesNotMatch(text, /not shown/, 'No row says a record is not shown');

    // The recap stands after the marker and before the reply, in reading order.
    const order = await page.evaluate(() => {
      const nodes = [
        document.querySelector('[data-chat-marker="account"]'),
        document.querySelector('[data-chat-item-kind="recap"]'),
        [...document.querySelectorAll('[data-chat-item]')].find((node) =>
          node.textContent.includes('under the old file names'),
        ),
      ];
      return nodes.map((node) => (node ? Math.round(node.getBoundingClientRect().top) : null));
    });
    assert.ok(
      order.every((top) => top !== null) && order[0] < order[1] && order[1] < order[2],
      String(order),
    );

    // The continue message folded into the marker: no bubble of the owner shows it.
    const marker = page.locator('[data-chat-marker="account"]');
    assert.match((await marker.getAttribute('title')) ?? '', /Puddle sent “Continue\.”/);
    const users = await page
      .locator('[data-chat-turn-role="user"]')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()));
    assert.ok(
      users.every((text) => !text.includes('Continue.')),
      'The continue message is not shown as the owner',
    );

    if (shots) {
      await page.waitForTimeout(300);
      await recap.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shots, `chat-recap-${theme}.png`) });
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`recap note ${theme}: one wrapping line, no border, no box, folded message`);
  }
} finally {
  await browser.close();
}
