/* global window, document, performance, MutationObserver */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// Dialogs that open at once (roadmap responsiveness L5, section 4). Each dialog here waits on a
// read, which the check holds unanswered. It proves the dialog's node and title are in the page
// within the dialog mount bound of perf-popups.mjs while the read is still held, and that the
// dialog's height does not change when the read is let go. For the New agent dialog it also
// counts renders of the workspace body (WorkspaceInner) through a React devtools hook installed before the
// page loads, so no counter ships in the app, and fails if opening the dialog renders it. It runs
// in light and dark. Set SCREENSHOT_DIR to keep each dialog pending and loaded, and
// TRACE_RENDERS to print the components that rendered while the New agent dialog opened.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
// The dialog mount bound of perf-popups.mjs.
const MOUNT_BUDGET = 100;

const browser = await chromium.launch({ headless: true });

/**
 * A minimal React devtools hook, as in perf-focus.mjs: a commit in which the named component
 * performed work on a fiber other than the last commit's counts as one render of it.
 */
function installRenderCounter(names) {
  const counts = Object.fromEntries(names.map((name) => [name, 0]));
  const last = {};
  window.__renders = counts;
  const find = (fiber, name) => {
    const stack = [fiber];
    while (stack.length) {
      const node = stack.pop();
      if (!node) continue;
      if (typeof node.type === 'function' && node.type.name === name) return node;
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
      if (window.__traceRenders) {
        const stack = [root.current];
        while (stack.length) {
          const node = stack.pop();
          if (!node) continue;
          if (typeof node.type === 'function' && (node.flags & 1) === 1)
            window.__traceRenders.push(node.type.name);
          if (node.sibling) stack.push(node.sibling);
          if (node.child) stack.push(node.child);
        }
      }
      for (const name of names) {
        const fiber = find(root.current, name);
        if (!fiber) continue;
        if (fiber !== last[name] && (fiber.flags & 1) === 1) counts[name]++;
        last[name] = fiber;
      }
    },
  };
}

/** Holds the answer to each path until `window.__release(path)`. */
function hold(page, paths) {
  return page.evaluate((list) => {
    window.__previewHold = {};
    window.__release = {};
    for (const path of list)
      window.__previewHold[path] = new Promise((resolve) => (window.__release[path] = resolve));
  }, paths);
}

/** Arms the page: the next pointer event is time zero, and the dialog's mount is timed. */
function arm(page, title) {
  return page.evaluate((name) => {
    const m = { t0: null, mount: null };
    window.__dialog = m;
    const titled = () =>
      [...document.querySelectorAll('[role="dialog"]')].some((dialog) =>
        dialog.textContent?.includes(name),
      );
    const observer = new MutationObserver(() => {
      if (m.t0 !== null && m.mount === null && titled()) {
        m.mount = performance.now() - m.t0;
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener(
      'pointerdown',
      () => {
        m.t0 = performance.now();
      },
      { capture: true, once: true },
    );
  }, title);
}

const height = (dialog) => dialog.evaluate((node) => node.getBoundingClientRect().height);

/** The New agent dialog in the workspace preview, with its worktree read held. */
async function newAgent(scheme) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: scheme,
  });
  await context.addInitScript(installRenderCounter, ['WorkspaceInner', 'NewSessionDialog']);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL('project/0000000002', base).href);
  const trigger = page.getByRole('button', { name: 'New agent', exact: true }).first();
  await trigger.waitFor().catch(async (error) => {
    if (shots)
      await page.screenshot({ path: join(shots, `dialog-new-agent-failed-${scheme}.png`) });
    throw new Error(`the workspace did not show (${errors.join('; ') || error.message})`);
  });
  await page.waitForTimeout(1500);
  assert.ok(
    (await page.evaluate(() => window.__renders.WorkspaceInner)) > 0,
    'no workspace render',
  );
  const worktrees = '/api/repos/1/worktrees';
  await hold(page, [worktrees]);
  await arm(page, 'New agent');
  if (process.env.TRACE_RENDERS) await page.evaluate(() => (window.__traceRenders = []));
  const before = await page.evaluate(() => ({ ...window.__renders }));
  const from = await page.evaluate(() => window.__previewRequestLog.length);
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'New agent', exact: true });
  await dialog.waitFor();
  const mount = await page.evaluate(() => window.__dialog.mount);
  await page.waitForTimeout(400);
  const pending = await page.evaluate(
    (start) => ({ requests: window.__previewRequestLog.slice(start), renders: window.__renders }),
    from,
  );
  assert.ok(
    pending.requests.includes(`GET ${worktrees}`),
    `the dialog did not read its worktrees: ${pending.requests.join(', ')}`,
  );
  const pendingHeight = await height(dialog);
  if (shots) await page.screenshot({ path: join(shots, `dialog-new-agent-pending-${scheme}.png`) });
  await page.evaluate((path) => window.__release[path](), worktrees);
  await page.waitForTimeout(400);
  const loadedHeight = await height(dialog);
  if (shots) await page.screenshot({ path: join(shots, `dialog-new-agent-loaded-${scheme}.png`) });
  const after = await page.evaluate(() => ({ ...window.__renders }));
  if (process.env.TRACE_RENDERS)
    console.log(
      'rendered:',
      [...new Set(await page.evaluate(() => window.__traceRenders))].slice(0, 80).join(' '),
    );
  const workspaceRenders = after.WorkspaceInner - before.WorkspaceInner;
  const dialogRenders = after.NewSessionDialog - before.NewSessionDialog;
  console.log(
    `${scheme} New agent: mount ${Math.round(mount)} ms with its worktree read held, height ` +
      `${pendingHeight} then ${loadedHeight} px, workspace renders ${workspaceRenders}, dialog ` +
      `renders ${dialogRenders}`,
  );
  assert.ok(mount !== null && mount <= MOUNT_BUDGET, `New agent mounted in ${mount} ms`);
  assert.equal(loadedHeight, pendingHeight, 'the New agent dialog changed height');
  assert.ok(dialogRenders > 0, 'the counter saw no dialog render');
  assert.equal(workspaceRenders, 0, 'opening the New agent dialog rendered the workspace');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await context.close();
}

try {
  for (const scheme of ['light', 'dark']) {
    await newAgent(scheme);
  }
  console.log('Dialogs: each opened with its read held, kept its height, and rendered alone.');
} finally {
  await browser.close();
}
