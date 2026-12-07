/* global document, window, getComputedStyle, KeyboardEvent */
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
  // The toggle sits in the chip and never needs a hover (section 3.7).
  const reveal = () => terminalButton.waitFor({ state: 'visible' });
  const opacityChain = (locator) =>
    locator.evaluate((node) => {
      let opacity = 1;
      for (let at = node; at; at = at.parentElement)
        opacity *= Number(getComputedStyle(at).opacity);
      return opacity;
    });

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
  // The chat shows the preview's synthetic conversation (C9).
  await chat.getByRole('article', { name: 'You' }).first().waitFor();
  // Text content: the first question is off screen, and its skipped turn has no innerText (C15).
  assert.match(await chat.textContent(), /How is the preview workspace laid out\?/);
  // The chat's root, holding the list and the composer (C16b), counts as watching the session.
  assert.equal(
    await page.locator(`[data-notification-session="${agent}"]:has(> [data-chat-pane])`).count(),
    1,
  );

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

  // One labelled toggle in the tab's own chip, Chat selected, visible without a hover.
  await page.mouse.move(1270, 790);
  await reveal();
  assert.equal(await opacityChain(chatButton), 1, 'The toggle shows without a hover');
  assert.equal(
    await toggle.evaluate((node) => !!node.closest('.pane-tab-controls')),
    false,
    'The toggle is not in the hover-only tray',
  );
  // At the chip's narrowest, the hover tray opens left of the toggle and stays in the chip.
  await chip.evaluate((node) => (node.style.maxWidth = '0px'));
  await chip.hover();
  const tray = chip.locator('.pane-tab-controls');
  await page.waitForFunction(
    (id) =>
      getComputedStyle(document.querySelector(`[data-pane-tab="term:${id}"] .pane-tab-controls`))
        .opacity === '1',
    agent,
  );
  // The live session offers stop and close; a stopped one adds archive. Measure the widest
  // tray by adding a stand-in for the third control.
  assert.equal(await tray.locator('button').count(), 2, 'Stop and close are offered');
  await tray.evaluate((node) => {
    const extra = node.querySelector('button').cloneNode(true);
    extra.dataset.standIn = 'true';
    node.append(extra);
  });
  assert.equal(await tray.locator('button').count(), 3);
  const [chipBox, trayBox, toggleBox] = await Promise.all(
    [chip, tray, toggle].map((locator) => locator.boundingBox()),
  );
  await tray.evaluate((node) => node.querySelector('[data-stand-in]').remove());
  assert.ok(
    trayBox.x >= chipBox.x + 16,
    `The tray stays clear of the glyph (${trayBox.x} vs ${chipBox.x})`,
  );
  assert.ok(
    trayBox.x + trayBox.width <= toggleBox.x,
    `The tray stays left of the toggle (${trayBox.x + trayBox.width} vs ${toggleBox.x})`,
  );
  assert.ok(
    toggleBox.x + toggleBox.width <= chipBox.x + chipBox.width,
    'The toggle is in the chip',
  );
  await chip.evaluate((node) => (node.style.maxWidth = ''));
  await page.mouse.move(1270, 790);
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

  // Terminal view has no floating chat action: the only Chat control is the chip's toggle.
  // Real buttons only: the draggable tab chip is a role=button whose name includes its tray.
  const chatNamed = (root) =>
    root.evaluate((node) =>
      [...node.querySelectorAll('button')]
        .filter((button) =>
          /chat/i.test(`${button.getAttribute('aria-label') ?? ''} ${button.textContent}`),
        )
        .map((button) => ({
          inToggle: !!button.closest('.terminal-view-toggle'),
          html: button.outerHTML.slice(0, 200),
        })),
    );
  for (const control of await chatNamed(page.locator('body')))
    assert.ok(control.inToggle, `Every Chat control is the tab's toggle: ${control.html}`);
  assert.deepEqual(await chatNamed(page.locator(`[data-pane-view="term:${agent}"]`)), []);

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
  // A shell has nothing to switch, so ⌃⌥C reaches the program (ESC ^C) instead of the app.
  await pane.locator(`[data-pane-view="term:${shell}"] .xterm`).click();
  const shellStdin = (await forSession(shell, 'stdin')).length;
  await page.keyboard.press('Control+Alt+KeyC');
  await page.waitForFunction(
    ([id, count]) =>
      window.chatToggleFixture.sent().filter((m) => m.t === 'stdin' && m.session === id).length >
      count,
    [shell, shellStdin],
  );
  assert.equal((await forSession(shell, 'stdin')).at(-1).data, '\u001b\u0003');
  await chip.click({ position: { x: 12, y: 12 } });
  await chat.waitFor();
  // AltGr typing a character (Windows reports it as Ctrl+Alt) is text, never the switch,
  // even where the chat is offered.
  const altGraph = await chat.evaluate((node) => {
    const event = new KeyboardEvent('keydown', {
      key: 'ć',
      code: 'KeyC',
      ctrlKey: true,
      altKey: true,
      modifierAltGraph: true,
      bubbles: true,
      cancelable: true,
    });
    node.dispatchEvent(event);
    return { prevented: event.defaultPrevented, altGraph: event.getModifierState('AltGraph') };
  });
  assert.deepEqual(altGraph, { prevented: false, altGraph: true }, 'AltGr+C is left alone');
  await settle();
  assert.equal(await chat.count(), 1, 'AltGr+C does not switch the view');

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
          await page.mouse.move(1270, 790);
          await reveal();
          await page.waitForTimeout(250);
          await shot('chat-toggle-chat');
          await chip.evaluate((node) => (node.style.maxWidth = '0px'));
          await chip.hover();
          await page.waitForTimeout(300);
          await shot('chat-toggle-narrow-hover');
          await chip.evaluate((node) => (node.style.maxWidth = ''));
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
