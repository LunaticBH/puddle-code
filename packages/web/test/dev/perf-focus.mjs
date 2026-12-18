/* global window, Event, BroadcastChannel */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';

// Window focus (roadmap responsiveness L4, section 4: "Return of focus to the window, nothing
// open: no request unless its query asked for it by name"). Opens the workspace in the UI-only
// preview, waits until requests are quiet, then blurs and refocuses the window five times, each
// time at least 6 s after the last so a 5 s stale time would have run out. It counts the requests
// each focus causes in the second after it through the preview's own log (src/dev/preview/
// requests.ts) and fails on any request that is not in ALLOWED: a query that opted in to focus
// (D5) or a polled query catching up on its own interval. It also counts renders of the shell
// body per focus through a React devtools hook installed before the page loads, so no counter
// ships in the app, and fails if a focus renders the shell. Synthetic focus events do not change
// document.hasFocus() in headless Chromium, so the script proves the events reached the page by a
// window listener and by the opted-in local sync store being read again on every focus. Last it
// posts on the query channel as another window would, and checks that the project list reads
// again and a key outside the shared lists reads nothing. It runs in light and then dark. Set SCREENSHOT_DIR to keep the workspace after the last focus in each.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const FOCUSES = 5;
const BLURRED_MS = 6500;
const AFTER_FOCUS_MS = 1000;
// The opted-in store read on each focus: another window may have written it (D5).
const OPTED_IN = 'GET /frontend/local-sync';
// Requests a focus may cause. Each is a query that asked for it by name.
const ALLOWED = [
  // D5 opt-in: the machine-shared local sync store, written by other windows with no event.
  /^GET \/frontend\/local-sync$/,
  // D5 opt-ins: the explorer's open folders and an open file notice changes on disk, which no
  // event reports.
  /^GET \/api\/worktrees\/[^/]+\/(tree|file)$/,
  // D5 opt-ins: lists another frontend or client may change, with no event to say so.
  /^GET \/api\/(projects|repos|accounts)$/,
  // Polled queries whose focused interval ran out while the window was away (poll-focus.ts).
  /^GET \/api\/sessions\/[^/]+\/(ports|env)$/,
  /^GET \/api\/worktrees\/[^/]+\/(git-status|git-repositories|git-original|diff)$/,
];

const browser = await chromium.launch({ headless: true });

/**
 * A minimal React devtools hook: React calls onCommitFiberRoot after each commit in a development
 * build. Each commit's tree is searched for the component named ShellBody, and a commit in which
 * it performed work (the PerformedWork flag, 1) on a fiber other than the last commit's counts as
 * one render of it.
 */
function installRenderCounter() {
  const counts = { shell: 0 };
  let last = null;
  window.__shellRenders = counts;
  const find = (fiber) => {
    const stack = [fiber];
    while (stack.length) {
      const node = stack.pop();
      if (!node) continue;
      if (typeof node.type === 'function' && node.type.name === 'ShellBody') return node;
      if (node.sibling) stack.push(node.sibling);
      if (node.child) stack.push(node.child);
    }
    return null;
  };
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
    onCommitFiberRoot(_id, root) {
      // A fiber React rendered is the alternate of the one before, so a new object. One it
      // reused untouched, when a commit bailed out above it, keeps its identity and the flag of
      // its last render, and must not count again. A commit of another root has no shell.
      const shell = find(root.current);
      if (!shell) return;
      if (shell !== last && (shell.flags & 1) === 1) counts.shell++;
      last = shell;
    },
  };
}

async function quiet(page) {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const now = await page.evaluate(() => window.__previewRequests ?? 0);
    if (now === last) return;
    last = now;
    await page.waitForTimeout(1000);
  }
  throw new Error('requests never went quiet');
}

async function measure(scheme) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: scheme,
  });
  await context.addInitScript(installRenderCounter);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL('project/0000000002', base).href);
  await closeReleaseNotes(page);
  await page.getByRole('button', { name: 'New agent', exact: true }).first().waitFor();
  await page.evaluate(() => {
    window.__focusEvents = 0;
    window.addEventListener('focus', () => window.__focusEvents++);
  });
  await quiet(page);
  // The counter saw the shell mount, so a count of zero below means no render, not no hook.
  assert.ok((await page.evaluate(() => window.__shellRenders.shell)) > 0, 'no shell render seen');

  const failures = [];
  const counts = [];
  const renders = [];
  let optedInReads = 0;
  for (let i = 1; i <= FOCUSES; i++) {
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(BLURRED_MS);
    const before = await page.evaluate(() => ({
      log: window.__previewRequestLog?.length ?? 0,
      total: window.__previewRequests ?? 0,
      shell: window.__shellRenders.shell,
    }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(AFTER_FOCUS_MS);
    const after = await page.evaluate(
      (from) => ({
        total: window.__previewRequests ?? 0,
        urls: (window.__previewRequestLog ?? []).slice(from),
        shell: window.__shellRenders.shell,
      }),
      before.log,
    );
    const caused = after.total - before.total;
    assert.equal(after.urls.length, caused, 'the request log lost entries');
    const shell = after.shell - before.shell;
    counts.push(caused);
    renders.push(shell);
    if (after.urls.includes(OPTED_IN)) optedInReads++;
    const unexpected = after.urls.filter((url) => !ALLOWED.some((rule) => rule.test(url)));
    console.log(
      `${scheme} focus ${i}: ${caused} requests, shell rendered ${shell} times: ${after.urls.join(', ') || 'none'}`,
    );
    if (unexpected.length) failures.push(`${scheme} focus ${i}: ${unexpected.join(', ')}`);
    if (shell > 0) failures.push(`${scheme} focus ${i}: the shell rendered ${shell} times`);
  }

  // Another window on this origin changed a shared list (lib/queries/window-invalidation.ts). A
  // channel opened by the script is not the app's own, so the page hears it as from another window.
  // A key outside the shared lists, or a malformed one, reads nothing.
  const shared = await page.evaluate(async () => {
    const from = window.__previewRequestLog.length;
    const channel = new BroadcastChannel('puddle-queries');
    channel.postMessage(['sessions']);
    channel.postMessage(['projects', { all: true }]);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const ignored = window.__previewRequestLog.slice(from);
    channel.postMessage(['projects']);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    channel.close();
    return { ignored, read: window.__previewRequestLog.slice(from + ignored.length) };
  });
  console.log(`${scheme} another window changed the projects: ${shared.read.join(', ')}`);
  assert.deepEqual(shared.ignored, [], 'a message outside the shared lists caused a read');
  assert.deepEqual(shared.read, ['GET /api/projects'], 'the projects were not read again');

  const received = await page.evaluate(() => window.__focusEvents);
  assert.equal(received, FOCUSES, 'the focus events did not reach the window');
  assert.equal(optedInReads, FOCUSES, 'the opted-in local sync store was not read on every focus');
  assert.deepEqual(errors, []);
  if (shots) await page.screenshot({ path: join(shots, `focus-workspace-${scheme}.png`) });
  console.log(
    `${scheme}: requests per focus ${counts.join(' ')}, shell renders per focus ${renders.join(' ')}`,
  );
  await context.close();
  return failures;
}

try {
  const failures = [...(await measure('light')), ...(await measure('dark'))];
  assert.deepEqual(failures, [], `a focus did what nobody asked for: ${failures.join('; ')}`);
  console.log('Focus: every return to the window read only what asked for it by name.');
} finally {
  await browser.close();
}
