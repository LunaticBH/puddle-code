/* global window, document, performance, MutationObserver */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';

// Dialogs that open at once (roadmap responsiveness L5, section 4). Each dialog here waits on a
// read, which the check holds unanswered. It proves the dialog's node and title are in the page
// within the dialog mount bound of perf-popups.mjs while the read is still held, and that the
// dialog's height does not change when the read is let go. For the New agent dialog it also
// counts renders of the workspace body (WorkspaceInner) through a React devtools hook installed before the
// page loads, so no counter ships in the app, and fails if opening the dialog renders it. It runs
// in light and dark, and covers Import (Claude app chats), New agent, Continue on and Sign in. Set SCREENSHOT_DIR to keep
// each dialog pending and loaded, and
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

const continueLine = (dialog) =>
  dialog.locator('[data-migration-continue]').getAttribute('data-migration-continue');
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
  await closeReleaseNotes(page);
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

/**
 * The Continue on dialog in its fixture, with its preflight held. A first opening reserves the
 * lines of the shortest review, a second shows the kept review marked as being checked again,
 * and neither enables the move before the held read answers. Nothing reads the parity report.
 * The quiet session keeps one height throughout. The busy session's first opening grows when
 * its longer review answers: that is measured and printed, an accepted deviation of the roadmap
 * (2026-12-08), and its second opening, with the kept review, must keep its height.
 */
async function continueOn(scheme) {
  const context = await browser.newContext({
    viewport: { width: 900, height: 700 },
    colorScheme: scheme,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(new URL('/test/dev/migration-preflight-fixture.html', base).href);
  await page.evaluate((value) => (document.documentElement.dataset.theme = value), scheme);
  const rows = page.locator('[data-session-hover]');
  await rows.nth(1).waitFor();
  const open = async (row) => {
    await page.mouse.move(890, 690);
    await row.hover();
    await row.getByRole('button', { name: 'Session actions' }).click();
    await page.getByRole('menuitem', { name: /Continue on/ }).click();
    await arm(page, 'Continue on personal?');
    await page.getByRole('menuitem', { name: 'personal' }).click();
    const dialog = page.getByRole('dialog', { name: 'Continue on personal?', exact: true });
    await dialog.waitFor();
    return dialog;
  };
  const confirm = (dialog) =>
    dialog.getByRole('button', { name: /^(Move session|Switch anyway)$/ });
  const cancel = (dialog) => dialog.getByRole('button', { name: /^(Cancel|Wait)$/ });
  for (const [name, nth] of [
    ['quiet', 1],
    ['busy', 0],
  ]) {
    const heights = [];
    for (const [index, opening] of ['first', 'again'].entries()) {
      await page.evaluate(
        () => (window.__releasePreflight = window.migrationPreflightFixture.hold()),
      );
      const dialog = await open(rows.nth(nth));
      const mount = await page.evaluate(() => window.__dialog.mount);
      await page.waitForTimeout(300);
      const check = dialog.locator('[data-migration-check]');
      const review = dialog.locator('[data-migration-preflight]');
      const pending = {
        height: await height(dialog),
        check: (await check.count()) ? await check.getAttribute('data-migration-check') : null,
        review: (await review.count())
          ? await review.getAttribute('data-migration-preflight')
          : null,
        enabled: (await confirm(dialog).count()) ? await confirm(dialog).isEnabled() : null,
        line: await continueLine(dialog),
      };
      if (shots)
        await page.screenshot({
          path: join(shots, `dialog-continue-${name}-${opening}-pending-${scheme}.png`),
        });
      await page.evaluate(() => window.__releasePreflight());
      await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
      await page.waitForTimeout(300);
      const loaded = {
        height: await height(dialog),
        enabled: await confirm(dialog).isEnabled(),
        line: await continueLine(dialog),
      };
      if (shots)
        await page.screenshot({
          path: join(shots, `dialog-continue-${name}-${opening}-loaded-${scheme}.png`),
        });
      console.log(
        `${scheme} Continue on, ${name} session, ${opening} opening: mount ${Math.round(mount)} ` +
          `ms with its preflight held, ${pending.check}, review ${pending.review ?? 'reserved'}, ` +
          `height ${pending.height} then ${loaded.height} px, move enabled ${pending.enabled} ` +
          `then ${loaded.enabled}, continue line ${pending.line} then ${loaded.line}`,
      );
      // The continue line keeps its place while the reads are held, then says whether the
      // switch continues the interrupted turn (fork 76). A running turn is stopped and then
      // continued on the other account (fork 79, K15), and a finished one sends nothing.
      assert.equal(pending.line, 'unknown', 'the continue line answered before its read');
      assert.equal(loaded.line, name === 'busy' ? 'continues' : 'waits');
      assert.ok(mount !== null && mount <= MOUNT_BUDGET, `Continue on mounted in ${mount} ms`);
      assert.equal(pending.check, index === 0 ? 'checking' : 'rechecking');
      // The kept review is shown on the second opening, never before a first answer.
      assert.equal(pending.review, index === 0 ? null : 'kept');
      assert.equal(pending.enabled, false, 'the move was enabled before its own check answered');
      assert.equal(loaded.enabled, true, 'the move stayed disabled after its check answered');
      if (name === 'busy' && index === 0)
        // The accepted deviation: the reserved lines are the shortest review's.
        assert.ok(loaded.height > pending.height, 'the busy review did not answer');
      else {
        assert.equal(loaded.height, pending.height, 'the Continue on dialog changed height');
        heights.push(pending.height, loaded.height);
      }
      await cancel(dialog).click();
      await dialog.waitFor({ state: 'detached' });
    }
    assert.equal(
      new Set(heights).size,
      1,
      `the ${name} openings differ in height: ${heights.join(' ')}`,
    );
  }
  // A session stopped at its usage limit reads its transcript too, since the limit may be a
  // plain screen match (K1 review): the line waits for the read, then continues the turn.
  {
    await page.evaluate(
      () => (window.__releasePreflight = window.migrationPreflightFixture.hold()),
    );
    const reads = await page.evaluate(
      () => window.migrationPreflightFixture.transcriptReads.length,
    );
    const dialog = await open(rows.nth(4));
    await page.waitForTimeout(300);
    const pending = { height: await height(dialog), line: await continueLine(dialog) };
    await page.evaluate(() => window.__releasePreflight());
    await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
    await page.waitForTimeout(300);
    const loaded = { height: await height(dialog), line: await continueLine(dialog) };
    console.log(
      `${scheme} Continue on, session at its limit: continue line ${pending.line} then ` +
        `${loaded.line}, height ${pending.height} then ${loaded.height} px`,
    );
    assert.equal(pending.line, 'unknown', 'the limit line answered before its read');
    assert.equal(loaded.line, 'continues');
    assert.equal(loaded.height, pending.height, 'the Continue on dialog changed height');
    assert.equal(
      await page.evaluate(() => window.migrationPreflightFixture.transcriptReads.length),
      reads + 1,
      'the limit session did not read its transcript once',
    );
    if (shots) await page.screenshot({ path: join(shots, `dialog-continue-limit-${scheme}.png`) });
    await cancel(dialog).click();
    await dialog.waitFor({ state: 'detached' });
  }
  const fixture = await page.evaluate(() => ({
    parity: window.migrationPreflightFixture.parityReads.length,
    requests: window.migrationPreflightFixture.requests.length,
  }));
  assert.deepEqual(fixture, { parity: 0, requests: 0 }, 'the dialog read capacity or sent');
  assert.deepEqual(errors, []);
  await context.close();
}

/**
 * The Sign in dialog from the profile popover's logged-out account, with POST /login held. It
 * opens pending and refuses to close until the host answers, then attaches the terminal. A
 * second login that the host refuses shows the refusal in the dialog. Both keep one height.
 */
async function signIn(scheme) {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    colorScheme: scheme,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(new URL('/test/dev/profile-usage-fixture.html', base).href);
  await page.evaluate((value) => (document.documentElement.dataset.theme = value), scheme);
  await page.evaluate(() => window.profileUsageFixture.releaseUsage());
  const row = page.locator('[data-radix-popper-content-wrapper] [data-account-row]').nth(1);
  const title = 'claude-code/personal — login';
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  const phase = () => dialog.getAttribute('data-login-phase');
  const canvas = () =>
    dialog.locator('[data-login-canvas]').evaluate((node) => {
      const box = node.getBoundingClientRect();
      return `${Math.round(box.top)}+${Math.round(box.height)}`;
    });
  const heights = [];
  for (const outcome of ['ready', 'failed']) {
    // Closing the dialog also closes the popover beneath it, so each login opens it afresh.
    if (!(await row.isVisible())) await page.locator('.profile-trigger').click();
    await row.waitFor();
    await page.evaluate(() => (window.__releaseLogin = window.profileUsageFixture.holdLogin()));
    await arm(page, title);
    await row.click();
    await dialog.waitFor();
    const mount = await page.evaluate(() => window.__dialog.mount);
    await page.waitForTimeout(300);
    const pending = {
      phase: await phase(),
      height: await height(dialog),
      canvas: await canvas(),
      close: await dialog.getByRole('button', { name: 'Close' }).count(),
    };
    // Escape does not close it: the login the host is starting would run unseen.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const kept = await dialog.count();
    if (shots && outcome === 'ready')
      await page.screenshot({ path: join(shots, `dialog-sign-in-pending-${scheme}.png`) });
    await page.evaluate((ok) => window.__releaseLogin(ok), outcome === 'ready');
    await page.locator(`[role="dialog"][data-login-phase="${outcome}"]`).waitFor();
    if (outcome === 'ready') await dialog.locator('.xterm').waitFor();
    await page.waitForTimeout(400);
    const settled = {
      height: await height(dialog),
      canvas: await canvas(),
      text: await dialog.textContent(),
    };
    if (shots)
      await page.screenshot({ path: join(shots, `dialog-sign-in-${outcome}-${scheme}.png`) });
    console.log(
      `${scheme} Sign in, ${outcome}: mount ${Math.round(mount)} ms with its login held, ` +
        `${pending.phase}, height ${pending.height} then ${settled.height} px, terminal box ` +
        `${pending.canvas} then ${settled.canvas}, close offered ` +
        `${pending.close > 0}, kept after Escape ${kept > 0}`,
    );
    assert.ok(mount !== null && mount <= MOUNT_BUDGET, `Sign in mounted in ${mount} ms`);
    assert.equal(pending.phase, 'pending');
    assert.equal(pending.close, 0, 'the pending login offered Close');
    assert.equal(kept, 1, 'Escape closed the pending login');
    assert.equal(settled.height, pending.height, 'the Sign in dialog changed height');
    assert.equal(settled.canvas, pending.canvas, 'the terminal box moved when the login answered');
    if (outcome === 'failed')
      assert.ok(settled.text.includes('claude is not on the host PATH'), settled.text);
    heights.push(pending.height, settled.height);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'detached' });
  }
  assert.equal(new Set(heights).size, 1, `the logins differ in height: ${heights.join(' ')}`);
  assert.deepEqual(await page.evaluate(() => [...window.profileUsageFixture.logins]), [2, 2]);
  assert.deepEqual(errors, []);
  await context.close();
}

/**
 * Settings → Remote & Sync in its fixture. Opened again with its status read held, it shows the
 * last status and its actions at once. A failed background poll leaves the status and every
 * action as they were, and the section reads no more often than every 30 seconds.
 */
async function remoteSync(scheme) {
  const context = await browser.newContext({
    viewport: { width: 900, height: 700 },
    colorScheme: scheme,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(new URL('/test/dev/remote-access-fixture.html', base).href);
  await page.evaluate((value) => (document.documentElement.dataset.theme = value), scheme);
  const section = page.locator('[data-remote-section]');
  const label = section.locator('span[role="status"]');
  const connected = label.filter({ hasText: 'Connected to relay' });
  const actions = () =>
    section
      .locator('button')
      .evaluateAll((list) =>
        list.map((button) => `${button.textContent.trim()}:${button.disabled ? 'off' : 'on'}`),
      );
  const reads = () => page.evaluate(() => window.remoteAccessFixture.reads.length);
  await connected.waitFor();
  const first = await actions();

  // Hidden and shown again, as reopening Settings does, with the status read held.
  const toggle = page.getByRole('button', { name: 'Remote & Sync', exact: true });
  await toggle.click();
  await label.waitFor({ state: 'detached' });
  await page.evaluate(() => (window.__releaseRemote = window.remoteAccessFixture.hold()));
  const before = await reads();
  await page.evaluate(() => {
    const m = { t0: null, shown: null };
    window.__remote = m;
    const observer = new MutationObserver(() => {
      const text = document.querySelector('[data-remote-section] span[role="status"]');
      if (m.t0 !== null && m.shown === null && text?.textContent === 'Connected to relay') {
        m.shown = performance.now() - m.t0;
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    document.addEventListener('pointerdown', () => (m.t0 = performance.now()), {
      capture: true,
      once: true,
    });
  });
  await toggle.click();
  await connected.waitFor();
  const shown = await page.evaluate(() => window.__remote.shown);
  await page.waitForTimeout(300);
  // The kept status is marked as being read again, beside the label and not in it.
  const marker = section.locator('[data-remote-rechecking]');
  const markerText = async () => ((await marker.count()) ? await marker.textContent() : null);
  const pending = {
    actions: await actions(),
    height: await height(section),
    reads: await reads(),
    marker: await markerText(),
  };
  if (shots) await page.screenshot({ path: join(shots, `remote-reopen-pending-${scheme}.png`) });
  await page.evaluate(() => window.__releaseRemote());
  await page.waitForTimeout(400);
  const loaded = {
    actions: await actions(),
    height: await height(section),
    marker: await markerText(),
  };
  if (shots) await page.screenshot({ path: join(shots, `remote-reopen-loaded-${scheme}.png`) });

  // A background poll that fails keeps the status and every action as they were.
  await page.evaluate(() => {
    window.remoteAccessFixture.failNext();
    void window.remoteAccessFixture.poll();
  });
  await section.getByRole('alert').filter({ hasText: 'last one read' }).waitFor();
  const failed = { actions: await actions(), label: await label.textContent() };
  if (shots) await page.screenshot({ path: join(shots, `remote-poll-failed-${scheme}.png`) });

  // No poll within six seconds, where the section used to read every five.
  const idleFrom = await reads();
  await page.waitForTimeout(6000);
  const idle = (await reads()) - idleFrom;
  console.log(
    `${scheme} Remote & Sync: last status shown ${Math.round(shown)} ms after reopening with ` +
      `its read held (${pending.reads - before} read in flight), height ${pending.height} then ` +
      `${loaded.height} px, marked "${pending.marker}" then ${loaded.marker ?? 'unmarked'}, actions ${pending.actions.filter((a) => a.endsWith(':on')).length}` +
      `/${pending.actions.length} enabled, after a failed poll "${failed.label}", reads in 6 s ${idle}`,
  );
  assert.ok(shown !== null && shown <= MOUNT_BUDGET, `the last status showed in ${shown} ms`);
  assert.equal(pending.reads - before, 1, 'reopening did not read the status again');
  assert.match(pending.marker ?? '', /^Checking again · last read \d{1,2}:\d\d/, 'no recheck mark');
  assert.equal(loaded.marker, null, 'the recheck mark stayed after the status arrived');
  assert.deepEqual(pending.actions, first, 'the actions changed while the status was read');
  assert.deepEqual(loaded.actions, first, 'the actions changed when the status arrived');
  assert.equal(loaded.height, pending.height, 'the section changed height when the status arrived');
  assert.deepEqual(failed.actions, first, 'a failed poll disabled or relabelled an action');
  assert.equal(failed.label, 'Connected to relay', 'a failed poll replaced the last status');
  assert.equal(idle, 0, `the section polled ${idle} times in six seconds`);
  assert.deepEqual(errors, []);
  await context.close();
}

/**
 * The Claude app archive's Import dialog (memory and history M7), with its account list and its
 * look for a running import held. It opens at once with its fields empty and keeps its height
 * when both reads answer.
 */
async function importChats(scheme) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: scheme,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(new URL('archive', base).href);
  await closeReleaseNotes(page);
  await page.evaluate((value) => (document.documentElement.dataset.theme = value), scheme);
  const trigger = page
    .locator('[data-archive-page]')
    .getByRole('button', { name: 'Import', exact: true });
  await trigger.waitFor();
  const reads = ['/api/accounts', '/api/profiles/0000000001/history/imports'];
  await hold(page, reads);
  await arm(page, 'Import Claude app chats');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Import Claude app chats', exact: true });
  await dialog.waitFor();
  const mount = await page.evaluate(() => window.__dialog.mount);
  await page.waitForTimeout(300);
  const pending = {
    height: await height(dialog),
    account: (await dialog.locator('[data-archive-import-account]').textContent()).trim(),
  };
  if (shots) await page.screenshot({ path: join(shots, `dialog-import-pending-${scheme}.png`) });
  await page.evaluate((list) => list.forEach((path) => window.__release[path]()), reads);
  await page.waitForTimeout(400);
  const loaded = await height(dialog);
  if (shots) await page.screenshot({ path: join(shots, `dialog-import-loaded-${scheme}.png`) });
  console.log(
    `${scheme} Import: mount ${Math.round(mount)} ms with its reads held, height ` +
      `${pending.height} then ${loaded} px`,
  );
  assert.ok(mount !== null && mount <= MOUNT_BUDGET, `Import mounted in ${mount} ms`);
  assert.equal(pending.account, '', 'the account field held text before a choice');
  assert.equal(loaded, pending.height, 'the Import dialog changed height');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await context.close();
}

try {
  for (const scheme of ['light', 'dark']) {
    await importChats(scheme);
    await newAgent(scheme);
    await continueOn(scheme);
    await signIn(scheme);
    await remoteSync(scheme);
  }
  console.log('Dialogs: each opened with its read held, kept its height, and rendered alone.');
} finally {
  await browser.close();
}
