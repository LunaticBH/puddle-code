/* global window, performance */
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
  // the longest wait, never the idle composer it shows between redraws. The redraws come
  // from a 50 ms timer, which a loaded machine can delay past the guard's 200 ms settle
  // gap: the screen then really did settle and `idle` is the right answer. So the page
  // records the largest gap between redraws during the read, and only a read whose
  // redraws all came less than 200 ms apart counts. A loaded run retries, then says
  // plainly that it could not check this step rather than failing on timing.
  const composer = [RULE, '❯ ', RULE, ...footer].join('\r\n');
  const SETTLE_MS = 200;
  let checked = false;
  let largestGap = 0;
  for (let attempt = 0; attempt < 3 && !checked; attempt += 1) {
    const result = await page.evaluate(async (rest) => {
      let last = performance.now();
      let gap = 0;
      const tick = () => {
        const now = performance.now();
        gap = Math.max(gap, now - last);
        last = now;
        window.chatToggleFixture.output(`\x1b[2J\x1b[H✻ Working ${Date.now()}\r\n${rest}`);
      };
      const ticker = setInterval(tick, 50);
      try {
        await new Promise((resolve) => setTimeout(resolve, 200));
        gap = 0;
        last = performance.now();
        const started = performance.now();
        const draft = await window.chatToggleFixture.readDraft();
        const ended = performance.now();
        return { draft, waited: ended - started, gap: Math.max(gap, ended - last) };
      } finally {
        clearInterval(ticker);
      }
    }, composer);
    largestGap = result.gap;
    if (result.gap >= SETTLE_MS) continue;
    checked = true;
    assert.deepEqual(result.draft, { state: 'unknown' }, 'A changing screen reads unknown');
    assert.ok(result.waited >= 900, 'The guard waited for the screen to settle');
  }
  if (!checked) {
    console.log(
      `Not checked: a changing screen. Redraws came up to ${Math.round(largestGap)} ms apart.`,
    );
  }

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
