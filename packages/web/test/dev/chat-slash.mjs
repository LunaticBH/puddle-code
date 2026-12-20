/* global window, document, MutationObserver */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { screenshotPath } from './screenshot-path.mjs';

// A message sent as a slash command (F2), on the chat fixture's `?slash` conversation: two
// messages sent from the chat are pending, a slash command with arguments and a plain message
// that starts with a slash. When Claude records the command as a `command` entry, its bubble
// goes in the same render as the command's grey line: no moment shows both, the composer band
// does not move and the pane stays at the newest message. The plain message settles on its user
// entry the same way. Synthetic data only. Runs in light and dark. Set SCREENSHOT_DIR to keep a
// picture before and after.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const browser = await chromium.launch({ headless: true });
const SKILL = '/puddle-history search cache decision';
const PLAIN = '/etc/hosts has a stray line';

const shot = async (page, name) => {
  if (!shots) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: screenshotPath(name) });
};

/**
 * Records, on every change, whether the bubble `id` and the record that answers it (a selector
 * and the text it must hold) are in the page at once.
 */
const watchBoth = (page, id, selector, text) =>
  page.evaluate(
    ([bubble, record, words]) => {
      window.bothSeen = 0;
      const check = () => {
        const pending = document.querySelector(`[data-chat-pending-item="${bubble}"]`);
        const shown = [...document.querySelectorAll(record)].some((node) =>
          node.textContent.includes(words),
        );
        if (pending && shown) window.bothSeen += 1;
      };
      window.bothObserver?.disconnect();
      window.bothObserver = new MutationObserver(check);
      window.bothObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    },
    [id, selector, text],
  );

const atBottom = (page) =>
  page
    .waitForFunction(
      () => {
        const pane = document.querySelector('[data-chat-pane]');
        return pane && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 2;
      },
      undefined,
      { timeout: 3000 },
    )
    .then(
      () => true,
      () => false,
    );

try {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(new URL('/test/dev/chat-fixture.html?slash', base).href);
    await page
      .locator('[data-chat-pane][data-chat-status="ready"]')
      .waitFor()
      .catch((error) => {
        throw new Error(`The chat did not load: ${errors.join('; ') || error.message}`);
      });
    const call = (name, ...args) =>
      page.evaluate(([method, rest]) => window.chatFixture[method](...rest), [name, args]);
    await call('theme', theme);
    await call('update', { status: 'running' });

    const skill = page.locator('[data-chat-pending-item="slash-skill"]');
    const plain = page.locator('[data-chat-pending-item="slash-plain"]');
    await skill.waitFor();
    await plain.waitFor();
    assert.equal(await skill.getAttribute('data-chat-pending-state'), 'sending');
    assert.equal(await plain.getAttribute('data-chat-pending-state'), 'sending');
    await shot(page, `chat-slash-pending-${theme}.png`);

    // Claude records the slash command as a command entry, and replies.
    await watchBoth(page, 'slash-skill', '[data-chat-item-kind="command"]', SKILL);
    const band = page.locator('[data-chat-composer]');
    const bandBefore = await band.boundingBox();
    await call('slash', 'skill');
    const command = page.locator('[data-chat-item-kind="command"]');
    await command.waitFor();
    await page.getByText('An earlier chat chose to keep the cache per account.').waitFor();
    assert.equal(await skill.count(), 0, 'The slash command’s bubble settles');
    assert.equal(await command.count(), 1, 'The command shows once');
    assert.ok(
      (await command.textContent()).trim().startsWith(SKILL),
      'The command’s line holds its name and arguments',
    );
    assert.equal(await page.evaluate(() => window.bothSeen), 0, 'No moment shows both');
    const bandAfter = await band.boundingBox();
    assert.ok(Math.abs(bandAfter.y - bandBefore.y) <= 0.5, 'The composer band does not move');
    assert.ok(await atBottom(page), 'The pane stays at the newest message');
    assert.equal(await plain.getAttribute('data-chat-pending-state'), 'sending');

    // The plain message that starts with a slash settles on its user entry.
    await watchBoth(page, 'slash-plain', '[data-chat-item-kind="user"]', PLAIN);
    await call('slash', 'plain');
    await page.locator('[data-chat-item-kind="user"]').filter({ hasText: PLAIN }).waitFor();
    assert.equal(await plain.count(), 0, 'The plain message’s bubble settles');
    assert.equal(
      await page.locator('[data-chat-item-kind="user"]').filter({ hasText: PLAIN }).count(),
      1,
      'The plain message shows once',
    );
    assert.equal(await page.evaluate(() => window.bothSeen), 0, 'No moment shows both');
    assert.equal(await page.locator('[data-chat-pending-item]').count(), 0);
    await shot(page, `chat-slash-settled-${theme}.png`);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(
      `chat slash ${theme}: a slash command and a plain message settle once, ` +
        'in the same render as their records',
    );
  }
} finally {
  await browser.close();
}
