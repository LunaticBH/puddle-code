/* global window, document, history, sessionStorage, requestAnimationFrame, getComputedStyle, MutationObserver */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { atHome, conversationPushTasks } from './past-chats-conversation-tasks.mjs';

// The read-only conversation view (memory and history M10b, fork protocol 90) in the UI preview,
// against the synthetic fixtures of src/dev/preview/conversation.ts. In a browser tab, light and
// dark at 1440x900 and once at 390x844: the header line, the subagent line, the view's own
// wording with no terminal and no "this chat", a reveal that opens at its message and clears its
// router state, a reload at the newest page, the failure lines and their single Try again, the
// older-host and invalid-path lines, "Open the chat" and the no-chat line, Back, the keyboard and
// a warm push with no long task. Synthetic data only, headless Chromium, no daemon. Set
// SCREENSHOT_DIR to keep pictures.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const PROJECT = '0000000002';
const CHAT = '00000000-0000-4000-8000-0000000000c1';
const CURSOR = 'l50';
const ROUTE = (ref, agent = 'claude-code') =>
  `/api/profiles/0000000001/history/conversations/${agent}/${ref}/transcript`;
const PATH = (ref, agent = 'claude-code') => `/conversation/${agent}/${ref}`;
const LINES = {
  loading: 'Loading the conversation…',
  notFound: 'Puddle cannot show this conversation. It is gone, or it is not one Puddle reads.',
  busy: 'Puddle is busy reading history. Try again in a moment.',
  unavailable: 'This conversation cannot be read right now.',
  failed: 'This conversation could not be loaded.',
  oldHost: 'Update the host to read this conversation here.',
  invalid: 'This is not a conversation Puddle can open.',
  subagent: 'Subagent conversations open only from a Puddle chat.',
  revealChanged:
    'This conversation has changed since that message was found, so it did not open there.',
  revealBusy: 'This conversation cannot be read right now, so it did not open at that message.',
  noChat: 'This conversation has no chat in Puddle.',
  shown: 'Showing the requested message.',
};

// CONVERSATION_CASES (comma-separated case names) runs only those cases. Unset, every case runs.
const only = process.env.CONVERSATION_CASES?.split(',').filter(Boolean) ?? null;
const wanted = (name) => only === null || only.includes(name);

const browser = await chromium.launch({ headless: true });

async function open({
  viewport = { width: 1440, height: 900 },
  scheme = 'light',
  at = PATH('preview-conversation'),
  storage = {},
  wait = true,
} = {}) {
  const context = await browser.newContext({ viewport, colorScheme: scheme });
  await context.addInitScript((values) => {
    for (const [key, value] of Object.entries(values)) sessionStorage.setItem(key, value);
  }, storage);
  await context.addInitScript((value) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.theme = value;
    });
  }, scheme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL(at, base).href);
  await closeReleaseNotes(page);
  await page.evaluate((value) => (document.documentElement.dataset.theme = value), scheme);
  if (wait) await ready(page);
  return { context, page, errors };
}

const view = (page) => page.locator('[data-conversation-view]');
const ready = (page) =>
  page.locator('[data-chat-pane="conversation"][data-chat-status="ready"]').waitFor();
const frames = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
const notice = (page) => view(page).locator('[data-chat-notice]');
const retryButton = (page) => view(page).locator('[data-chat-retry]');
const requests = (page, path) =>
  page.evaluate(
    (route) => (window.__previewRequestLog ?? []).filter((line) => line === `GET ${route}`).length,
    path,
  );
const anyConversationRequest = (page) =>
  page.evaluate(() =>
    (window.__previewRequestLog ?? []).some((line) => line.includes('/history/conversations/')),
  );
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
const conversation = (page, ref, cursor) =>
  page.evaluate(
    ([r, c]) => {
      if (c) window.__previewConversation('claude-code', r, c);
      else window.__previewConversation('claude-code', r);
    },
    [ref, cursor ?? null],
  );
const hookReady = (page) =>
  page.waitForFunction(() => typeof window.__previewConversation === 'function');
const shot = async (page, name) => {
  if (!shots) return;
  // The prose chunk loads with the first chat. Until then the source shows as
  // plain text, so a picture waits for it.
  await page.waitForFunction(() => !document.querySelector('[data-chat-prose-loading]'));
  await frames(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
/** Whether the element's box lies inside the chat scroller's visible area. */
const inView = (page, selector) =>
  page.evaluate((query) => {
    const element = document.querySelector(query);
    const scroller = document.querySelector('[data-chat-pane="conversation"]');
    if (!element || !scroller) return false;
    const box = element.getBoundingClientRect();
    const frame = scroller.getBoundingClientRect();
    return box.bottom > frame.top && box.top < frame.bottom;
  }, selector);
/** Every announcement the polite region makes from now on. */
const recordAnnouncements = (page) =>
  page.evaluate(() => {
    window.__announced = [];
    const region = document.querySelector('[data-chat-announcement]');
    const observer = new MutationObserver(() => window.__announced.push(region.textContent ?? ''));
    observer.observe(region, { childList: true, characterData: true, subtree: true });
  });

async function openDisclosures(page) {
  await page.evaluate(() => {
    for (const details of document.querySelectorAll('[data-conversation-view] details'))
      details.open = true;
  });
  await frames(page);
}

/**
 * No text, title or aria-label of the view names a terminal or says "in the chat". The
 * conversation's own assistant prose (`.chat-prose`) is left out: it is what the agent wrote, and
 * the sample conversation's long reply names terminals.
 */
async function noTerminalWords(page) {
  const words = await page.evaluate(() => {
    const root = document.querySelector('[data-conversation-view]');
    const copy = root.cloneNode(true);
    for (const prose of copy.querySelectorAll('.chat-prose')) prose.remove();
    const found = [copy.textContent ?? ''];
    for (const element of root.querySelectorAll('[title], [aria-label]'))
      found.push(element.getAttribute('title') ?? '', element.getAttribute('aria-label') ?? '');
    return found.join('\n').toLowerCase();
  });
  const near = (word) => {
    const at = words.indexOf(word);
    return at < 0 ? '' : words.slice(Math.max(0, at - 160), at + 80);
  };
  assert.ok(!words.includes('terminal'), `nothing names a terminal: ${near('terminal')}`);
  assert.ok(!words.includes('in the chat'), `nothing says "in the chat": ${near('in the chat')}`);
}

async function closeAll(context, errors, name) {
  assert.deepEqual(errors, [], `${name}: no page errors`);
  await context.close();
  console.log(`past-chats-conversation: ${name} passed`);
}

// Opened directly: the header line, the subagent's fixed line, the newest message in view, and,
// with every disclosure open and the earlier pages in, no word of a terminal or of "the chat".
for (const scheme of ['light', 'dark']) {
  if (!wanted('direct')) break;
  const { context, page, errors } = await open({ scheme });
  const header = page.locator('[data-conversation-header]');
  await header.getByText('Back', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-conversation-agent]').textContent(), 'Claude Code');
  assert.equal(await page.locator('[data-conversation-read-only]').textContent(), 'Read only');
  await page.locator('[data-conversation-no-chat]').getByText(LINES.noChat).waitFor();
  assert.equal(await page.locator('textarea').count(), 0, 'no composer');
  assert.equal(await page.locator('[data-chat-composer]').count(), 0, 'no composer');
  await frames(page);
  assert.ok(await inView(page, '[data-chat-item="a105"]'), 'the newest message is in view');
  await shot(page, `conversation-no-chat-${scheme}`);
  // The subagent's line renders inside its call's disclosure, and the cut lines in theirs.
  await openDisclosures(page);
  assert.equal(await page.locator('[data-chat-subagent-line]').count(), 0, 'no subagent line');
  const subagent = page.locator('[data-chat-subagent-offer="conversation"]');
  assert.equal(await subagent.count(), 1, 'the subagent call shows the fixed line');
  assert.equal(await subagent.textContent(), LINES.subagent);
  await subagent.scrollIntoViewIfNeeded();
  await shot(page, `conversation-subagent-${scheme}`);

  // The view's own entries are on the newest page: count each kind there first, so the word
  // check cannot pass on a page that lacks them.
  const text = (await view(page).innerText()).toLowerCase();
  const counts = {
    unknown: (text.match(/1 novel record not shown\./g) ?? []).length,
    oversized: (text.match(/a record of [0-9.]+ mib is too large to show\./g) ?? []).length,
    cut: (text.match(/shown in part\./g) ?? []).length,
    version: await page.locator('[data-chat-version-notice]').count(),
  };
  const report = `${JSON.stringify(counts)}\n${text.slice(-2500)}`;
  assert.ok(counts.unknown >= 1, `the unknown record shows: ${report}`);
  assert.ok(counts.oversized >= 1, `the oversized record shows: ${report}`);
  assert.ok(counts.cut >= 2, `a cut message and a cut tool result show: ${report}`);
  assert.ok(counts.version >= 1, `the newer version note shows: ${report}`);
  await noTerminalWords(page);

  // Then the earlier pages in, every disclosure open again.
  const earlier = page.getByRole('button', { name: 'Show earlier messages', exact: true });
  for (let round = 0; round < 20 && (await earlier.count()) > 0; round += 1) {
    await earlier.click();
    await page.waitForTimeout(150);
  }
  assert.equal(await earlier.count(), 0, 'every earlier page is in');
  await openDisclosures(page);
  await noTerminalWords(page);
  await closeAll(context, errors, `direct, ${scheme}`);
}

// The route held: the loading line, then the conversation.
if (wanted('held')) {
  const { context, page, errors } = await open({ at: '/', wait: false });
  await hookReady(page);
  await hold(page, ROUTE('preview-conversation'));
  await conversation(page, 'preview-conversation');
  await notice(page).getByText(LINES.loading, { exact: true }).waitFor();
  await release(page, ROUTE('preview-conversation'));
  await ready(page);
  await page.locator('[data-chat-item="a105"]').waitFor();
  await closeAll(context, errors, 'held');
}

// A reveal opens at its entry, says so, clears its router state, and a reload opens at the newest.
for (const scheme of ['light', 'dark']) {
  if (!wanted('reveal')) break;
  const { context, page, errors } = await open({ scheme });
  await hookReady(page);
  await recordAnnouncements(page);
  await conversation(page, 'preview-conversation', CURSOR);
  await page.locator('[data-chat-revealed][data-chat-item="q19"]').waitFor({ state: 'attached' });
  await page.waitForFunction(
    (shown) => window.__announced.some((text) => text.includes(shown)),
    LINES.shown,
  );
  await frames(page);
  assert.ok(await inView(page, '[data-chat-item="q19"]'), 'the entry is in view');
  await page.waitForFunction(() => history.state?.usr?.conversationReveal === undefined);
  await shot(page, `conversation-revealed-${scheme}`);
  await page.reload();
  await ready(page);
  await page.locator('[data-chat-item="a105"]').waitFor();
  await frames(page);
  assert.ok(await inView(page, '[data-chat-item="a105"]'), 'a reload opens at the newest');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-chat-revealed]').count(), 0, 'no highlight after reload');
  await closeAll(context, errors, `reveal, ${scheme}`);
}

// A stale and a busy cursor: the view's own lines, never "This chat".
if (wanted('reveal-lines')) {
  const { context, page, errors } = await open();
  await hookReady(page);
  for (const [cursor, line] of [
    ['stale', LINES.revealChanged],
    ['busy', LINES.revealBusy],
  ]) {
    await conversation(page, 'preview-conversation', cursor);
    const shown = page.locator('[data-chat-reveal-line]');
    await shown.getByText(line, { exact: true }).waitFor();
    assert.equal((await shown.innerText()).trim().startsWith(line), true, `${cursor} line`);
    assert.ok(!(await view(page).innerText()).includes('This chat'), 'no "This chat"');
  }
  await closeAll(context, errors, 'reveal lines');
}

// A push from one conversation to another keeps the view and opens the second at its entry.
if (wanted('switch')) {
  const { context, page, errors } = await open();
  await hookReady(page);
  await page.evaluate(() => (window.__previewRequestLog = []));
  await conversation(page, 'preview-ref', CURSOR);
  await page.locator('[data-chat-revealed][data-chat-item="q19"]').waitFor({ state: 'attached' });
  assert.equal(
    await page.evaluate(() =>
      window.__previewRequestLog.some((line) => line.includes('/preview-conversation/')),
    ),
    false,
    'no request for the first conversation after the push',
  );
  assert.equal(new URL(page.url()).pathname, PATH('preview-ref'));
  await closeAll(context, errors, 'switch');
}

// Show newer after a reveal in the middle: the polite region announces no reply and no limit.
if (wanted('newer')) {
  const { context, page, errors } = await open();
  await hookReady(page);
  await conversation(page, 'preview-conversation', 'l20');
  await page.locator('[data-chat-revealed][data-chat-item="q4"]').waitFor({ state: 'attached' });
  await recordAnnouncements(page);
  const newer = page.getByRole('button', { name: 'Show newer messages', exact: true });
  for (let round = 0; round < 20 && (await newer.count()) > 0; round += 1) {
    await newer.click();
    await page.waitForTimeout(150);
  }
  await page.locator('[data-chat-item="a105"]').waitFor();
  const announced = await page.evaluate(() => window.__announced.join('\n'));
  assert.ok(!announced.includes('Claude replied'), 'no reply announcement');
  assert.ok(!announced.includes('Usage limit reached'), 'no limit announcement');
  await closeAll(context, errors, 'newer');
}

// The failure lines: not found without Try again; the others with it, which asks exactly once.
for (const [ref, line, retry] of [
  ['preview-gone', LINES.notFound, false],
  ['preview-busy', LINES.busy, true],
  ['preview-unavailable', LINES.unavailable, true],
  ['preview-broken', LINES.failed, true],
]) {
  if (!wanted('failures')) break;
  for (const scheme of ref === 'preview-busy' ? ['light', 'dark'] : ['light']) {
    const { context, page, errors } = await open({ at: PATH(ref), wait: false, scheme });
    await notice(page).getByText(line, { exact: true }).waitFor();
    assert.equal(await retryButton(page).count(), retry ? 1 : 0, `${ref}: Try again`);
    if (ref === 'preview-busy') await shot(page, `conversation-busy-${scheme}`);
    await page.waitForTimeout(3000);
    assert.equal(await requests(page, ROUTE(ref)), 1, `${ref}: no second request by itself`);
    if (retry) {
      await retryButton(page).click();
      await page.waitForTimeout(500);
      assert.equal(await requests(page, ROUTE(ref)), 2, `${ref}: Try again asks once`);
    }
    await closeAll(context, errors, `failure ${ref}, ${scheme}`);
  }
}

// An older host and an invalid path: their lines, and no conversation request.
for (const scheme of ['light', 'dark']) {
  if (!wanted('refusals')) break;
  const old = await open({
    scheme,
    wait: false,
    storage: { 'puddle-preview-conversation': 'old-host' },
  });
  await notice(old.page).getByText(LINES.oldHost, { exact: true }).waitFor();
  await old.page.waitForTimeout(500);
  assert.equal(await anyConversationRequest(old.page), false, 'old host: no request');
  await shot(old.page, `conversation-old-host-${scheme}`);
  await closeAll(old.context, old.errors, `old host, ${scheme}`);
}
if (wanted('refusals')) {
  const invalid = await open({ at: '/conversation/claude-code/a%2Fb', wait: false });
  await notice(invalid.page).getByText(LINES.invalid, { exact: true }).waitFor();
  await invalid.page.waitForTimeout(500);
  assert.equal(await anyConversationRequest(invalid.page), false, 'invalid: no request');
  assert.equal(await invalid.page.locator('[data-conversation-agent]').count(), 0);
  await closeAll(invalid.context, invalid.errors, 'invalid path');
}

// Placement: no chat without M10a's scenario; nothing while the sessions are held; with the
// scenario "Open the chat" opens the session's chat.
if (wanted('placement')) {
  const plain = await open({ at: PATH('preview-ref') });
  await plain.page.locator('[data-conversation-no-chat]').getByText(LINES.noChat).waitFor();
  assert.equal(await plain.page.locator('[data-conversation-open-chat]').count(), 0);
  await closeAll(plain.context, plain.errors, 'placement, no chat');

  const held = await open({ at: '/', wait: false });
  await hookReady(held.page);
  await hold(held.page, '/api/sessions');
  await conversation(held.page, 'preview-ref');
  await ready(held.page);
  await held.page.waitForTimeout(500);
  assert.equal(await held.page.locator('[data-conversation-no-chat]').count(), 0);
  assert.equal(await held.page.locator('[data-conversation-open-chat]').count(), 0);
  await release(held.page, '/api/sessions');
  await held.page.locator('[data-conversation-no-chat]').waitFor();
  await closeAll(held.context, held.errors, 'placement, held');

  for (const scheme of ['light', 'dark']) {
    const chat = await open({
      scheme,
      at: PATH('preview-ref'),
      storage: { 'puddle-preview-chat-reveal': '1' },
    });
    const button = chat.page.locator('[data-conversation-open-chat]');
    await button.getByText('Open the chat', { exact: true }).waitFor();
    await shot(chat.page, `conversation-open-chat-${scheme}`);
    if (scheme === 'light') {
      await button.click();
      await chat.page.waitForURL((url) => url.pathname === `/project/${PROJECT}/session/${CHAT}`);
      await chat.page.locator(`[data-chat-pane="${CHAT}"]`).waitFor();
    }
    await closeAll(chat.context, chat.errors, `placement, open the chat, ${scheme}`);
  }
}

// Back: after a push, the earlier route; on a direct load, the dashboard.
if (wanted('back')) {
  const pushed = await open({ at: '/archive', wait: false });
  await hookReady(pushed.page);
  await pushed.page.locator('[data-archive-page]').first().waitFor();
  await conversation(pushed.page, 'preview-conversation');
  await ready(pushed.page);
  await pushed.page.locator('[data-conversation-back]').click();
  await pushed.page.waitForFunction(() => window.location.pathname === '/archive');
  await closeAll(pushed.context, pushed.errors, 'back after a push');

  const direct = await open();
  await direct.page.locator('[data-conversation-back]').click();
  await direct.page.waitForFunction(atHome);
  await direct.page.locator('[data-conversation-view]').waitFor({ state: 'detached' });
  await closeAll(direct.context, direct.errors, 'back on a direct load');
}

// Keyboard: Back is the first element of the view Tab reaches, with a visible ring, and Enter
// activates it. Hovering it changes its background.
for (const scheme of ['light', 'dark']) {
  if (!wanted('keyboard')) break;
  const { context, page, errors } = await open({ scheme });
  await page.evaluate(() => {
    document.activeElement?.blur?.();
    window.scrollTo(0, 0);
  });
  let first = null;
  for (let step = 0; step < 40 && first === null; step += 1) {
    await page.keyboard.press('Tab');
    first = await page.evaluate(() => {
      const active = document.activeElement;
      const root = document.querySelector('[data-conversation-view]');
      if (!active || !root?.contains(active)) return null;
      return active.hasAttribute('data-conversation-back') ? 'back' : active.outerHTML.slice(0, 80);
    });
  }
  assert.equal(first, 'back', 'Back takes focus first');
  const ring = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement);
    return { outline: style.outlineStyle, width: style.outlineWidth, shadow: style.boxShadow };
  });
  assert.ok(
    (ring.outline !== 'none' && ring.width !== '0px') || ring.shadow !== 'none',
    `a visible focus ring: ${JSON.stringify(ring)}`,
  );
  await shot(page, `conversation-back-focus-${scheme}`);
  const back = page.locator('[data-conversation-back]');
  await page.mouse.move(0, 0);
  const before = await back.evaluate((element) => getComputedStyle(element).backgroundColor);
  await back.hover();
  await page.waitForTimeout(250);
  const after = await back.evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.notEqual(after, before, 'hover changes the background');
  await shot(page, `conversation-back-hover-${scheme}`);
  await back.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(atHome);
  await closeAll(context, errors, `keyboard, ${scheme}`);
}

// A version read that failed: the failed line and Try again, which reads the version once.
if (wanted('version-fails')) {
  const { context, page, errors } = await open({
    wait: false,
    storage: { 'puddle-preview-conversation': 'version-fails' },
  });
  await notice(page).getByText(LINES.failed, { exact: true }).waitFor();
  await retryButton(page).waitFor();
  await page.evaluate(() => sessionStorage.removeItem('puddle-preview-conversation'));
  const before = await requests(page, '/api/version');
  await retryButton(page).click();
  await ready(page);
  assert.equal(
    await requests(page, '/api/version'),
    before + 1,
    'Try again reads the version once',
  );
  await closeAll(context, errors, 'version fails');
}

// At 390 px the header line wraps without cutting or overlapping anything.
if (wanted('narrow')) {
  const { context, page, errors } = await open({ viewport: { width: 390, height: 844 } });
  await page.locator('[data-conversation-no-chat]').waitFor();
  const boxes = await page.evaluate(() =>
    [
      '[data-conversation-back]',
      '[data-conversation-agent]',
      '[data-conversation-read-only]',
      '[data-conversation-no-chat]',
    ].map((query) => {
      const element = document.querySelector(query);
      const box = element.getBoundingClientRect();
      return {
        query,
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        cut: element.scrollWidth > element.clientWidth + 1,
      };
    }),
  );
  for (const box of boxes) {
    assert.ok(box.left >= 0 && box.right <= 390, `${box.query} inside the width`);
    assert.equal(box.cut, false, `${box.query} not cut`);
  }
  for (let a = 0; a < boxes.length; a += 1)
    for (let b = a + 1; b < boxes.length; b += 1) {
      const [x, y] = [boxes[a], boxes[b]];
      const overlap =
        x.left < y.right - 0.5 &&
        y.left < x.right - 0.5 &&
        x.top < y.bottom - 0.5 &&
        y.top < x.bottom - 0.5;
      assert.equal(overlap, false, `${x.query} and ${y.query} do not overlap`);
    }
  await shot(page, 'conversation-narrow-light');
  await closeAll(context, errors, 'narrow');
}

// A warm push to the header line. The preview runs React's development build,
// whose push alone makes a task of about 50 ms here, so this check allows up to
// 100 ms and prints what it saw. `past-chats-conversation-production.mjs` holds
// the brief's rule, no task over 50 ms, in a production build.
if (wanted('long-tasks')) {
  const { context, page, errors } = await open();
  await page.locator('[data-conversation-back]').click();
  await page.waitForFunction(atHome);
  await hookReady(page);
  const runs = [];
  for (let run = 0; run < 3; run += 1) runs.push(await conversationPushTasks(page));
  console.log(
    `past-chats-conversation: long tasks up to the header line ${runs.map((run) => JSON.stringify(run.before)).join(' ')}, after it ${runs.map((run) => JSON.stringify(run.after)).join(' ')} (ms)`,
  );
  for (const run of runs)
    for (const task of run.before) assert.ok(task < 100, `a push made a task of ${task} ms`);
  await closeAll(context, errors, 'long tasks');
}

await browser.close();
console.log('past-chats-conversation: all passed');
