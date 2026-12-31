/* global window, document, getComputedStyle */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The chat in the local phone layout (chat-mode C20) in the real Workspace at 390 by 844: the
// toggle switches both ways, the terminal stays warm and attached behind the chat (no re-attach,
// no resize while hidden, the chat can send), the terminal keys and the phone composer show only
// in terminal view, the draft survives crossing the breakpoint both ways, the choice survives a
// reload, and the phone composer sends Claude a multi-line prompt only with bracketed paste on.
// The screens are synthetic guesses until facts R9 and R19.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/chat-toggle-fixture.html', base).href;
// Narrower than the phone's grid once the terminal was shown there, so no line wraps. The
// default appearance since 0.6.2 has a larger terminal font, which leaves fewer columns.
const RULE = '─'.repeat(16);
const screen = (lines) => `\x1b[?2004h\x1b[2J\x1b[H${lines.join('\r\n')}`;
const idle = screen([
  '⏺ A synthetic reply.',
  '',
  RULE,
  '❯ ',
  RULE,
  '\x1b[2m  ? for shortcuts\x1b[22m',
]);
const PASTE = (text) => `\x1b[200~${text}\x1b[201~\r`;
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

try {
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const call = (name, ...args) =>
    page.evaluate(([method, rest]) => window.chatToggleFixture[method](...rest), [name, args]);
  const boot = async () => {
    await page.goto(fixture);
    await page.waitForFunction(() => window.chatToggleFixture !== undefined);
  };
  await boot();
  const agent = await page.evaluate(() => window.chatToggleFixture.agent);
  const forAgent = async (type) =>
    (await call('sent')).filter((message) => message.t === type && message.session === agent);
  const settle = () => page.waitForTimeout(400);

  const selectors = page.locator('.phone-selectors');
  const choose = async () => {
    const select = selectors.getByLabel('Session');
    await select.waitFor();
    if ((await select.inputValue()) !== agent) await select.selectOption(agent);
  };
  await choose();
  const chat = page.locator(`.phone-view [data-chat-pane="${agent}"]`);
  const toggle = selectors.locator('.terminal-view-toggle');
  const chatButton = toggle.getByRole('button', { name: 'Chat', exact: true });
  const terminalButton = toggle.getByRole('button', { name: 'Terminal', exact: true });
  const phoneTerminal = page.locator('.phone-view .xterm');
  const keys = page.locator('.phone-keys');
  const phoneComposer = page.locator('.phone-composer');
  const field = page.locator(`[data-chat-composer="${agent}"] [data-chat-composer-field]`);
  const send = page.locator(`[data-chat-composer="${agent}"] [data-chat-send]`);
  const sendOpen = () =>
    page.waitForFunction((id) => {
      const button = document.querySelector(`[data-chat-composer="${id}"] [data-chat-send]`);
      return !!button && !button.disabled;
    }, agent);

  // The phone opens the agent in its chat (the default view), with the toggle beside the
  // session picker, and neither the terminal keys nor the phone composer.
  await chat.waitFor();
  await toggle.waitFor();
  assert.equal(await chatButton.getAttribute('aria-current'), 'page');
  assert.equal(await phoneTerminal.count(), 0, 'The chat hides the terminal');
  assert.equal(await keys.count(), 0, 'No terminal keys in the chat');
  assert.equal(await phoneComposer.count(), 0, 'Only the chat composer in the chat');
  // A finger-sized toggle: the 2.75rem of the phone's other controls, whatever the UI scale.
  const box = await chatButton.boundingBox();
  const finger = await page.evaluate(
    () => 2.75 * parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  assert.ok(
    box.width >= finger - 0.5 && box.height >= finger - 0.5,
    `Toggle target ${box.width}x${box.height}, wanted ${finger}`,
  );
  // The toggle leaves the session picker wide enough to read the session's name (C20 review).
  const picker = await selectors.getByLabel('Session').boundingBox();
  console.log(`Session picker ${Math.round(picker.width)} px wide at 390 px`);
  assert.ok(picker.width >= 190, `Session picker ${picker.width} px wide`);

  // The terminal is warm behind the chat: attached as an observer, never resized while hidden.
  await page.waitForFunction(
    (id) => window.chatToggleFixture.sent().some((m) => m.t === 'attach' && m.session === id),
    agent,
  );
  await settle();
  const [attach] = await forAgent('attach');
  assert.equal(attach.observe, true, 'The hidden terminal attaches as an observer');
  assert.equal((await forAgent('resize')).length, 0, 'A hidden terminal never resizes');

  // Its input is registered and ready: the chat sends one paste with Enter.
  await call('output', idle);
  await field.fill('Hello from the phone');
  await sendOpen();
  await send.click();
  await page.waitForFunction(() => window.chatToggleFixture.writes().length === 1);
  assert.deepEqual(await call('writes'), [PASTE('Hello from the phone')]);

  // To the terminal: the same attachment is shown and claims its size once, with the keys and
  // the phone composer below it.
  await terminalButton.click();
  await phoneTerminal.waitFor();
  await keys.waitFor();
  assert.equal(await chat.count(), 0);
  assert.equal(await phoneComposer.count(), 1);
  await settle();
  assert.equal((await forAgent('attach')).length, 1, 'No re-attach on the toggle');
  assert.equal((await forAgent('resize')).length, 1, 'Showing sends one resize');
  assert.equal(await terminalButton.getAttribute('aria-current'), 'page');

  // The phone composer sends Claude a multi-line prompt as one paste, and refuses it while
  // bracketed paste is off, writing nothing and keeping the draft.
  const prompt = phoneComposer.getByRole('textbox', { name: 'Prompt' });
  await call('output', `${idle}\x1b[?2004l`);
  await settle();
  await prompt.fill('one\ntwo');
  await phoneComposer.getByRole('button', { name: 'Send' }).click();
  await phoneComposer.getByRole('alert').filter({ hasText: 'pasted lines' }).waitFor();
  assert.equal((await call('writes')).length, 1, 'Nothing was written without paste brackets');
  assert.equal(await prompt.inputValue(), 'one\ntwo', 'The draft stayed');
  await call('output', idle);
  await settle();
  await phoneComposer.getByRole('button', { name: 'Send' }).click();
  await page.waitForFunction(() => window.chatToggleFixture.writes().length === 2);
  // xterm's paste encoder turns the line break into a carriage return inside the brackets.
  assert.equal((await call('writes'))[1], PASTE('one\rtwo'));
  assert.equal(await prompt.inputValue(), '', 'A delivered prompt leaves the draft');

  // Back to the chat: still the same attachment, still ready, no keys.
  await chatButton.click();
  await chat.waitFor();
  await keys.waitFor({ state: 'detached' });
  await settle();
  assert.equal((await forAgent('attach')).length, 1, 'No re-attach back to the chat');
  await call('output', idle);
  await field.fill('Still here');
  await sendOpen();
  await send.click();
  await page.waitForFunction(() => window.chatToggleFixture.writes().length === 3);
  assert.equal((await call('writes'))[2], PASTE('Still here'));

  // A draft survives crossing the breakpoint both ways, and the phone composer shares it.
  await field.fill('A draft across the breakpoint');
  await page.setViewportSize(DESKTOP);
  const desktopField = page.locator(
    `[data-workspace-pane] [data-chat-composer="${agent}"] [data-chat-composer-field]`,
  );
  await desktopField.waitFor();
  assert.equal(await desktopField.inputValue(), 'A draft across the breakpoint');
  await page.setViewportSize(PHONE);
  await choose();
  await field.waitFor();
  assert.equal(await field.inputValue(), 'A draft across the breakpoint');
  await terminalButton.click();
  await phoneTerminal.waitFor();
  assert.equal(
    await phoneComposer.getByRole('textbox', { name: 'Prompt' }).inputValue(),
    'A draft across the breakpoint',
  );

  // The phone's choice is kept for the session through a reload.
  await boot();
  await choose();
  await phoneTerminal.waitFor();
  assert.equal(await terminalButton.getAttribute('aria-current'), 'page');
  assert.equal(await chat.count(), 0);
  await chatButton.click();
  await chat.waitFor();

  // The hotkey switches the phone's own view, never the desktop tab hidden behind it, and
  // passes the chord through where the phone's session has no chat (C20 review).
  await page.evaluate(() => {
    window.chordPrevented = [];
    window.addEventListener('keydown', (event) => {
      if (event.code === 'KeyC' && event.ctrlKey && event.altKey)
        window.chordPrevented.push(event.defaultPrevented);
    });
  });
  const desktopTabs = () =>
    page.evaluate(() =>
      window.chatToggleFixture.state().layout_tree.tabs.map((tab) => tab.view ?? null),
    );
  const tabsBefore = await desktopTabs();
  await page.keyboard.press('Control+Alt+KeyC');
  await phoneTerminal.waitFor();
  await chat.waitFor({ state: 'detached' });
  assert.equal(await terminalButton.getAttribute('aria-current'), 'page');
  await settle();
  assert.deepEqual(await desktopTabs(), tabsBefore, 'The hidden desktop tab keeps its view');
  await page.keyboard.press('Control+Alt+KeyC');
  await chat.waitFor();
  assert.deepEqual(await desktopTabs(), tabsBefore);
  const shell = await page.evaluate(() => window.chatToggleFixture.shell);
  await selectors.getByLabel('Session').selectOption(shell);
  await toggle.waitFor({ state: 'detached' });
  await phoneTerminal.waitFor();
  await page.keyboard.press('Control+Alt+KeyC');
  await settle();
  assert.deepEqual(await desktopTabs(), tabsBefore, 'The desktop agent tab is untouched');
  assert.equal(await chat.count(), 0);
  assert.deepEqual(
    await page.evaluate(() => window.chordPrevented),
    [true, true, false],
    'The chord passes through on a session without a chat',
  );
  await choose();
  await chat.waitFor();

  // Pictures: the phone chat and terminal, and the desktop chat, in both themes.
  if (process.env.SCREENSHOT_DIR) {
    await call('output', idle);
    for (const theme of ['light', 'dark']) {
      await call('theme', theme);
      await page.setViewportSize(PHONE);
      await choose();
      await chatButton.click().catch(() => undefined);
      await chat.waitFor();
      await page.waitForTimeout(400);
      const shot = (name) =>
        page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `${name}-${theme}.png`) });
      await shot('chat-phone-chat');
      await terminalButton.click();
      await phoneTerminal.waitFor();
      await page.waitForTimeout(400);
      await shot('chat-phone-terminal');
      await chatButton.click();
      await chat.waitFor();
      await page.setViewportSize(DESKTOP);
      await page.locator(`[data-workspace-pane] [data-chat-pane="${agent}"]`).waitFor();
      await page.waitForTimeout(400);
      await shot('chat-phone-desktop');
    }
  }

  assert.deepEqual(errors, []);
  console.log('The phone chat, its warm terminal and the shared draft check out.');
} finally {
  await browser.close();
}
