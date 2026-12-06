/* global document, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The chat and terminal toggle (chat-mode C7, SPEC §8) in the real Workspace: one click and
// one key each way, the terminal kept warm and unchanged behind the chat, the toggle's marker
// sliding (and changing in place under reduced motion), no floating chat action over the
// terminal, and the warm terminal's geometry on the wire (C6's hand-off): it observes while
// hidden, claims the size with exactly one resize when shown, observes again after a
// reconnect while hidden, and a shell parked by a tab switch yields and reclaims its size.
// Set SCREENSHOT_DIR to keep one picture per theme and width.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/chat-toggle-fixture.html', base).href;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture);
  await page.waitForFunction(() => window.chatToggleFixture !== undefined);
  const { agent, shell } = await page.evaluate(() => ({
    agent: window.chatToggleFixture.agent,
    shell: window.chatToggleFixture.shell,
  }));
  const sent = () => page.evaluate(() => window.chatToggleFixture.sent());
  const forSession = async (session, type) =>
    (await sent()).filter((message) => message.t === type && message.session === session);
  const settle = () => page.waitForTimeout(400);

  const chat = page.locator(`[data-chat-pane="${agent}"]`);
  const pane = page.locator('[data-workspace-pane]').first();
  const chip = pane.locator(`[data-pane-tab="term:${agent}"]`);
  const toggle = chip.locator('.terminal-view-toggle');
  const chatButton = toggle.getByRole('button', { name: 'Chat', exact: true });
  const terminalButton = toggle.getByRole('button', { name: 'Terminal', exact: true });
  const shownTerminal = pane.locator(`[data-pane-view="term:${agent}"] .xterm`);
  const reveal = async () => {
    await page.mouse.move(1270, 790);
    await chip.hover();
    await terminalButton.waitFor({ state: 'visible' });
  };

  // The default view is the chat, with the terminal warm behind it: attached as an
  // observer, without a size and without a resize, while hidden.
  await chat.waitFor();
  await page.waitForFunction(
    (id) =>
      window.chatToggleFixture
        .sent()
        .some((message) => message.t === 'attach' && message.session === id),
    agent,
  );
  await settle();
  const [firstAttach] = await forSession(agent, 'attach');
  assert.equal(firstAttach.observe, true, 'A warm terminal attaches as an observer');
  assert.equal(firstAttach.cols, undefined);
  assert.equal(firstAttach.rows, undefined);
  assert.equal((await forSession(agent, 'resize')).length, 0, 'A hidden terminal never resizes');
  assert.equal(await shownTerminal.count(), 0, 'The pane does not show the terminal');
  // The shell in the same pane is a background tab: paused, so not attached at all.
  assert.equal((await forSession(shell, 'attach')).length, 0);
  assert.match(await chat.innerText(), /The terminal holds all of it/);
  assert.equal(await chat.getAttribute('data-notification-session'), agent);

  // Mark the stable terminal container. It must survive every toggle unchanged.
  await page.evaluate((id) => {
    const xterm = document.querySelector(`[data-notification-session="${id}"] .xterm`);
    const container = xterm?.closest('.size-full');
    if (!container) throw new Error('No warm terminal container');
    container.dataset.chatToggleMarker = 'kept';
  }, agent);
  const markerKept = () =>
    page.evaluate(() => {
      const marked = document.querySelectorAll('[data-chat-toggle-marker="kept"]');
      return marked.length === 1 && marked[0].isConnected && !!marked[0].querySelector('.xterm');
    });
  assert.ok(await markerKept());

  // One labelled toggle in the tab's own tray, Chat selected.
  await reveal();
  assert.equal(await chatButton.getAttribute('aria-current'), 'page');
  assert.equal(await terminalButton.getAttribute('aria-current'), null);
  const marker = toggle.locator('.control-tray-selection');
  const markerX = () => marker.evaluate((node) => node.getBoundingClientRect().x);
  const chatX = await markerX();

  // Click: the terminal shows, focused, and claims the size with exactly one resize.
  await terminalButton.click();
  await shownTerminal.waitFor();
  assert.equal(await chat.count(), 0);
  await settle();
  assert.equal((await forSession(agent, 'resize')).length, 1, 'Showing sends one resize');
  assert.equal((await forSession(agent, 'attach')).length, 1, 'No re-attach on the toggle');
  assert.ok(await markerKept(), 'The same terminal container is shown');
  assert.ok(
    await page.evaluate(
      (id) =>
        !!document.activeElement?.closest(`[data-pane-view="term:${id}"]`) &&
        !!document.activeElement?.closest('.xterm'),
      agent,
    ),
    'Focus follows the switch into the terminal',
  );
  assert.equal(await terminalButton.getAttribute('aria-current'), 'page');
  assert.notEqual(await markerX(), chatX, 'The marker moved to Terminal');
  const stored = await page.evaluate(() => window.chatToggleFixture.state().layout_tree);
  assert.equal(stored.tabs[0].view, 'terminal', 'The choice is stored on the tab');

  // Terminal view has no floating chat action: the only Chat control is the tray's.
  // Real buttons only: the draggable tab chip is a role=button whose name includes its tray.
  const chatControls = page.locator('button').filter({ hasText: /chat/i });
  for (let index = 0; index < (await chatControls.count()); index++) {
    const control = chatControls.nth(index);
    assert.ok(
      await control.evaluate((node) => !!node.closest('.pane-tab-controls')),
      `Every Chat control lives in a tab tray: ${await control.evaluate((node) => node.outerHTML.slice(0, 200))}`,
    );
  }
  assert.equal(
    await page
      .locator(`[data-pane-view="term:${agent}"] button`)
      .filter({ hasText: /chat/i })
      .count(),
    0,
  );

  // Keyboard: the hotkey switches back to the chat and focuses it; nothing is re-attached.
  await page.keyboard.press('Control+Alt+KeyC');
  await chat.waitFor();
  // The outgoing view fades as an inert copy for a moment, then nothing of it remains.
  await shownTerminal.waitFor({ state: 'detached' });
  assert.ok(
    await page.evaluate(
      (id) => document.activeElement?.getAttribute('data-chat-pane') === id,
      agent,
    ),
    'Focus follows the switch into the chat',
  );
  assert.ok(await markerKept(), 'The terminal container survives a second toggle');
  const choice = await page.evaluate(() => window.chatToggleFixture.state().layout_tree);
  assert.equal(choice.tabs[0].view, undefined, 'Choosing the default removes the stored field');

  // Hidden again, then the socket drops (1012, as on every resume): the re-attach observes.
  await settle();
  const attachesBefore = (await forSession(agent, 'attach')).length;
  const resizesBefore = (await forSession(agent, 'resize')).length;
  await page.evaluate(() => window.chatToggleFixture.drop());
  await page.waitForFunction(
    ([id, count]) =>
      window.chatToggleFixture.sent().filter((m) => m.t === 'attach' && m.session === id).length >
      count,
    [agent, attachesBefore],
  );
  await settle();
  const reattach = (await forSession(agent, 'attach')).at(-1);
  assert.equal(reattach.observe, true, 'A hidden terminal re-attaches as an observer');
  assert.equal(reattach.cols, undefined);
  assert.equal((await forSession(agent, 'resize')).length, resizesBefore, 'No resize while hidden');

  // Keyboard on the toggle itself: Tab reaches it and Enter activates a position.
  await reveal();
  await terminalButton.focus();
  await page.keyboard.press('Enter');
  await shownTerminal.waitFor();
  await settle();
  assert.equal(
    (await forSession(agent, 'resize')).length,
    resizesBefore + 1,
    'Showing after the reconnect claims the size with one resize',
  );
  assert.ok(await markerKept());

  // The palette offers the same switch, named for where it goes.
  await page.keyboard.press('Meta+KeyK');
  const palette = page.getByRole('dialog');
  await palette.waitFor();
  await page.keyboard.type('Show chat');
  await palette.getByRole('option', { name: /Show chat/ }).waitFor();
  await page.keyboard.press('Enter');
  await chat.waitFor();

  // The marker slides between positions, and under reduced motion changes in place.
  await reveal();
  const transitionAfterClick = (button) =>
    button.evaluate(async (node) => {
      node.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
      const selection = node.parentElement.querySelector('.control-tray-selection');
      return selection.getAnimations().map((animation) => animation.transitionProperty);
    });
  const sliding = await transitionAfterClick(terminalButton);
  assert.ok(sliding.includes('transform'), `The marker slides (${sliding.join(', ')})`);
  await shownTerminal.waitFor();
  await page.evaluate(() => window.chatToggleFixture.reduceMotion(true));
  await reveal();
  const inPlace = await transitionAfterClick(chatButton);
  assert.deepEqual(inPlace, [], 'Reduced motion changes the marker in place');
  await chat.waitFor();
  await page.evaluate(() => window.chatToggleFixture.reduceMotion(false));

  // An ordinary shell parked by a tab switch yields its size, re-attaches as an observer
  // after a reconnect, and claims the size again with one resize when shown.
  const shellChip = pane.locator(`[data-pane-tab="term:${shell}"]`);
  await shellChip.click({ position: { x: 12, y: 12 } });
  await pane.locator(`[data-pane-view="term:${shell}"] .xterm`).waitFor();
  await settle();
  const shellAttach = (await forSession(shell, 'attach'))[0];
  assert.equal(shellAttach.observe, undefined, 'A shown shell claims the size on attach');
  assert.equal(typeof shellAttach.cols, 'number');
  // The shell has no chat: its tray offers no toggle.
  await shellChip.hover();
  assert.equal(await shellChip.locator('.terminal-view-toggle').count(), 0);
  await chip.click({ position: { x: 12, y: 12 } });
  await chat.waitFor();
  const shellAttaches = (await forSession(shell, 'attach')).length;
  const shellResizes = (await forSession(shell, 'resize')).length;
  await page.evaluate(() => window.chatToggleFixture.drop());
  await page.waitForFunction(
    ([id, count]) =>
      window.chatToggleFixture.sent().filter((m) => m.t === 'attach' && m.session === id).length >
      count,
    [shell, shellAttaches],
  );
  const shellReattach = (await forSession(shell, 'attach')).at(-1);
  assert.equal(shellReattach.observe, true, 'A parked shell yields its size');
  await shellChip.click({ position: { x: 12, y: 12 } });
  await pane.locator(`[data-pane-view="term:${shell}"] .xterm`).waitFor();
  await settle();
  assert.equal(
    (await forSession(shell, 'resize')).length,
    shellResizes + 1,
    'Showing the shell claims the size with one resize',
  );
  await chip.click({ position: { x: 12, y: 12 } });
  await chat.waitFor();

  // Pictures: the chat and the terminal in both themes, at desktop and phone widths.
  if (process.env.SCREENSHOT_DIR) {
    for (const [width, height, label] of [
      [1280, 800, 'desktop'],
      [390, 844, 'phone'],
    ]) {
      await page.setViewportSize({ width, height });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => window.chatToggleFixture.theme(value), theme);
        await page.waitForTimeout(300);
        const shot = (name) =>
          page.screenshot({
            path: join(process.env.SCREENSHOT_DIR, `${name}-${label}-${theme}.png`),
          });
        if (label === 'desktop') {
          await reveal();
          await page.waitForTimeout(250);
          await shot('chat-toggle-chat');
          await terminalButton.click();
          await shownTerminal.waitFor();
          await page.waitForTimeout(300);
          await shot('chat-toggle-terminal');
          await reveal();
          await chatButton.click();
          await chat.waitFor();
        } else {
          await shot('chat-toggle');
        }
      }
    }
  }

  assert.deepEqual(errors, []);
  console.log('Chat and terminal toggle, warm terminal and geometry check out.');
} finally {
  await browser.close();
}
