/* global window, document, sessionStorage, requestAnimationFrame, getComputedStyle, performance, PerformanceObserver, navigator */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// Links to past chats in chat prose (memory and history M10c, fork protocol 90) in the UI preview,
// against the synthetic fixtures of src/dev/preview/chat-links.ts: the anchor with no href and its
// keyboard, the looking line, every resolver answer's line, the navigations with M10a's and M10b's
// reveals, archive links with no request, the guards against a late reply, hostile anchors, an
// older host, Copy link in the conversation view, and the render and long-task budget of a click.
// Synthetic data only, headless Chromium, no daemon. Set SCREENSHOT_DIR to keep pictures.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const keep = Boolean(process.env.SCREENSHOT_DIR);
const P = '0000000001';
const PROJECT = '0000000002';
const CHAT = '00000000-0000-4000-8000-0000000000c1';
const ARCHIVED = '00000000-0000-4000-8000-0000000000c2';
const TERMINAL = '00000000-0000-4000-8000-000000000001';
const LONG_ARCHIVE = '00000000-0000-4000-8000-000000000001';
const TABLE_ARCHIVE = '00000000-0000-4000-8000-000000000003';
const HOSTILE_ARCHIVE = '00000000-0000-4000-8000-000000000004';
const RESOLVE = `/api/profiles/${P}/history/resolve`;
const sessionPath = (session) => `/project/${PROJECT}/session/${session}`;
const uuidOf = (n) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const chatLink = (ref, m, profile = P) => `puddle://chat/${profile}/claude-code/${ref}?m=${m}`;
const U = uuidOf(0xc0ffee);
const SESSION_ENTRY = uuidOf(0xc102);
const NAMES = [
  'session',
  'archived',
  'conversation',
  'links',
  'moved',
  'busy',
  'unavailable',
  'maintenance',
  'refused',
  'unknown',
  'broken',
  'malformed',
  'network',
  'archive-message',
  'archive',
  'other-profile',
];
const LINK = Object.fromEntries(
  NAMES.map((name) => {
    switch (name) {
      case 'session':
        return [name, chatLink('preview-ref', U)];
      case 'archived':
        return [name, chatLink('preview-archived', U)];
      case 'conversation':
        return [name, chatLink('preview-conversation', U)];
      case 'links':
        return [name, chatLink('preview-links', SESSION_ENTRY)];
      case 'archive-message':
        return [name, `puddle://archive/${P}/${LONG_ARCHIVE}?m=4200`];
      case 'archive':
        return [name, `puddle://archive/${P}/${TABLE_ARCHIVE}`];
      case 'other-profile':
        return [name, chatLink('preview-ref', U, '0000000009')];
      default:
        return [name, chatLink(`preview-${name}`, U)];
    }
  }),
);
/** The entry id of each case's message. */
const ENTRY = Object.fromEntries(
  NAMES.map((name, index) => [name, index === 0 ? SESSION_ENTRY : uuidOf(0xc110 + index)]),
);
const TOOL_ITEM = uuidOf(0xc103);
const THINKING_LINK = chatLink('preview-ref', uuidOf(0xc0ffef));
const SUMMARY_LINK = chatLink('preview-ref', uuidOf(0xc0fff0));
const REFUSED = [
  `puddle://archive/${P}/${LONG_ARCHIVE}%41?m=3`,
  `puddle://archive/${P}/${LONG_ARCHIVE}#x`,
  `puddle://archive/${P}/${LONG_ARCHIVE}?m=3&n=1`,
  `PUDDLE://chat/${P}/claude-code/preview-ref?m=${U}`,
  `puddle://${ARCHIVED}/src/a.ts`,
  `puddle://chat/${P}/claude-code/x%notes.com?m=${U}`,
];
const LINES = {
  looking: 'Looking for that message…',
  busy: 'Puddle is busy with its history. Click the link again in a moment.',
  unavailable: 'That chat cannot be read just now.',
  moved: 'Puddle cannot find that message in the chat now.',
  openConversation: 'Open the conversation',
  failed: 'Puddle could not look up that link.',
  otherProfile: 'This link is for another profile, so it was not opened.',
  copied: 'Link copied.',
  nothingToCopy: 'None of the messages from you or Claude shown here can be linked to.',
  notFound: 'Puddle cannot show this conversation. It is gone, or it is not one Puddle reads.',
};
const ERRORS = [
  ['busy', 'busy'],
  ['unavailable', 'unavailable'],
  ['maintenance', 'failed'],
  ['refused', 'failed'],
  ['unknown', 'failed'],
  ['broken', 'failed'],
  ['malformed', 'failed'],
  ['network', 'failed'],
];

// CHAT_LINKS_CASES (comma-separated case names) runs only those cases. Unset, every case runs.
const only = process.env.CHAT_LINKS_CASES?.split(',').filter(Boolean) ?? null;
const wanted = (name) => only === null || only.includes(name);

const browser = await chromium.launch({ headless: true });

/** The React DevTools hook stub, installed before the page loads (as perf-dialogs.mjs does). */
function installCommitTracer() {
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject() {
      return 1;
    },
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    // As React DevTools walks a commit: a fiber whose child is its alternate's child bailed out,
    // so its subtree did no work, whatever stale flags it keeps. Every other function fiber with
    // PerformedWork (1) rendered in this commit.
    onCommitFiberRoot(_id, root) {
      const trace = window.__traceRenders;
      if (!trace) return;
      const stack = [root.current.child];
      while (stack.length) {
        const node = stack.pop();
        if (!node) continue;
        if (node.sibling) stack.push(node.sibling);
        if (typeof node.type === 'function' && (node.flags & 1) === 1) trace.push(node.type.name);
        const bailed = node.alternate !== null && node.child === node.alternate.child;
        if (!bailed && node.child) stack.push(node.child);
      }
    },
  };
}

async function open({
  scheme = 'light',
  at = sessionPath(CHAT),
  storage = {},
  wait = CHAT,
  trace = false,
  clipboard = false,
} = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: scheme,
  });
  if (clipboard)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(base).origin,
    });
  await context.addInitScript((values) => {
    for (const [key, value] of Object.entries(values)) sessionStorage.setItem(key, value);
  }, storage);
  await context.addInitScript(
    (values) => {
      for (const [key, value] of Object.entries(values)) sessionStorage.setItem(key, value);
    },
    { 'puddle-preview-chat-reveal': '1', 'puddle-preview-chat-links': '1' },
  );
  await context.addInitScript((value) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.theme = value;
    });
  }, scheme);
  if (trace) await context.addInitScript(installCommitTracer);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL(at, base).href);
  await closeReleaseNotes(page);
  await page.evaluate((value) => (document.documentElement.dataset.theme = value), scheme);
  if (wait) {
    await page.locator(`[data-chat-pane="${wait}"][data-chat-status="ready"]`).waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-chat-prose-loading]'));
  }
  return { context, page, errors };
}

const frames = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
const anchor = (page, link) => page.locator(`a[data-puddle-link="${link}"]`).first();
/** The one line that speaks, if any. */
const spoken = (page) =>
  page.locator('[data-past-chat-link-line]:not([data-past-chat-link-line=""])');
const resolves = (page) =>
  page.evaluate(
    (route) => (window.__previewRequestLog ?? []).filter((line) => line === `GET ${route}`).length,
    RESOLVE,
  );
const hold = (page) =>
  page.evaluate((path) => {
    window.__releases ??= {};
    window.__previewHold ??= {};
    window.__previewHold[path] = new Promise((resolve) => (window.__releases[path] = resolve));
  }, RESOLVE);
const release = (page) =>
  page.evaluate((path) => {
    delete window.__previewHold[path];
    window.__releases[path]();
  }, RESOLVE);
const pathname = (page) => page.evaluate(() => window.location.pathname);
const shot = async (page, name) => {
  if (!keep) return;
  await frames(page);
  await page.screenshot({ path: screenshotPath(`${name}.png`) });
};
async function openDisclosures(page) {
  await page.evaluate(() => {
    for (const details of document.querySelectorAll('[data-chat-pane] details'))
      details.open = true;
  });
  await frames(page);
}
/** Waits until `line` is the one line speaking, with exactly its words. */
async function says(page, kind, words) {
  const line = page.locator(`[data-past-chat-link-line="${kind}"]`);
  await line.waitFor();
  assert.equal(await line.getAttribute('role'), 'status');
  assert.equal((await line.textContent()).trim(), words);
  assert.equal(await spoken(page).count(), 1, 'one line speaks');
}
async function closeAll(context, errors, name) {
  assert.deepEqual(errors, [], `${name}: no page errors`);
  await context.close();
  console.log(`past-chats-links: ${name} passed`);
}

// Every valid link is an anchor with no href, a link role, a tab stop and the href as its value,
// in prose, the thinking block and the compaction summary. Refused forms stay text. Hover, focus.
for (const scheme of ['light', 'dark']) {
  if (!wanted('structure')) break;
  const { context, page, errors } = await open({ scheme });
  await anchor(page, LINK.session).waitFor();
  await anchor(page, LINK.session).scrollIntoViewIfNeeded();
  await shot(page, `links-chat-${scheme}`);
  await openDisclosures(page);
  for (const link of [...Object.values(LINK), THINKING_LINK, SUMMARY_LINK]) {
    const found = page.locator(`[data-chat-pane="${CHAT}"] a[data-puddle-link="${link}"]`);
    assert.equal(await found.count(), 1, `one anchor for ${link}`);
    assert.deepEqual(
      await found.evaluate((node) => ({
        href: node.getAttribute('href'),
        role: node.getAttribute('role'),
        tabindex: node.getAttribute('tabindex'),
        text: node.textContent,
      })),
      { href: null, role: 'link', tabindex: '0', text: link },
    );
  }
  const all = await page.evaluate(() => ({
    anchors: document.querySelectorAll('[data-chat-pane] a[data-puddle-link]').length,
    puddleHrefs: [...document.querySelectorAll('[data-chat-pane] a')].filter((a) =>
      (a.getAttribute('href') ?? '').toLowerCase().startsWith('puddle'),
    ).length,
    notes: [...document.querySelectorAll('[data-chat-pane] a')].filter((a) =>
      (a.getAttribute('href') ?? '').includes('notes.com'),
    ).length,
    text: document.querySelector('[data-chat-pane]').textContent,
  }));
  assert.equal(all.anchors, NAMES.length + 2, 'no refused form makes an anchor');
  assert.equal(all.puddleHrefs, 0);
  assert.equal(all.notes, 0);
  for (const form of REFUSED) assert.ok(all.text.includes(form), `${form} shows as text`);
  await page.locator(`[data-chat-item="${uuidOf(0xc101)}"]`).scrollIntoViewIfNeeded();
  await shot(page, `links-thinking-${scheme}`);

  // Hover: a pointer, the hover colour and an underline, and no fill.
  const link = anchor(page, LINK.session);
  await link.scrollIntoViewIfNeeded();
  const style = () =>
    link.evaluate((node) => {
      const computed = getComputedStyle(node);
      return {
        color: computed.color,
        line: computed.textDecorationLine,
        fill: computed.backgroundColor,
        cursor: computed.cursor,
      };
    });
  const before = await style();
  await link.hover();
  await frames(page);
  const hovered = await style();
  assert.equal(hovered.cursor, 'pointer');
  assert.notEqual(hovered.color, before.color, 'the hover colour');
  assert.ok(hovered.line.includes('underline'), 'an underline on hover');
  assert.equal(hovered.fill, before.fill, 'no fill on hover');
  await shot(page, `links-hover-${scheme}`);
  // Tab gives the focus ring.
  await page.mouse.move(1, 1);
  await anchor(page, LINK.archived).evaluate((node) => node.focus());
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  const focus = await anchor(page, LINK.archived).evaluate((node) => ({
    active: document.activeElement === node,
    visible: node.matches(':focus-visible'),
    outline: getComputedStyle(node).outlineStyle,
  }));
  assert.ok(focus.active && focus.visible, 'Tab focuses the link');
  assert.notEqual(focus.outline, 'none', 'the focus ring shows');
  await shot(page, `links-focus-${scheme}`);
  await closeAll(context, errors, `structure, ${scheme}`);
}

// Held: the looking line at once, the link busy, one request for two clicks. Released: the session
// route, M10a's highlight, no line. Enter does the same.
for (const key of ['click', 'enter']) {
  if (!wanted('looking')) break;
  for (const scheme of key === 'click' ? ['light', 'dark'] : ['light']) {
    const { context, page, errors } = await open({ scheme });
    const link = anchor(page, LINK.session);
    await link.waitFor();
    await link.scrollIntoViewIfNeeded();
    await hold(page);
    if (key === 'click') await link.click();
    else {
      await link.evaluate((node) => node.focus());
      await page.keyboard.press('Enter');
    }
    await says(page, 'looking', LINES.looking);
    assert.equal(await link.getAttribute('aria-busy'), 'true');
    // The busy link takes the muted text colour, not the links' accent.
    await page.mouse.move(1, 1);
    const colours = await link.evaluate((node) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--text-muted)';
      node.parentElement.append(probe);
      const muted = getComputedStyle(probe).color;
      probe.remove();
      return { busy: getComputedStyle(node).color, muted };
    });
    assert.equal(colours.busy, colours.muted, 'the busy link is muted');
    if (key === 'click') await link.click();
    else await page.keyboard.press('Enter');
    await frames(page);
    assert.equal(await resolves(page), 1, 'a second click asks nothing');
    await shot(page, `links-looking-${scheme}`);
    await release(page);
    await page
      .locator(`[data-chat-pane="${CHAT}"] [data-chat-revealed][data-chat-item="q4"]`)
      .waitFor();
    assert.equal(await pathname(page), sessionPath(CHAT));
    assert.equal(await spoken(page).count(), 0, 'the line is gone');
    assert.equal(await resolves(page), 1);
    await closeAll(context, errors, `looking by ${key}, ${scheme}`);
  }
}

// The conversation target opens M10b's view at its entry. The archived session opens read-only at
// its entry. Archive links open the archived chat with no resolve request.
if (wanted('targets')) {
  {
    const { context, page, errors } = await open();
    await anchor(page, LINK.conversation).click();
    await page.locator('[data-chat-pane="conversation"] [data-chat-revealed]').waitFor();
    assert.equal(await pathname(page), '/conversation/claude-code/preview-conversation');
    await closeAll(context, errors, 'conversation target');
  }
  {
    const { context, page, errors } = await open();
    await anchor(page, LINK.archived).click();
    await page
      .locator(`[data-chat-pane="${ARCHIVED}"] [data-chat-revealed][data-chat-item="q4"]`)
      .waitFor();
    assert.equal(await pathname(page), sessionPath(ARCHIVED));
    assert.equal(await page.locator(`[data-chat-composer="${ARCHIVED}"]`).count(), 0);
    await closeAll(context, errors, 'archived session target');
  }
  {
    const { context, page, errors } = await open();
    await anchor(page, LINK['archive-message']).click();
    await page.locator('[data-archive-message="4200"][data-chat-revealed]').waitFor();
    assert.equal(await pathname(page), `/archive/${LONG_ARCHIVE}`);
    assert.equal(await resolves(page), 0, 'an archive link asks nothing');
    await closeAll(context, errors, 'archive link with a message');
  }
  {
    const { context, page, errors } = await open();
    await anchor(page, LINK.archive).click();
    await page.locator('[data-archive-message="1"]').waitFor();
    assert.equal(await pathname(page), `/archive/${TABLE_ARCHIVE}`);
    assert.equal(await resolves(page), 0, 'an archive link asks nothing');
    await closeAll(context, errors, 'archive link');
  }
}

// Moved: its line and its action, which opens the conversation, where M10b's own line answers.
for (const scheme of ['light', 'dark']) {
  if (!wanted('moved')) break;
  const { context, page, errors } = await open({ scheme });
  await anchor(page, LINK.moved).click();
  await says(page, 'moved', LINES.moved);
  const action = page.locator('[data-past-chat-link-open-conversation]');
  assert.equal((await action.textContent()).trim(), LINES.openConversation);
  await shot(page, `links-moved-${scheme}`);
  if (scheme === 'light') {
    await action.click();
    await page.locator('[data-chat-notice]').getByText(LINES.notFound, { exact: true }).waitFor();
    assert.equal(await pathname(page), '/conversation/claude-code/preview-moved');
    assert.equal(await resolves(page), 1);
  }
  await closeAll(context, errors, `moved, ${scheme}`);
}

// Each failure's line exactly. Nothing asks again by itself; one more click asks exactly once.
// Another profile's link says so and asks nothing.
for (const scheme of ['light', 'dark']) {
  if (!wanted('failures')) break;
  const { context, page, errors } = await open({ scheme });
  let asked = 0;
  for (const [name, kind] of ERRORS) {
    const link = anchor(page, LINK[name]);
    await link.scrollIntoViewIfNeeded();
    await link.click();
    asked += 1;
    await says(page, kind, LINES[kind]);
    assert.equal(await link.getAttribute('aria-busy'), null);
    if (name === 'busy' || name === 'unavailable' || name === 'maintenance')
      await shot(page, `links-line-${name}-${scheme}`);
  }
  assert.equal(await resolves(page), asked);
  await page.waitForTimeout(3000);
  assert.equal(await resolves(page), asked, 'no request was made again by itself');
  for (const [name, kind] of ERRORS) {
    await anchor(page, LINK[name]).click();
    asked += 1;
    await says(page, kind, LINES[kind]);
    assert.equal(await resolves(page), asked, `${name}: one more click asks once`);
  }
  await anchor(page, LINK['other-profile']).click();
  await says(page, 'otherProfile', LINES.otherProfile);
  assert.equal(await resolves(page), asked, 'another profile asks nothing');
  await shot(page, `links-line-other-profile-${scheme}`);
  await closeAll(context, errors, `failures, ${scheme}`);
}

// A late reply navigates nothing: after another session opened, and after the pane went.
if (wanted('late')) {
  {
    const { context, page, errors } = await open();
    await hold(page);
    await anchor(page, LINK.session).click();
    await says(page, 'looking', LINES.looking);
    await page.evaluate((path) => window.__previewPush(path), sessionPath(TERMINAL));
    await page.waitForFunction((path) => window.location.pathname === path, sessionPath(TERMINAL));
    await release(page);
    await page.waitForTimeout(600);
    assert.equal(await pathname(page), sessionPath(TERMINAL), 'nothing navigates');
    assert.equal(await spoken(page).count(), 0, 'no line shows');
    assert.equal(await page.locator('[data-chat-revealed]').count(), 0);
    await closeAll(context, errors, 'late reply after another session');
  }
  {
    const { context, page, errors } = await open();
    await hold(page);
    await anchor(page, LINK.conversation).click();
    await says(page, 'looking', LINES.looking);
    await page.evaluate(() => window.__previewPush('/archive'));
    await page.waitForFunction(() => window.location.pathname === '/archive');
    await page.locator(`[data-chat-pane="${CHAT}"]`).waitFor({ state: 'detached' });
    await release(page);
    await page.waitForTimeout(600);
    assert.equal(await pathname(page), '/archive', 'nothing navigates after the pane went');
    await closeAll(context, errors, 'late reply after the pane went');
  }
}

/** Puts anchors into the first prose block under `root`, clicks each and presses Enter on each. */
async function pressInjected(page, root, values) {
  for (const value of values) {
    await page.evaluate(
      ([selector, link]) => {
        document.querySelector('[data-injected-link]')?.remove();
        const prose = document.querySelector(`${selector} [data-chat-prose]`);
        const node = document.createElement('a');
        node.dataset.puddleLink = link;
        node.dataset.injectedLink = '';
        node.textContent = 'injected';
        node.setAttribute('tabindex', '0');
        prose.append(node);
      },
      [root, value],
    );
    const node = page.locator('[data-injected-link]');
    await node.click();
    await node.evaluate((element) => element.focus());
    assert.ok(
      await node.evaluate((element) => document.activeElement === element),
      'the injected anchor has focus',
    );
    await page.keyboard.press('Enter');
    await frames(page);
  }
}

// Hostile: archive prose holds no link and an anchor put into it does nothing. In the live chat,
// anchors the grammar refuses do nothing either.
for (const scheme of ['light', 'dark']) {
  if (!wanted('hostile')) break;
  const { context, page, errors } = await open({
    scheme,
    at: `/archive/${HOSTILE_ARCHIVE}`,
    wait: null,
  });
  await page.locator('[data-archive-message="2"] [data-chat-prose]').waitFor();
  assert.equal(await page.locator('[data-archive-chat] [data-puddle-link]').count(), 0);
  const text = await page.locator('[data-archive-message="2"]').textContent();
  assert.ok(text.includes(chatLink('preview-ref', uuidOf(0xa1))), 'the link shows as text');
  await page.locator('[data-archive-message="2"]').scrollIntoViewIfNeeded();
  await shot(page, `links-archive-hostile-${scheme}`);
  if (scheme === 'light') {
    const at = await pathname(page);
    await pressInjected(page, '[data-archive-message="2"]', [chatLink('preview-ref', U)]);
    assert.equal(await resolves(page), 0);
    assert.equal(await pathname(page), at);
    assert.equal(await spoken(page).count(), 0);
  }
  await closeAll(context, errors, `hostile archive, ${scheme}`);
}
if (wanted('hostile')) {
  const { context, page, errors } = await open();
  await pressInjected(page, `[data-chat-pane="${CHAT}"]`, [
    `puddle://chat/${P}/claude-code/../x?m=${U}`,
    'javascript:window.__hostile=7',
    `puddle://${ARCHIVED}/src/a.ts`,
  ]);
  assert.equal(await resolves(page), 0);
  assert.equal(await pathname(page), sessionPath(CHAT));
  assert.equal(await spoken(page).count(), 0);
  assert.equal(await page.evaluate(() => window.__hostile ?? null), null);
  await closeAll(context, errors, 'hostile live chat');
}

// An older host: links show as text, with no anchor and no request.
if (wanted('old-host')) {
  const { context, page, errors } = await open({
    storage: { 'puddle-preview-conversation': 'old-host' },
  });
  await page.locator(`[data-chat-item="${ENTRY.session}"]`).waitFor();
  assert.equal(await page.locator('[data-puddle-link]').count(), 0);
  assert.ok(
    (await page.locator(`[data-chat-item="${ENTRY.session}"]`).textContent()).includes(
      LINK.session,
    ),
  );
  await page.locator(`[data-chat-item="${ENTRY.session}"]`).click();
  assert.equal(await resolves(page), 0);
  await closeAll(context, errors, 'older host');
}

/** Scrolls the conversation so `id` is the first item reaching below the scroller's top. */
async function readAt(page, id) {
  await page.locator(`[data-chat-item="${id}"]`).waitFor();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const first = await page.evaluate((target) => {
      const scroller = document.querySelector('[data-chat-pane="conversation"]');
      const element = scroller.querySelector(`[data-chat-item="${target}"]`);
      scroller.scrollTop +=
        element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 2;
      const origin = scroller.getBoundingClientRect().top;
      for (const item of scroller.querySelectorAll(
        '[data-chat-item]:not([data-chat-subagent] [data-chat-item])',
      ))
        if (item.getBoundingClientRect().bottom - origin > 0) return item.dataset.chatItem;
      return null;
    }, id);
    await page.waitForTimeout(200);
    if (first === id) return;
  }
  assert.fail(`${id} is not at the reading line`);
}
const clipboardText = (page) => page.evaluate(() => navigator.clipboard.readText());

// Copy link: the reading message's link, which opens the conversation at that entry. A tool call
// at the reading line copies the message above. With nothing linkable it is disabled and says why.
for (const scheme of ['light', 'dark']) {
  if (!wanted('copy')) break;
  const { context, page, errors } = await open({
    scheme,
    at: '/conversation/claude-code/preview-links',
    wait: 'conversation',
    clipboard: true,
  });
  const copy = page.locator('[data-conversation-copy-link]');
  assert.equal((await copy.textContent()).trim(), 'Copy link');
  assert.equal(await copy.getAttribute('aria-disabled'), null);
  await readAt(page, ENTRY.busy);
  await copy.click();
  await page.getByText(LINES.copied, { exact: true }).waitFor();
  const copied = await clipboardText(page);
  assert.equal(copied, chatLink('preview-links', ENTRY.busy));
  await shot(page, `links-copy-${scheme}`);
  await readAt(page, TOOL_ITEM);
  await copy.click();
  await page.waitForFunction(
    (expected) => navigator.clipboard.readText().then((text) => text === expected),
    chatLink('preview-links', ENTRY.conversation),
  );
  if (scheme === 'light') {
    // The copied link, put into live chat prose, opens the conversation at that entry.
    await page.evaluate((path) => window.__previewPush(path), sessionPath(CHAT));
    await page.locator(`[data-chat-pane="${CHAT}"][data-chat-status="ready"]`).waitFor();
    await page.evaluate(
      ([selector, link]) => {
        const prose = document.querySelector(`${selector} [data-chat-prose]`);
        const node = document.createElement('a');
        node.dataset.puddleLink = link;
        node.dataset.injectedLink = '';
        node.textContent = 'copied';
        prose.append(node);
      },
      [`[data-chat-pane="${CHAT}"]`, copied],
    );
    await page.locator('[data-injected-link]').click();
    await page
      .locator(
        `[data-chat-pane="conversation"] [data-chat-revealed][data-chat-item="${ENTRY.busy}"]`,
      )
      .waitFor();
    assert.equal(await pathname(page), '/conversation/claude-code/preview-links');
  }
  await closeAll(context, errors, `copy link, ${scheme}`);

  // Nothing linkable: disabled, its tooltip on focus, and a click leaves the clipboard alone.
  const plain = await open({
    scheme,
    at: '/conversation/claude-code/preview-conversation',
    wait: 'conversation',
    clipboard: true,
  });
  await plain.page.evaluate(() => navigator.clipboard.writeText('unchanged'));
  const disabled = plain.page.locator('[data-conversation-copy-link]');
  assert.equal(await disabled.getAttribute('aria-disabled'), 'true');
  await disabled.evaluate((node) => node.focus());
  const tip = plain.page.getByRole('tooltip');
  await tip.waitFor();
  assert.equal((await tip.textContent()).trim(), LINES.nothingToCopy);
  await shot(plain.page, `links-copy-disabled-${scheme}`);
  await disabled.click({ force: true });
  await plain.page.waitForTimeout(300);
  assert.equal(await clipboardText(plain.page), 'unchanged');
  await closeAll(plain.context, plain.errors, `copy link disabled, ${scheme}`);
}

// Perf: in the active pane, a click on one link among more than 40 prose blocks renders one line
// and no prose block, with no long task before the looking line shows. The pane's own mousedown
// listener (PaneLeaf) re-renders the workspace on every press in its body, link or not, so the
// press is measured apart and only reported: the click is what this package adds.
if (wanted('perf')) {
  const { context, page, errors } = await open({ trace: true });
  const blocks = await page.locator(`[data-chat-pane="${CHAT}"] [data-chat-prose]`).count();
  assert.ok(blocks > 40, `${blocks} prose blocks`);
  const link = anchor(page, LINK.session);
  await link.scrollIntoViewIfNeeded();
  await page.locator(`[data-chat-item="${ENTRY.archived}"]`).click({ position: { x: 2, y: 2 } });
  await page.waitForTimeout(400);
  await hold(page);
  await page.evaluate(() => {
    window.__longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__longTasks.push(entry);
    }).observe({ type: 'longtask' });
  });
  // The middle of the link's first line box: a wrapped link's bounding box is wider than its text.
  const point = await link.evaluate((node) => {
    const rect = node.getClientRects()[0];
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(point.x, point.y);
  const window_ = async (act, wait) => {
    const from = await page.evaluate(() => {
      window.__traceRenders = [];
      return performance.now();
    });
    await act();
    await wait();
    const to = await page.evaluate(() => performance.now());
    await frames(page);
    await page.waitForTimeout(100);
    return page.evaluate(
      ([start, end]) => {
        const names = window.__traceRenders;
        window.__traceRenders = null;
        return {
          names,
          long: window.__longTasks
            .filter((task) => task.startTime + task.duration >= start && task.startTime <= end)
            .map((task) => Math.round(task.duration)),
        };
      },
      [from, to],
    );
  };
  const press = await window_(
    () => page.mouse.down(),
    () => page.waitForTimeout(400),
  );
  const click = await window_(
    () => page.mouse.up(),
    () => page.locator('[data-past-chat-link-line="looking"]').waitFor(),
  );
  const count = (result, name) => result.names.filter((entry) => entry === name).length;
  console.log(
    `past-chats-links perf: ${blocks} blocks; the press rendered ${press.names.length} components ` +
      `(${count(press, 'AssistantText')} AssistantText), long tasks ${JSON.stringify(press.long)}; ` +
      `the click rendered ${JSON.stringify(click.names)}, long tasks ${JSON.stringify(click.long)}`,
  );
  assert.equal(count(click, 'AssistantText'), 0, 'no prose block renders');
  assert.equal(count(click, 'PastChatLinkLine'), 1, 'exactly one line renders');
  assert.deepEqual(click.long, [], 'no long task from the click to the line');
  assert.equal(await resolves(page), 1);
  await release(page);
  await closeAll(context, errors, 'perf');
}

await browser.close();
console.log('past-chats-links: all passed');
