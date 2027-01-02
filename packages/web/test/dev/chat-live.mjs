/* global window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The live chat (chat-mode C11, fork protocol 57) on the long synthetic conversation, with a
// recording fixture socket behind the real WebSocket manager. The chat subscribes to the
// transcript, each `transcript-changed` pulls the new lines once and the list follows at the
// bottom, a reader scrolled up keeps their place, a 1012 close re-subscribes and catches up with
// one pull, `transcript-reset` reloads, and a refused subscription falls back to the activity on
// the status stream. Set SCREENSHOT_DIR to keep one picture per theme and width.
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
    await page.goto(new URL('/test/dev/chat-fixture.html?long&live', base).href);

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
        { timeout: 3000 },
      );
    const fixture = (name, ...args) =>
      page.evaluate(([call, values]) => window.chatFixture[call](...values), [name, args]);
    const afterPulls = async () =>
      (await fixture('requests')).filter((query) => query.after !== undefined).length;
    const subscriptions = async () =>
      (await fixture('sent')).filter((message) => message.t === 'subscribe-transcript');
    await waitAtBottom();

    // The chat subscribed to its transcript once.
    const session = await page.evaluate(() => window.chatFixtureMount.session);
    assert.deepEqual(await subscriptions(), [{ t: 'subscribe-transcript', session }]);

    // A change hint pulls the new lines once and the list follows at the bottom.
    let pulls = await afterPulls();
    await fixture('append', 2);
    await item('la701').waitFor();
    await waitAtBottom();
    assert.equal(await afterPulls(), pulls + 1, 'one pull per hint');
    // The completed reply is announced politely, once.
    await page.waitForFunction(
      () =>
        window.document.querySelector('[data-chat-announcement]')?.textContent === 'Claude replied',
    );

    if (process.env.SCREENSHOT_DIR) {
      for (const theme of ['light', 'dark']) {
        await fixture('theme', theme);
        await page.waitForTimeout(300);
        await waitAtBottom();
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-live-${label}-${theme}.png`),
        });
      }
    }

    // A reader scrolled up keeps their place while new lines arrive below.
    await pane.evaluate((element) => (element.scrollTop = element.scrollHeight / 2));
    await page.waitForTimeout(100);
    const held = await pane.evaluate((element) => element.scrollTop);
    await fixture('append', 2);
    await item('la703').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await atBottom(), false, 'the reader was not pulled down');
    assert.ok(
      Math.abs((await pane.evaluate((element) => element.scrollTop)) - held) <= 2,
      'the reader stays where they were',
    );

    // Back at the bottom, then the gateway drops the socket (1012, as on a resume). Lines
    // written meanwhile arrive with one pull once the chat has subscribed again.
    await pane.evaluate((element) => (element.scrollTop = element.scrollHeight));
    await waitAtBottom();
    pulls = await afterPulls();
    const sockets = await fixture('sockets');
    await fixture('drop');
    await fixture('appendQuietly', 2);
    await page.waitForFunction((count) => window.chatFixture.sockets() > count, sockets);
    await item('la705').waitFor();
    await waitAtBottom();
    assert.equal((await subscriptions()).length, 2, 'subscribed again after the reconnect');
    assert.equal(await afterPulls(), pulls + 1, 'one catch-up pull');

    // A reset reloads the newest page of what the transcript now holds.
    await fixture('replace', 6);
    await item('ra5').waitFor();
    assert.equal(await item('la705').count(), 0, 'the old conversation is gone');
    await waitAtBottom();

    // A host already following 64 sessions refuses the subscription after the next reconnect.
    // The refusal names the session, raises no toast, and the chat falls back to the activity
    // on the status stream until it is followed again.
    await fixture('refuse');
    const before = await fixture('sockets');
    await fixture('drop');
    await page.waitForFunction((count) => window.chatFixture.sockets() > count, before);
    await page.waitForFunction(
      () =>
        window.chatFixture.sent().filter((message) => message.t === 'subscribe-transcript')
          .length === 3,
    );
    await page.waitForTimeout(200);
    await fixture('appendQuietly', 2);
    pulls = await afterPulls();
    await fixture('hint');
    await item('ra7').waitFor();
    assert.equal(await afterPulls(), pulls + 1, 'the activity pulls once while refused');
    assert.equal(await page.locator('[data-sonner-toast]').count(), 0, 'no toast for a refusal');

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('The chat follows its transcript live, catches up after a reconnect and reloads.');
} finally {
  await browser.close();
}
