/* global window */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

// The fail-closed draft guard (chat-mode C16a) wired to the real warm terminal behind the chat:
// the reader registered by Terminal.tsx reads Claude's composer from the live xterm, answers
// `unknown` for a dialog, waits for a changing screen to settle, and answers `unknown` while
// the terminal re-attaches after the socket drops. The screens are synthetic guesses until
// facts R9 and R19. No screenshots: nothing here changes how the page looks.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/chat-toggle-fixture.html', base).href;
const RULE = '─'.repeat(80);
const screen = (lines) => `\x1b[2J\x1b[H${lines.join('\r\n')}`;
const reply = ['⏺ A synthetic reply.', ''];
const footer = ['\x1b[2m  ? for shortcuts\x1b[22m'];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture);
  await page.waitForFunction(() => window.chatToggleFixture !== undefined);
  const agent = await page.evaluate(() => window.chatToggleFixture.agent);
  await page.locator(`[data-chat-pane="${agent}"]`).waitFor();
  // The warm terminal attaches as an observer and gets its replay.
  await page.waitForFunction(
    (id) =>
      window.chatToggleFixture
        .sent()
        .some((message) => message.t === 'attach' && message.session === id),
    agent,
  );
  const output = (data) => page.evaluate((text) => window.chatToggleFixture.output(text), data);
  const read = () => page.evaluate(() => window.chatToggleFixture.readDraft());

  // The replay is not Claude's composer.
  assert.deepEqual(await read(), { state: 'unknown' }, 'The replayed screen is not the composer');

  await output(screen([...reply, RULE, '❯ ', RULE, ...footer]));
  assert.deepEqual(await read(), { state: 'idle' }, 'An empty composer reads idle');

  await output(screen([...reply, RULE, '❯ half a thought', RULE, ...footer]));
  assert.deepEqual(await read(), { state: 'draft', text: 'half a thought' });

  const dialog = [' Bash command', '   ls', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
  await output(screen([...reply, RULE, ...dialog]));
  assert.deepEqual(await read(), { state: 'unknown' }, 'A dialog reads unknown');

  // A composer that keeps being redrawn (a spinner above it) never settles: unknown after
  // the longest wait, never the idle composer it shows between redraws.
  const composer = [RULE, '❯ ', RULE, ...footer].join('\r\n');
  await page.evaluate((rest) => {
    window.chatGuardTicker = setInterval(
      () => window.chatToggleFixture.output(`\x1b[2J\x1b[H✻ Working ${Date.now()}\r\n${rest}`),
      50,
    );
  }, composer);
  await page.waitForTimeout(200);
  const started = Date.now();
  assert.deepEqual(await read(), { state: 'unknown' }, 'A changing screen reads unknown');
  assert.ok(Date.now() - started >= 900, 'The guard waited for the screen to settle');
  await page.evaluate(() => clearInterval(window.chatGuardTicker));

  // An idle composer drawn after the socket drops is not trusted until the re-attach replays.
  await output(screen([...reply, RULE, '❯ ', RULE, ...footer]));
  assert.deepEqual(await read(), { state: 'idle' });
  const attaches = async () =>
    (await page.evaluate(() => window.chatToggleFixture.sent())).filter(
      (message) => message.t === 'attach' && message.session === agent,
    ).length;
  const before = await attaches();
  await page.evaluate(() => window.chatToggleFixture.drop());
  assert.deepEqual(await read(), { state: 'unknown' }, 'A dropped socket reads unknown');
  await page.waitForFunction(
    ([id, count]) =>
      window.chatToggleFixture
        .sent()
        .filter((message) => message.t === 'attach' && message.session === id).length > count,
    [agent, before],
  );
  // The re-attach replays the synthetic screen, which is not the composer.
  assert.deepEqual(await read(), { state: 'unknown' });
  await output(screen([...reply, RULE, '❯ ', RULE, ...footer]));
  assert.deepEqual(await read(), { state: 'idle' }, 'The composer reads idle after the replay');

  assert.deepEqual(errors, []);
  console.log('The draft guard reads the warm terminal and fails closed.');
} finally {
  await browser.close();
}
