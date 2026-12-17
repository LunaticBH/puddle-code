/* global window, document, history, sessionStorage, requestAnimationFrame, PerformanceObserver, PopStateEvent, performance */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The chat reveal (memory and history M10a): router state that opens a session's chat at one
// transcript entry, highlights it and keeps the owner's reading place. Driven through the UI
// preview's `__previewChatReveal`, which navigates as a link or a search hit would, under the
// `puddle-preview-chat-reveal` scenario. Synthetic data only, headless Chromium, no daemon. Set
// SCREENSHOT_DIR to keep pictures of the highlight, the lines and the narrow layout.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const PROJECT = '0000000002';
const CHAT = '00000000-0000-4000-8000-0000000000c1';
const ARCHIVED = '00000000-0000-4000-8000-0000000000c2';
const TERMINAL = '00000000-0000-4000-8000-000000000001';
const LONG_ARCHIVE = '00000000-0000-4000-8000-000000000001';
const TRANSCRIPT = `/api/sessions/${CHAT}/transcript`;
const sessionPath = (session) => `/project/${PROJECT}/session/${session}`;
/** "Sample question 5", near the start; its reply is `a4` on the next line. */
const NEAR_START = 'l20';
const LINES = {
  changed: 'This chat has changed since that message was found, so it did not open there.',
  busy: 'This chat cannot be read right now, so it did not open at that message.',
  failed: 'This chat could not be opened at that message.',
  shown: 'Showing the requested message.',
  terminal: 'This chat can only be shown as a terminal here, so it did not open at that message.',
};

// CHAT_REVEAL_CASES (comma-separated case names) runs only those cases, for a red run against
// code with a part of the reveal switched off. Unset, every case runs.
const only = process.env.CHAT_REVEAL_CASES?.split(',').filter(Boolean) ?? null;
const wanted = (name) => only === null || only.includes(name);

const browser = await chromium.launch({ headless: true });

async function open({
  viewport = { width: 1440, height: 900 },
  scheme = 'light',
  reduced = false,
  init = null,
  at = sessionPath(CHAT),
  wait = true,
} = {}) {
  const context = await browser.newContext({
    viewport,
    colorScheme: scheme,
    reducedMotion: reduced ? 'reduce' : 'no-preference',
  });
  await context.addInitScript(() => sessionStorage.setItem('puddle-preview-chat-reveal', '1'));
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL(at, base).href);
  if (wait) await ready(page, CHAT);
  return { context, page, errors };
}

const pane = (page, session = CHAT) => page.locator(`[data-chat-pane="${session}"]`);
const ready = (page, session = CHAT) =>
  page.locator(`[data-chat-pane="${session}"][data-chat-status="ready"]`).waitFor();
const frames = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
const reveal = (page, session, cursor) =>
  page.evaluate(
    ([path, s, c]) => window.__previewChatReveal(path, s, c),
    [sessionPath(session), session, cursor],
  );
/** The saved reading place of the latest chat tab showing `session`, as stored. */
const saved = (page, session = CHAT) =>
  page.evaluate((s) => {
    const raw = sessionStorage.getItem('puddle.views.chat');
    if (!raw) return null;
    const entries = JSON.parse(raw).filter(([key]) => key.includes(s));
    return entries.at(-1)?.[1] ?? null;
  }, session);
/** Waits past the 300 ms save timer and the 250 ms browser flush. */
const settle = (page) => page.waitForTimeout(800);
const topOf = (page, id, session = CHAT) =>
  page.evaluate(
    ([target, s]) => {
      const scroller = document.querySelector(`[data-chat-pane="${s}"]`);
      const element = scroller?.querySelector(`[data-chat-item="${target}"]`);
      if (!element) return null;
      return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    },
    [id, session],
  );
const readingItem = (page, session = CHAT) =>
  page.evaluate((s) => {
    const scroller = document.querySelector(`[data-chat-pane="${s}"]`);
    const origin = scroller.getBoundingClientRect().top;
    for (const element of scroller.querySelectorAll('[data-chat-item]')) {
      if (element.getBoundingClientRect().bottom - origin > 0) return element.dataset.chatItem;
    }
    return null;
  }, session);
const atBottom = (page, session = CHAT) =>
  pane(page, session).evaluate(
    (element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 2,
  );
/** Puts the owner at a place in the middle, with an owner scroll, and waits for it to save. */
async function middle(page, session = CHAT) {
  // Content that is still settling as the pane opens keeps it at the newest message, as it
  // should while it follows: scroll again until the place sticks.
  let place = null;
  for (let attempt = 0; attempt < 5 && !(place && !place.atBottom); attempt += 1) {
    await pane(page, session).evaluate((element) => {
      element.scrollTop = Math.round(element.scrollHeight / 2);
    });
    await settle(page);
    place = await saved(page, session);
  }
  assert.ok(place && !place.atBottom, 'the owner has a saved place in the middle');
  return place;
}
/** The workspace has rendered and the preview's reveal hook is installed. */
async function workspaceReady(page) {
  await page.waitForFunction(() => typeof window.__previewChatReveal === 'function');
  await page.getByRole('group', { name: 'Workspace controls' }).waitFor();
  await page.waitForTimeout(300);
}
const revealed = (page) => page.locator('[data-chat-revealed]');
const revealedItem = (page) => revealed(page).getAttribute('data-chat-item');
/** Holds a preview path's answers until `release` (requests.ts honours `__previewHold`). */
const hold = (page, route) =>
  page.evaluate((path) => {
    window.__releases ??= {};
    window.__previewHold ??= {};
    window.__previewHold[path] = new Promise((resolve) => (window.__releases[path] = resolve));
  }, route);
const release = (page, route) =>
  page.evaluate((path) => {
    delete window.__previewHold[path];
    window.__releases[path]();
  }, route);
const historyReveal = (page) => page.evaluate(() => history.state?.usr?.chatReveal ?? null);
const tabsOf = (page, session) => page.locator(`[data-pane-tab*="${session}"]`).count();
const toggle = async (page, view, session = CHAT) => {
  await page
    .locator(`[data-pane-tab*="${session}"]`)
    .first()
    .getByRole('button', { name: view, exact: true })
    .click();
};
const shot = async (page, name) => {
  if (!shots) return;
  await frames(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
const lineOf = (page) => page.locator('[data-chat-reveal-line]');
/** Asserts the revealed item sits a quarter of the way down the pane. */
async function atQuarter(page, id, session = CHAT) {
  await frames(page);
  const { height, scrollTop } = await pane(page, session).evaluate((element) => ({
    height: element.clientHeight,
    scrollTop: element.scrollTop,
  }));
  const top = await topOf(page, id, session);
  assert.ok(
    top !== null && Math.abs(top - Math.round(height * 0.25)) <= 3,
    `${id} sits at ${top} px, not a quarter of ${height} (scrollTop ${scrollTop})`,
  );
}

async function closeAll(context, errors, name) {
  assert.deepEqual(errors, [], `${name}: no page errors`);
  await context.close();
  console.log(`chat-reveal: ${name} passed`);
}

// An open pane at a place in the middle, the page answered at once and held: the entry shows at a
// quarter of the height, highlighted, and the owner's saved place is unchanged. A reload opens there.
// In "just scrolled" the owner scrolls and the reveal comes before the scroll's 300 ms save timer
// fires: only the pane's own save as the reveal starts and settles keeps that last place.
for (const mode of ['at once', 'held', 'just scrolled']) {
  if (!wanted('open-pane')) break;
  const held = mode === 'held';
  const { context, page, errors } = await open();
  let owner = await middle(page);
  if (mode === 'just scrolled') {
    await pane(page).hover();
    await page.mouse.wheel(0, -400);
    await frames(page);
    await reveal(page, CHAT, NEAR_START);
  } else if (held) {
    await hold(page, TRANSCRIPT);
    await reveal(page, CHAT, NEAR_START);
    // The owner scrolls while the reveal waits: that is the place kept.
    await pane(page).hover();
    await page.mouse.wheel(0, -400);
    await settle(page);
    const moved = await saved(page);
    assert.notDeepEqual(moved, owner, 'the owner scroll while pending saved');
    owner = moved;
    await release(page, TRANSCRIPT);
  } else await reveal(page, CHAT, NEAR_START);
  await revealed(page).waitFor({ state: 'attached' });
  assert.equal(await revealedItem(page), 'q4');
  await atQuarter(page, 'q4');
  await page.waitForTimeout(1000);
  if (mode === 'just scrolled') {
    const kept = await saved(page);
    assert.notDeepEqual(kept, owner, 'the place the owner scrolled to was saved');
    assert.notEqual(kept?.item, 'q4', 'not the revealed message');
    owner = kept;
  }
  assert.deepEqual(await saved(page), owner, 'the saved place is the owner’s');
  assert.equal(await historyReveal(page), null, 'the history entry holds no reveal');
  await page.reload();
  await ready(page);
  await frames(page);
  const top = await topOf(page, owner.item);
  assert.ok(top !== null && Math.abs(top - owner.offset) <= 3, `reload at ${top}, not the owner’s`);
  assert.equal(await revealed(page).count(), 0);
  await closeAll(context, errors, `open pane, ${mode}`);
}

// A pane that mounts on a reveal: from no tab and from a tab in terminal view, the page held and
// answered at once. It opens at the entry and the saved place is not overwritten.
for (const held of [false, true]) {
  if (!wanted('mount')) break;
  for (const from of ['no tab', 'terminal']) {
    const { context, page, errors } = await open({
      at: from === 'no tab' ? `/project/${PROJECT}` : sessionPath(CHAT),
      wait: from !== 'no tab',
    });
    let before = null;
    if (from === 'terminal') {
      before = await middle(page);
      await toggle(page, 'Terminal');
      await pane(page).waitFor({ state: 'detached' });
    } else await workspaceReady(page);
    if (held) await hold(page, TRANSCRIPT);
    await reveal(page, CHAT, NEAR_START);
    if (held) {
      await pane(page).waitFor();
      await page.waitForTimeout(300);
      await release(page, TRANSCRIPT);
    }
    await revealed(page).waitFor({ state: 'attached' });
    assert.equal(await revealedItem(page), 'q4');
    await atQuarter(page, 'q4');
    await page.waitForTimeout(1000);
    assert.deepEqual(await saved(page), before, 'the saved place is not overwritten');
    assert.equal(await tabsOf(page, CHAT), 1, 'one tab');
    // After a settled reveal, the tab switched to its terminal and back: the saved place, no
    // scroll to the entry, no highlight and no line.
    if (from === 'terminal') {
      await toggle(page, 'Terminal');
      await pane(page).waitFor({ state: 'detached' });
      await toggle(page, 'Chat');
      await ready(page);
      await frames(page);
      const top = await topOf(page, before.item);
      assert.ok(top !== null && Math.abs(top - before.offset) <= 3, 'back at the saved place');
      assert.equal(await revealed(page).count(), 0);
      assert.equal(await lineOf(page).count(), 0);
    }
    await closeAll(context, errors, `mount on a reveal from ${from}, ${held ? 'held' : 'at once'}`);
  }
}

// Two reveals before any owner scroll, the second shown and the second stale: a reload opens at
// the owner's first place, not near either revealed message.
for (const second of ['l60', 'stale']) {
  if (!wanted('two-reveals')) break;
  const { context, page, errors } = await open();
  const owner = await middle(page);
  await reveal(page, CHAT, NEAR_START);
  await revealed(page).waitFor({ state: 'attached' });
  await reveal(page, CHAT, second);
  if (second === 'stale') await lineOf(page).waitFor();
  else await page.locator('[data-chat-revealed][data-chat-item="q24"]').waitFor();
  await page.waitForTimeout(1000);
  assert.deepEqual(await saved(page), owner);
  await page.reload();
  await ready(page);
  await frames(page);
  const top = await topOf(page, owner.item);
  assert.ok(top !== null && Math.abs(top - owner.offset) <= 3, 'reload at the first place');
  await closeAll(context, errors, `two reveals, the second ${second}`);
}

// After a shown reveal, Latest, then the tab to its terminal and back: the newest message, saved.
if (wanted('latest')) {
  const { context, page, errors } = await open();
  await middle(page);
  await reveal(page, CHAT, NEAR_START);
  await revealed(page).waitFor({ state: 'attached' });
  await page.locator('[data-chat-latest]').click();
  await page.waitForFunction((s) => {
    const element = document.querySelector(`[data-chat-pane="${s}"]`);
    return element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
  }, CHAT);
  await settle(page);
  assert.equal((await saved(page))?.atBottom, true, 'Latest saved the newest place');
  await toggle(page, 'Terminal');
  await pane(page).waitFor({ state: 'detached' });
  await toggle(page, 'Chat');
  await ready(page);
  await frames(page);
  assert.ok(await atBottom(page), 'back at the newest message');
  assert.equal((await saved(page))?.atBottom, true);
  await closeAll(context, errors, 'Latest after a reveal');
}

// After a shown reveal near the end, a taller viewport and no input: the saved place holds.
if (wanted('taller')) {
  const { context, page, errors } = await open({ viewport: { width: 1440, height: 600 } });
  const owner = await middle(page);
  await reveal(page, CHAT, 'l88');
  await revealed(page).waitFor({ state: 'attached' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(1000);
  assert.deepEqual(await saved(page), owner, 'a clamp is not the owner moving');
  await closeAll(context, errors, 'taller viewport after a reveal');
}

// The version read held from before the page loads: the push waits with no tab, then opens once,
// in chat view, and reveals. Rejected, the session opens as without a reveal, with the toast.
for (const outcome of ['released', 'rejected']) {
  if (!wanted('version')) break;
  const { context, page, errors } = await open({
    at: `/project/${PROJECT}`,
    wait: false,
    init: () => {
      window.__previewHold = {
        '/api/version': new Promise((resolve, reject) => {
          window.__versionRelease = resolve;
          window.__versionReject = reject;
        }),
      };
    },
  });
  await workspaceReady(page);
  await reveal(page, CHAT, NEAR_START);
  await page.waitForTimeout(1000);
  assert.equal(await tabsOf(page, CHAT), 0, 'no tab while the version is unknown');
  if (outcome === 'released') {
    await page.evaluate(() => {
      delete window.__previewHold['/api/version'];
      window.__versionRelease();
    });
    await revealed(page).waitFor({ state: 'attached' });
    assert.equal(await revealedItem(page), 'q4');
    assert.equal(await tabsOf(page, CHAT), 1, 'the tab opened once');
  } else {
    await page.evaluate(() => window.__versionReject(new Error('version held')));
    await page.getByText(LINES.failed, { exact: true }).waitFor();
    assert.equal(await tabsOf(page, CHAT), 1, 'the session opened once');
    assert.equal(await revealed(page).count(), 0);
    errors.splice(0, errors.length, ...errors.filter((error) => error !== 'version held'));
  }
  await closeAll(context, errors, `version ${outcome}`);
}

// Failed reveals on an open pane: the reading item is unchanged and the line reads as written. It
// goes on a scroll, a key and a click. A remounted pane shows no line.
for (const [cursor, key] of [
  ['rebranch', 'failed'],
  ['busy', 'busy'],
  ['stale', 'changed'],
]) {
  if (!wanted('lines')) break;
  for (const scheme of ['light', 'dark']) {
    const { context, page, errors } = await open({ scheme });
    await middle(page);
    const ends = ['scroll', 'key', 'click'];
    for (const end of ends) {
      // The owner's own scroll that ended the last line moved the reading item: read it again.
      await settle(page);
      const reading = await readingItem(page);
      await reveal(page, CHAT, cursor);
      const line = lineOf(page);
      await line.waitFor();
      assert.equal(await line.getAttribute('data-chat-reveal-line'), key);
      assert.equal(await line.getAttribute('role'), 'status');
      assert.equal((await line.textContent()).trim(), LINES[key]);
      assert.equal(await readingItem(page), reading, 'the reading item is unchanged');
      if (end === 'scroll') await shot(page, `chat-reveal-line-${key}-${scheme}`);
      if (end === 'scroll') {
        await pane(page).hover();
        await page.mouse.wheel(0, 120);
      } else if (end === 'key') {
        await pane(page).evaluate((element) => element.focus());
        await page.keyboard.press('Shift');
      } else await pane(page).click({ position: { x: 40, y: 200 } });
      await line.waitFor({ state: 'detached' });
    }
    await reveal(page, CHAT, cursor);
    await lineOf(page).waitFor();
    await toggle(page, 'Terminal');
    await pane(page).waitFor({ state: 'detached' });
    await toggle(page, 'Chat');
    await ready(page);
    await page.waitForTimeout(300);
    assert.equal(await lineOf(page).count(), 0, 'a remounted pane shows no line');
    await closeAll(context, errors, `${cursor} reveal (${scheme})`);
  }
}

// A reveal shown while the pane has no height (hidden at that moment): the message cannot be put
// on screen, so the pane claims nothing. The failed line, no highlight, no announcement, no focus
// move, and the owner's saved place kept.
if (wanted('no-height')) {
  const { context, page, errors } = await open();
  const owner = await middle(page);
  await pane(page).evaluate((element) => (element.style.display = 'none'));
  await reveal(page, CHAT, NEAR_START);
  const line = lineOf(page);
  await line.waitFor({ state: 'attached' });
  assert.equal(await line.getAttribute('data-chat-reveal-line'), 'failed');
  assert.equal(await revealed(page).count(), 0, 'nothing is highlighted');
  assert.equal(
    await page.locator('[data-chat-announcement]').getByText(LINES.shown).count(),
    0,
    'nothing says the message is shown',
  );
  assert.notEqual(
    await page.evaluate(() => document.activeElement?.getAttribute('data-chat-pane') ?? null),
    CHAT,
    'focus did not move to the pane',
  );
  await pane(page).evaluate((element) => (element.style.display = ''));
  await page.waitForTimeout(1000);
  assert.deepEqual(await saved(page), owner, 'the saved place is the owner’s');
  await closeAll(context, errors, 'reveal into a pane with no height');
}

// A held reveal, then Latest: no highlight, no line, the newest message.
if (wanted('held-latest')) {
  const { context, page, errors } = await open();
  await middle(page);
  await hold(page, TRANSCRIPT);
  await reveal(page, CHAT, NEAR_START);
  await page.waitForTimeout(200);
  await page.locator('[data-chat-latest]').click();
  await release(page, TRANSCRIPT);
  await page.waitForFunction((s) => {
    const element = document.querySelector(`[data-chat-pane="${s}"]`);
    return element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
  }, CHAT);
  await page.waitForTimeout(500);
  assert.equal(await revealed(page).count(), 0);
  assert.equal(await lineOf(page).count(), 0);
  assert.ok(await atBottom(page));
  await closeAll(context, errors, 'held reveal then Latest');
}

// The highlight fades and clears. Under reduced motion it stays until a key, a click or a wheel.
if (wanted('highlight')) {
  const { context, page, errors } = await open();
  await reveal(page, CHAT, NEAR_START);
  await page.locator('[data-chat-revealed="fade"]').waitFor({ state: 'attached' });
  await revealed(page).waitFor({ state: 'detached', timeout: 4000 });
  await closeAll(context, errors, 'highlight fades');
}
for (const scheme of ['light', 'dark']) {
  if (!wanted('reduced')) break;
  const { context, page, errors } = await open({ reduced: true, scheme });
  for (const [end, cursor] of [
    ['key', NEAR_START],
    ['click', 'l21'],
    ['wheel', NEAR_START],
  ]) {
    await reveal(page, CHAT, cursor);
    await page.locator('[data-chat-revealed="static"]').waitFor({ state: 'attached' });
    if (end === 'key' || end === 'click')
      await shot(page, `chat-reveal-${end === 'key' ? 'user' : 'prose'}-${scheme}`);
    await page.waitForTimeout(2000);
    assert.equal(await revealed(page).count(), 1, 'it stays under reduced motion');
    if (end === 'key') {
      await pane(page).evaluate((element) => element.focus());
      await page.keyboard.press('Shift');
    } else if (end === 'click') await pane(page).click({ position: { x: 40, y: 40 } });
    else {
      await pane(page).hover();
      await page.mouse.wheel(0, 60);
    }
    await revealed(page).waitFor({ state: 'detached' });
  }
  // The line above Latest.
  await reveal(page, CHAT, 'stale');
  await lineOf(page).waitFor();
  await page.locator('[data-chat-latest]').waitFor();
  await shot(page, `chat-reveal-line-above-latest-${scheme}`);
  await closeAll(context, errors, `reduced motion (${scheme})`);
}

// Focus inside the scroller moves to the scroller, and the polite region says it. Focus in the
// composer stays there, with its text.
if (wanted('focus')) {
  const { context, page, errors } = await open();
  await middle(page);
  const inside = pane(page).locator('button').first();
  await inside.focus();
  await reveal(page, CHAT, NEAR_START);
  await revealed(page).waitFor({ state: 'attached' });
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('data-chat-pane')),
    CHAT,
  );
  await page.locator('[data-chat-announcement]').getByText(LINES.shown, { exact: true }).waitFor();
  const field = page.locator(`[data-chat-composer="${CHAT}"] [data-chat-composer-field]`);
  await field.click();
  await page.keyboard.type('A draft that stays');
  await reveal(page, CHAT, 'l40');
  await page.locator('[data-chat-revealed][data-chat-item="q14"]').waitFor({ state: 'attached' });
  assert.equal(
    await page.evaluate(() => document.activeElement?.hasAttribute('data-chat-composer-field')),
    true,
    'focus stays in the composer',
  );
  assert.match(
    await field.evaluate((element) => element.value ?? element.textContent),
    /A draft that stays/,
  );
  await closeAll(context, errors, 'focus');
}

// The archived session opens at the entry, read-only, with no composer.
if (wanted('archived')) {
  const { context, page, errors } = await open();
  await reveal(page, ARCHIVED, NEAR_START);
  await page
    .locator(`[data-chat-pane="${ARCHIVED}"] [data-chat-revealed][data-chat-item="q4"]`)
    .waitFor({ state: 'attached' });
  assert.equal(await page.locator(`[data-chat-composer="${ARCHIVED}"]`).count(), 0);
  await closeAll(context, errors, 'archived session');
}

// A terminal session: no reveal, it opens as without one, with the toast.
if (wanted('terminal')) {
  const { context, page, errors } = await open();
  await reveal(page, TERMINAL, NEAR_START);
  await page.getByText(LINES.terminal, { exact: true }).waitFor();
  assert.equal(await tabsOf(page, TERMINAL), 1);
  assert.equal(await revealed(page).count(), 0);
  await closeAll(context, errors, 'terminal session');
}

// The narrow layout: the phone shows the chat at the entry.
for (const scheme of ['light', 'dark']) {
  if (!wanted('narrow')) break;
  const { context, page, errors } = await open({
    viewport: { width: 390, height: 844 },
    at: `/project/${PROJECT}`,
    wait: false,
    scheme,
  });
  await page.waitForFunction(() => typeof window.__previewChatReveal === 'function');
  await page.waitForTimeout(500);
  await reveal(page, CHAT, NEAR_START);
  await page.locator('[data-chat-revealed][data-chat-item="q4"]').waitFor({ state: 'attached' });
  // The default is Chat, so the reveal stores no phone choice and a later default still applies.
  assert.deepEqual(
    await page.evaluate(
      (s) => Object.keys(sessionStorage).filter((key) => key.endsWith(`phone.view:${s}`)),
      CHAT,
    ),
    [],
    'no phone choice is stored for the view the session shows anyway',
  );
  await shot(page, `chat-reveal-narrow-${scheme}`);
  await closeAll(context, errors, `narrow (${scheme})`);
}

// The session list and the project detail held from before the page loads: the reveal waits
// through `restored`, then reveals once, with one tab.
if (wanted('lists')) {
  const lists = ['/api/sessions', `/api/projects/${PROJECT}`];
  const { context, page, errors } = await open({
    at: `/project/${PROJECT}`,
    wait: false,
    init: () => {
      window.__releases = {};
      window.__previewHold = {};
      for (const path of ['/api/sessions', '/api/projects/0000000002'])
        window.__previewHold[path] = new Promise((resolve) => (window.__releases[path] = resolve));
    },
  });
  await page.waitForFunction(() => typeof window.__previewChatReveal === 'function');
  await reveal(page, CHAT, NEAR_START);
  await page.waitForTimeout(500);
  assert.equal(await tabsOf(page, CHAT), 0);
  for (const path of lists) await release(page, path);
  await revealed(page).waitFor({ state: 'attached' });
  assert.equal(await tabsOf(page, CHAT), 1);
  await closeAll(context, errors, 'lists held');
}

// A host window with a synthetic desktop bridge: the reveal's push asks the bridge once, the
// clear asks nothing, and no toast shows.
if (wanted('host-window')) {
  const { context, page, errors } = await open({
    at: `/project/${PROJECT}`,
    wait: false,
    init: () => {
      window.routeRequests = [];
      window.puddleDesktop = {
        raiseWindow() {},
        updateReady: async () => null,
        onUpdateReady: () => () => {},
        isFullScreen: async () => false,
        windows: {
          version: 1,
          context: async () => ({ identity: { id: 'host-1', kind: 'host' }, hostId: 'host' }),
          read: async () => JSON.parse(window.sessionStorage.getItem('window-state') ?? 'null'),
          write: async (request) => {
            const kept = { revision: request.revision + 1, content: request.content };
            window.sessionStorage.setItem('window-state', JSON.stringify(kept));
            return kept;
          },
          projects: {
            prepare: async () => false,
            focus: async () => false,
            route: async (request) => {
              window.routeRequests.push(request.route);
              return false;
            },
          },
        },
      };
    },
  });
  await page.waitForFunction(() => typeof window.__previewChatReveal === 'function');
  await page.waitForTimeout(500);
  const before = await page.evaluate(() => window.routeRequests.length);
  await reveal(page, CHAT, NEAR_START);
  await revealed(page).waitFor({ state: 'attached' });
  await page.waitForTimeout(500);
  const asked = await page.evaluate(() => window.routeRequests);
  assert.equal(asked.length - before, 1, `the bridge was asked ${asked.length - before} times`);
  assert.equal(asked.at(-1), sessionPath(CHAT));
  assert.equal(await page.locator('[data-sonner-toast]').count(), 0);
  await closeAll(context, errors, 'host window');
}

// Long tasks from the hook call to the highlight, on a warm pane. In the preview's development
// build the router push itself makes one long task, with or without a reveal: the same push
// whose reveal names another session (so this workspace does nothing with it) is measured in
// the same page as the baseline. The reveal's own work on top of that push stays under 50 ms.
if (wanted('long-tasks')) {
  const { context, page, errors } = await open();
  await middle(page);
  await reveal(page, CHAT, 'l40');
  await revealed(page).waitFor({ state: 'attached' });
  await page.locator('[data-chat-latest]').click();
  await page.waitForTimeout(500);
  const longest = (session, cursor, until) =>
    page.evaluate(
      ([path, s, c, mark]) =>
        new Promise((resolve) => {
          const tasks = [];
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) tasks.push(entry.duration);
          });
          observer.observe({ type: 'longtask' });
          window.__previewChatReveal(path, s, c);
          const started = performance.now();
          const check = () => {
            if ((mark && document.querySelector(mark)) || performance.now() - started > 600) {
              setTimeout(() => {
                observer.disconnect();
                resolve(Math.round(Math.max(0, ...tasks)));
              }, 100);
            } else requestAnimationFrame(check);
          };
          check();
        }),
      [sessionPath(CHAT), session, cursor, until],
    );
  // Medians of three of each, taken in turn: a single push sometimes makes no long task at all,
  // so one run is no baseline.
  const pushes = [];
  const reveals = [];
  for (let run = 0; run < 3; run += 1) {
    pushes.push(await longest('another-session', NEAR_START, null));
    await page.waitForTimeout(300);
    reveals.push(await longest(CHAT, run % 2 === 0 ? NEAR_START : 'l40', '[data-chat-revealed]'));
    // The fade ends and clears its mark before the next run looks for one.
    await page.waitForTimeout(1800);
  }
  const median = (values) => [...values].sort((a, b) => a - b)[1];
  const push = median(pushes);
  const revealTask = median(reveals);
  console.log(
    `chat-reveal: longest task, the router push alone ${pushes.join('/')} ms (median ${push}), ` +
      `the reveal from the hook call to the highlight ${reveals.join('/')} ms (median ${revealTask})`,
  );
  assert.ok(revealTask - push < 50, `the reveal adds ${revealTask - push} ms to the push`);
  await closeAll(context, errors, 'no long task added');
}

// The archive viewer opened with `{ archiveReveal: n }` highlights message n; past the end, none.
if (wanted('archive-viewer')) {
  const { context, page, errors } = await open({ at: `/archive/${LONG_ARCHIVE}`, wait: false });
  await page.locator('[data-archive-message="1"]').waitFor();
  const archiveReveal = (number, key) =>
    page.evaluate(
      ([chat, at, name]) => {
        history.pushState(
          { usr: { archiveReveal: at }, key: name, idx: 99 },
          '',
          `/archive/${chat}`,
        );
        window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
      },
      [LONG_ARCHIVE, number, key],
    );
  await archiveReveal(4200, 'reveal');
  await page.locator('[data-archive-message="4200"][data-chat-revealed]').waitFor({
    state: 'attached',
  });
  await archiveReveal(9000, 'beyond');
  await page.locator('[data-archive-beyond]').waitFor();
  await page.waitForTimeout(300);
  assert.equal(await revealed(page).count(), 0, 'past the end highlights nothing');
  await closeAll(context, errors, 'archive viewer');
}

await browser.close();
console.log('chat-reveal: all passed');
