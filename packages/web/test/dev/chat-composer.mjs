/* global window, document */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// Sending from the chat (chat-mode C16b) in the real Workspace with the warm terminal behind it:
// one Send is one `stdin` write with paste brackets and Enter, a dialog on the terminal's screen
// blocks Enter in the composer, a terminal draft offers "Send after it", a status flip to
// `starting` disables Send and keeps the draft, and Stop writes ESC alone. The screens are
// synthetic guesses until facts R9 and R19.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/chat-toggle-fixture.html', base).href;
const RULE = '─'.repeat(80);
// Claude turns bracketed paste on; the composer's paste goes through xterm's own encoder.
const screen = (lines) => `\x1b[?2004h\x1b[2J\x1b[H${lines.join('\r\n')}`;
const reply = ['⏺ A synthetic reply.', ''];
const footer = ['\x1b[2m  ? for shortcuts\x1b[22m'];
const idle = screen([...reply, RULE, '❯ ', RULE, ...footer]);
const PASTE = (text) => `\x1b[200~${text}\x1b[201~\r`;

async function open(viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture);
  await page.waitForFunction(() => window.chatToggleFixture !== undefined);
  const agent = await page.evaluate(() => window.chatToggleFixture.agent);
  await page.locator(`[data-chat-pane="${agent}"]`).waitFor();
  await page.waitForFunction(
    (id) =>
      window.chatToggleFixture
        .sent()
        .some((message) => message.t === 'attach' && message.session === id),
    agent,
  );
  return { context, page, errors, agent };
}

try {
  const { context, page, errors, agent } = await open({ width: 1440, height: 900 });
  const call = (name, ...args) =>
    page.evaluate(([method, rest]) => window.chatToggleFixture[method](...rest), [name, args]);
  const writes = () => call('writes');
  const field = page.locator(`[data-chat-composer="${agent}"] [data-chat-composer-field]`);
  const send = page.locator(`[data-chat-composer="${agent}"] [data-chat-send]`);
  const reason = page.locator(`[data-chat-composer="${agent}"] [data-chat-send-reason]`);
  await field.waitFor();

  // Before Claude's composer is on screen, Send stays closed and says why. While Claude waits,
  // the waiting banner says it (C17), and the composer does not repeat it.
  const banner = page.locator('[data-chat-attention="waiting"]');
  await field.fill('Hello from the chat');
  await banner.filter({ hasText: 'Claude is waiting in the terminal.' }).waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.equal(await reason.count(), 0, 'The composer does not repeat the banner');
  assert.equal(
    await banner.locator('[data-chat-attention-action]').count(),
    1,
    'Show terminal is offered beside the reason',
  );

  // Claude's idle composer: Send opens, Enter writes once, with paste brackets and Enter.
  await call('output', idle);
  await page.waitForFunction(
    (id) => !document.querySelector(`[data-chat-composer="${id}"] [data-chat-send]`).disabled,
    agent,
  );
  await field.press('Enter');
  await page.waitForFunction(() => window.chatToggleFixture.writes().length === 1);
  assert.deepEqual(await writes(), [PASTE('Hello from the chat')]);
  assert.equal(await field.inputValue(), '', 'The text left the field');
  const bubble = page.locator('[data-chat-pending-item]');
  assert.equal(await bubble.count(), 1, 'The message waits in a pending bubble');
  assert.equal(await bubble.getAttribute('data-chat-pending-state'), 'sending');
  assert.match(await bubble.textContent(), /Hello from the chat/);

  // Shift+Enter adds a line, and the two lines go in one write.
  await call('output', idle);
  await field.click();
  await page.keyboard.type('line one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('line two');
  assert.equal(await field.inputValue(), 'line one\nline two');
  await page.waitForFunction(
    (id) => !document.querySelector(`[data-chat-composer="${id}"] [data-chat-send]`).disabled,
    agent,
  );
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.chatToggleFixture.writes().length === 2);
  const [, second] = await writes();
  assert.ok(second.startsWith('\x1b[200~line one') && second.endsWith('line two\x1b[201~\r'));

  // A dialog on the terminal's screen: Enter in the composer writes nothing.
  const dialog = [' Bash command', '   ls', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
  await call('output', screen([...reply, RULE, ...dialog]));
  await field.fill('Should not reach the dialog');
  await banner.waitFor();
  await field.press('Enter');
  await page.waitForTimeout(1500);
  assert.equal((await writes()).length, 2, 'Nothing was written into the dialog');
  assert.equal(await field.inputValue(), 'Should not reach the dialog');

  // Bracketed paste off: lines would arrive as separate messages, so nothing is written and the
  // text comes back to the field with the refusal.
  await call('output', `${idle}\x1b[?2004l`);
  await field.fill('first line\nsecond line');
  await page.waitForFunction(
    (id) => !document.querySelector(`[data-chat-composer="${id}"] [data-chat-send]`).disabled,
    agent,
  );
  await send.click();
  const note = page.locator(`[data-chat-composer="${agent}"] [data-chat-composer-note]`);
  await note.filter({ hasText: 'not taking pasted lines as one message' }).waitFor();
  assert.equal((await writes()).length, 2, 'Nothing was written without paste brackets');
  assert.equal(await field.inputValue(), 'first line\nsecond line', 'The text came back');
  assert.equal(await page.locator('[data-chat-pending-item]').count(), 2, 'No bubble was left');

  // A half-typed draft in the terminal blocks too, and "Send after it" sends once after it.
  await call('output', screen([...reply, RULE, '❯ half a thought', RULE, ...footer]));
  await reason.filter({ hasText: 'holds text you have not sent' }).waitFor();
  assert.equal(await send.isDisabled(), true);
  await field.fill('the rest');
  await reason.locator('[data-chat-send-action="send-after"]').click();
  await page.waitForFunction(() => window.chatToggleFixture.writes().length === 3);
  assert.equal((await writes())[2], PASTE(' the rest'));

  // A status flip to `starting` closes Send and keeps the draft.
  await call('output', idle);
  await field.fill('Wait for me');
  await page.waitForFunction(
    (id) => !document.querySelector(`[data-chat-composer="${id}"] [data-chat-send]`).disabled,
    agent,
  );
  await call('status', 'starting');
  // The working line says it (C17), so the composer does not.
  await page.locator('[data-chat-status-line="starting"]').waitFor();
  assert.equal(await reason.count(), 0);
  assert.equal(await send.isDisabled(), true);
  await field.press('Enter');
  await page.waitForTimeout(1500);
  assert.equal((await writes()).length, 3, 'Nothing was written while starting');
  assert.equal(await field.inputValue(), 'Wait for me', 'The draft is still there');

  // Running: Stop writes ESC alone, and a message sent now is queued.
  await call('status', 'running');
  await call('output', idle);
  const stop = page.locator(`[data-chat-composer="${agent}"] [data-chat-stop]`);
  await stop.waitFor();
  await stop.click();
  await page.waitForFunction(() => window.chatToggleFixture.writes().length === 4);
  assert.equal((await writes())[3], '\x1b', 'Stop wrote ESC and nothing else');
  await page.waitForFunction(
    (id) => !document.querySelector(`[data-chat-composer="${id}"] [data-chat-send]`).disabled,
    agent,
  );
  await field.press('Enter');
  await page.waitForFunction(() => window.chatToggleFixture.writes().length === 5);
  assert.equal(
    await page.locator('[data-chat-pending-item]').last().getAttribute('data-chat-pending-state'),
    'queued',
  );

  // The composer lies over the list: "Latest" stays above it.
  const pane = page.locator(`[data-chat-pane="${agent}"]`);
  await pane.evaluate((element) => (element.scrollTop = 0));
  const latest = page.locator('[data-chat-latest]');
  await latest.waitFor();
  const latestBox = await latest.boundingBox();
  const bandBox = await page.locator(`[data-chat-composer="${agent}"]`).boundingBox();
  assert.ok(latestBox.y + latestBox.height <= bandBox.y, 'Latest sits above the composer');
  await latest.click();
  await page.waitForTimeout(300);
  const atBottom = await pane.evaluate(
    (element) => element.scrollHeight - element.scrollTop - element.clientHeight < 2,
  );
  assert.ok(atBottom, 'Latest returns to the newest message');
  // The last pending bubble sits clear of the band.
  const lastBubble = await page.locator('[data-chat-pending-item]').last().boundingBox();
  assert.ok(lastBubble.y + lastBubble.height <= bandBox.y + 1, 'The band covers no bubble');

  // Stopped: Resume stands in place of Send.
  await call('status', 'exited');
  await page.locator(`[data-chat-composer="${agent}"] [data-chat-resume]`).waitFor();
  assert.equal(await send.count(), 0);

  // An ordinary resume (C17 review): the TUI sits at its prompt, so the status stays running,
  // no hook fires and no record is written. Past the launch's 8 s the guard's reading of the idle
  // composer keeps Send open, and no waiting banner shows.
  await call('status', 'running');
  await call('output', idle);
  await field.fill('After the resume');
  await page.waitForFunction(
    (id) => !document.querySelector(`[data-chat-composer="${id}"] [data-chat-send]`).disabled,
    agent,
  );
  await page.waitForTimeout(9000);
  assert.equal(await banner.count(), 0, 'No waiting banner over an idle composer');
  assert.equal(await send.isDisabled(), false, 'Send stays open after the launch’s 8 s');
  // An unplaced screen in the same launch: the banner, and Send closes.
  await call('output', screen([...reply, RULE, ...dialog]));
  await banner.waitFor();
  assert.equal(await send.isDisabled(), true);
  // The composer back: the guard reads it again by itself and the banner clears.
  await call('output', idle);
  await banner.waitFor({ state: 'detached' });
  await field.fill('');
  await call('status', 'exited');
  await page.locator(`[data-chat-composer="${agent}"] [data-chat-resume]`).waitFor();

  if (process.env.SCREENSHOT_DIR) {
    await call('status', 'waiting_input');
    await call('output', idle);
    await field.fill('A draft written in the chat.');
    for (const theme of ['light', 'dark']) {
      await call('theme', theme);
      await page.waitForTimeout(1500);
      await page.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `chat-composer-desktop-${theme}.png`),
      });
    }
  }
  assert.deepEqual(errors, []);
  await context.close();

  // Phone width: the same pane with a touch screen, where Enter adds a line and Send sends.
  if (process.env.SCREENSHOT_DIR) {
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const touchPage = await phone.newPage();
    touchPage.setDefaultTimeout(15000);
    await touchPage.goto(new URL('/test/dev/chat-fixture.html', base).href);
    await touchPage.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
    const touchField = touchPage.locator('[data-chat-composer-field]');
    if ((await touchField.count()) > 0) {
      await touchField.fill('A draft on a phone.');
      const sendBox = await touchPage.locator('[data-chat-send]').boundingBox();
      assert.ok(sendBox.height >= 36, `Send is ${sendBox.height}px tall on a touch screen`);
    }
    for (const theme of ['light', 'dark']) {
      await touchPage.evaluate((value) => window.chatFixture.theme(value), theme);
      await touchPage.waitForTimeout(800);
      await touchPage.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `chat-composer-phone-${theme}.png`),
      });
    }
    await phone.close();
  }
  console.log('The chat sends once into a ready idle composer and nowhere else.');
} finally {
  await browser.close();
}
