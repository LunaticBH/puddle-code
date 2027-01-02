/* global document, window, performance, requestAnimationFrame, MutationObserver, sessionStorage, Element, CSSAnimation */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';

// Shut down (roadmap shutdown.md P1d) in the UI-only preview, with synthetic sessions: a working
// agent, an idle agent, a terminal with an agent hint, an armed huddle, a plain terminal and
// another profile's session (src/dev/preview/shutdown.ts picks the scenario before the page
// loads). It opens the dialog from Settings, the palette and the host menu five times each and
// times every open from the pointer event, as perf-popups.mjs does: the dialog's node must be in
// the page within 100 ms and its appear animation ended within 115 ms after that, while the review
// is still pending (the preview answers it after 1.5 s), and the dialog must keep its height
// when the review lands. It then runs a shut down through Stopping to Stopped, shows the calm
// strip, checks that a stopped window makes no request at all, and Start Puddle. It checks that
// the consent POSTed is exactly what Working now shows, from the review on screen, and that a
// stop answered "changed" is never resent. Incomplete, every refusal and Cancel the earlier shut
// down follow. A nohup host (P4) is offered it with no boot promise and no Remote access step,
// and the entries are hidden in a stopped window, on an older host and on a none host. Reduced
// motion animates nothing. A local Windows home (P5) is timed the same way and checked through
// review, Stopping, Stopped and a supervisor that did not exit. Set SCREENSHOT_DIR to keep each
// state in light and dark.
// Each timed open waits for the surface it opens from to finish animating first.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const RUNS = 5;
const BUDGET = { mount: 100, settle: 115 };
const DIALOG = '[data-shutdown-dialog]';
const browser = await chromium.launch({ headless: true });
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function open(scenario, options = {}, delay = 1500) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    ...options,
  });
  await context.addInitScript(
    ([name, ms]) => {
      if (name) sessionStorage.setItem('puddle-preview-shutdown', name);
      sessionStorage.setItem('puddle-preview-shutdown-delay', String(ms));
    },
    [scenario, delay],
  );
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL('project/0000000002', base).href);
  await closeReleaseNotes(page);
  await page.getByRole('button', { name: 'New agent', exact: true }).first().waitFor();
  await page.waitForTimeout(1500);
  return { context, page, errors };
}

/** Arms the page: the next pointer or key event is time zero. Records the state at mount. */
function arm(page) {
  return page.evaluate((target) => {
    const m = { t0: null, inDom: null, state: null, checking: null, frames: [], running: [] };
    window.__popup = m;
    const observer = new MutationObserver(() => {
      const node = document.querySelector(target);
      if (m.t0 !== null && m.inDom === null && node) {
        m.inDom = performance.now() - m.t0;
        m.state = node.getAttribute('data-shutdown-state');
        m.checking = node.textContent.includes('Checking what is running');
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const start = () => {
      if (m.t0 !== null) return;
      m.t0 = performance.now();
      const tick = (timestamp) => {
        const now = timestamp - m.t0;
        m.frames.push(now);
        let own = 0;
        for (const a of document.getAnimations()) {
          const node = a.effect?.target;
          if (a.playState !== 'running' || !(node instanceof Element)) continue;
          const overlay = a instanceof CSSAnimation && a.animationName.startsWith('overlay-');
          if (overlay && (node.matches(target) || node.matches('.overlay-backdrop-motion'))) own++;
        }
        m.running.push(own);
        if (now < 600) requestAnimationFrame(tick);
        else {
          observer.disconnect();
          m.done = true;
        }
      };
      requestAnimationFrame(tick);
    };
    document.addEventListener('pointerdown', start, { capture: true, once: true });
    document.addEventListener('keydown', start, { capture: true, once: true });
  }, DIALOG);
}

async function collect(page) {
  await page.waitForFunction(() => window.__popup?.done === true, null, { timeout: 5000 });
  return page.evaluate(() => {
    const m = window.__popup;
    let settled = null;
    for (let i = m.running.length - 1; i >= 0 && settled === null; i--)
      if (m.running[i] > 0) settled = m.frames[Math.min(i + 1, m.frames.length - 1)];
    return {
      mount: m.inDom === null ? null : Math.round(m.inDom),
      settle: settled === null ? null : Math.max(0, Math.round(settled - m.inDom)),
      state: m.state,
      checking: m.checking,
    };
  });
}

/** The top bar's command field opens the palette, as a click does for the owner. */
const palette = (page) =>
  page.getByRole('button', { name: 'Open command palette', exact: true }).click();

const ENTRIES = [
  {
    label: 'Settings',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
      const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
      await settings.getByRole('button', { name: 'Host', exact: true }).click();
      await settings.locator('[data-shutdown-setting]').scrollIntoViewIfNeeded();
    },
    open: (page) => page.getByRole('button', { name: 'Shut down…', exact: true }).click(),
    after: (page) => page.keyboard.press('Escape'),
  },
  {
    label: 'Command palette',
    prepare: async (page) => {
      await palette(page);
      await page.getByPlaceholder('Type a command or search…').fill('Shut down');
    },
    open: (page) => page.getByRole('option', { name: 'Shut down Puddle…' }).click(),
  },
  {
    label: 'Host menu',
    prepare: (page) => page.getByRole('link', { name: /all projects/i }).click({ button: 'right' }),
    open: (page) => page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click(),
  },
];

async function shoot(page, name) {
  if (!shots) return;
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shots, `shutdown-${name}.png`) });
}

const dialog = (page) => page.locator(DIALOG);

/**
 * Waits until no overlay animation runs and then a quiet 300 ms, as perf-popups.mjs leaves between
 * runs, so a timed open measures the Shut down dialog alone and not the surface it opens from.
 */
async function quiet(page) {
  await page.waitForFunction(
    () =>
      !document
        .getAnimations()
        .some(
          (a) =>
            a.playState === 'running' &&
            a instanceof CSSAnimation &&
            a.animationName.startsWith('overlay-'),
        ),
  );
  await page.waitForTimeout(300);
}

/** The ids under Working now, as the dialog shows them. */
const workingIds = (page) =>
  page
    .locator('[data-shutdown-working] [data-shutdown-session]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-shutdown-session')).sort());

/** What the preview served and received (src/dev/preview/shutdown.ts). */
const sent = (page) => page.evaluate(() => window.__previewShutdown ?? { reviews: [], posts: [] });

const DRAFT = '00000000-0000-4000-8000-000000000502';

const WINDOWS_SIGN_IN =
  "Puddle's background supervisor stops too. Puddle starts again when you sign in to Windows, open Puddle or choose Start Puddle.";
const WINDOWS_LAUNCH =
  "Puddle's background supervisor stops too. Nothing starts Puddle again until you open it or choose Start Puddle.";
const WINDOWS_NOTE =
  'Programs an agent opened in their own window or in the background may keep running.';
const SUPERVISOR_LEFT =
  "The daemon stopped, but Puddle's background supervisor did not exit. Nothing was killed. Signing out of Windows ends it.";
const START_REFUSED =
  'Puddle did not start. Its old background supervisor may still be exiting. Wait a moment, then open Puddle again. If it still does not start, sign out of Windows and back in, then open Puddle.';

/**
 * Presses Start Puddle in `selector` once the frontend is gone, as after a real failed refresh:
 * it must fail at once and keep the line, never wait out a refresh that cannot happen.
 */
async function startFailsFast(page, selector) {
  const scope = page.locator(selector);
  const before = Date.now();
  await scope.getByRole('button', { name: 'Start Puddle', exact: true }).click();
  await page.waitForTimeout(100);
  await scope.getByRole('button', { name: 'Start Puddle', exact: true }).waitFor();
  await page.waitForFunction(
    (selector) => !document.querySelector(selector)?.textContent?.includes('Starting'),
    selector,
    { timeout: 3000 },
  );
  const ms = Date.now() - before;
  assert.ok(ms < 3000, `a Start with no frontend took ${ms} ms`);
  assert.ok((await scope.innerText()).includes(START_REFUSED), 'the refused line went away');
  return ms;
}

try {
  const failures = [];
  // 1. Each entry opens the dialog within the popup budget, before the review resolves. The
  // Windows home (P5) is timed as well: its Afterwards lines differ, so its height is checked.
  for (const timed of ['review', 'windows']) {
    console.log(`scenario ${timed}`);
    const { context, page, errors } = await open(timed);
    for (const entry of ENTRIES) {
      const runs = [];
      for (let i = 0; i < RUNS; i++) {
        await entry.prepare(page);
        await quiet(page);
        await arm(page);
        await entry.open(page);
        await dialog(page).waitFor({ timeout: 3000 });
        const run = await collect(page);
        assert.notEqual(run.mount, null, `${entry.label} run ${i + 1}: no dialog`);
        assert.notEqual(run.settle, null, `${entry.label} run ${i + 1}: no appear animation`);
        assert.equal(run.state, 'cached', `${entry.label} run ${i + 1}: a read resolved first`);
        assert.equal(run.checking, true, `${entry.label}: no pending line`);
        runs.push(run);
        if (i === 0) {
          // The height holds when the review lands.
          const before = await dialog(page).evaluate((node) => node.getBoundingClientRect().height);
          await page.locator('[data-shutdown-state="review"]').waitFor();
          const after = await dialog(page).evaluate((node) => node.getBoundingClientRect().height);
          assert.equal(Math.round(after), Math.round(before), `${entry.label}: height jumped`);
          console.log(`${entry.label.padEnd(16)} height ${Math.round(before)} before and after`);
        }
        await page.keyboard.press('Escape');
        await dialog(page).waitFor({ state: 'detached', timeout: 3000 });
        if (entry.after) await entry.after(page);
        await page.waitForTimeout(300);
      }
      const row = {
        mount: median(runs.map((r) => r.mount)),
        settle: median(runs.map((r) => r.settle)),
      };
      console.log(
        `${entry.label.padEnd(16)} median ${JSON.stringify(row)} runs ${runs.map((r) => `${r.mount}/${r.settle}`).join(' ')}`,
      );
      if (row.mount > BUDGET.mount) failures.push(`${timed} ${entry.label} mount ${row.mount}`);
      if (row.settle > BUDGET.settle) failures.push(`${timed} ${entry.label} settle ${row.settle}`);
    }
    assert.deepEqual(errors, []);
    await context.close();
  }

  for (const scheme of ['light', 'dark']) {
    // 2. Review, then Stopping, Stopped, the strip, no requests, Start Puddle.
    {
      const { context, page, errors } = await open('review', { colorScheme: scheme }, 600);
      await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
      await shoot(page, `cached-${scheme}`);
      await page.locator('[data-shutdown-state="review"]').waitFor();
      const text = await dialog(page).innerText();
      for (const expected of [
        'Shut down Puddle on UI preview',
        'Working now',
        'Fix the flaky upload test',
        'Release checks',
        'Stopping a session mid-turn loses the unfinished turn.',
        'The agent running in this terminal is stopped.',
        'Draft the release notes',
        'armed: its triggers stop firing',
        'Commands running in terminals are ended and not restarted.',
        '1 notebook kernel and 2 compilation watches are interrupted and not replayed.',
        'Remote access stops until Puddle next starts.',
        'The system service stays installed and stopped.',
      ])
        assert.ok(text.includes(expected), `review lacks "${expected}"`);
      assert.ok(!text.includes('Tidy the website copy'), 'another profile shows collapsed');
      await page.locator('[data-shutdown-others] summary').click();
      await page.getByText('Tidy the website copy').waitFor();
      await shoot(page, `review-${scheme}`);
      // The consent sent is what Working now shows, from the review the owner saw.
      const working = await workingIds(page);
      assert.equal(working.length, 2, 'Working now lists the agent and the terminal');
      await page.locator('[data-shutdown-confirm]').click();
      await page.locator('[data-shutdown-progress="stopping"]').waitFor();
      {
        const { reviews, posts } = await sent(page);
        assert.equal(posts.length, 1, 'one stop sent');
        assert.deepEqual([...posts[0].consented].sort(), working);
        assert.equal(posts[0].review_id, reviews.at(-1));
        assert.equal(posts[0].fingerprint, 'preview');
      }
      await shoot(page, `stopping-${scheme}`);
      await page.locator('[data-shutdown-progress="stopped"]').waitFor({ timeout: 10000 });
      const stopped = await dialog(page).innerText();
      assert.ok(stopped.includes('Puddle is stopped on UI preview.'));
      assert.ok(stopped.includes('Stopped 6 sessions, remote access and the daemon.'));
      await shoot(page, `stopped-${scheme}`);
      // One indicator at a time: the strip waits for the dialog to close.
      assert.equal(await page.locator('[data-stopped-strip]').count(), 0);
      await dialog(page).getByRole('button', { name: 'Close', exact: true }).first().click();
      await page.locator('[data-stopped-strip]').waitFor();
      assert.ok(
        (await page.locator('[data-stopped-strip]').innerText()).includes('Puddle is stopped.'),
      );
      await shoot(page, `strip-${scheme}`);
      // Nothing polls in a stopped window: no request of any kind in five seconds.
      const before = await page.evaluate(() => window.__previewRequests);
      await page.waitForTimeout(5000);
      assert.equal(
        await page.evaluate(() => window.__previewRequests),
        before,
        'a stopped window made requests',
      );
      await page.getByRole('button', { name: 'Start Puddle', exact: true }).click();
      await page.locator('[data-stopped-strip]').waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
      await context.close();
    }
    // 2b. A host with no service manager (P4): offered, with no boot promise, its remote access
    // left running and no Remote access step.
    {
      const { context, page, errors } = await open('nohup', { colorScheme: scheme }, 0);
      await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
      await page.locator('[data-shutdown-state="review"]').waitFor();
      const text = await dialog(page).innerText();
      for (const expected of [
        'Remote access was started outside Puddle and keeps running.',
        'The daemon stays stopped until the next launch, or Start Puddle.',
        'Nothing starts it with the host.',
      ])
        assert.ok(text.includes(expected), `nohup review lacks "${expected}"`);
      for (const absent of ['Remote access stops until', 'next boot', 'next login'])
        assert.ok(!text.includes(absent), `nohup review says "${absent}"`);
      // The dialog's description names only what this host stops: remote access keeps running.
      const description = await dialog(page).getByText('Stops every session').textContent();
      assert.equal(description, 'Stops every session and the daemon on this host.');
      await shoot(page, `nohup-review-${scheme}`);
      await page.locator('[data-shutdown-confirm]').click();
      await page.locator('[data-shutdown-progress="stopping"]').waitFor();
      assert.equal(
        await page.locator('li', { hasText: 'Remote access' }).count(),
        0,
        'a nohup host shows a Remote access step',
      );
      await page.locator('[data-shutdown-progress="stopped"]').waitFor({ timeout: 10000 });
      const stopped = await dialog(page).innerText();
      assert.ok(stopped.includes('Stopped 6 sessions and the daemon.'));
      assert.ok(!stopped.includes('next boot'));
      await shoot(page, `nohup-stopped-${scheme}`);
      assert.deepEqual(errors, []);
      await context.close();
    }
    // 2c. The Settings entry on that host says the same, and never names remote access.
    {
      const { context, page, errors } = await open('nohup', { colorScheme: scheme }, 0);
      await ENTRIES[0].prepare(page);
      const setting = page.locator('[data-shutdown-setting]');
      const entry = await setting.innerText();
      assert.ok(entry.includes('Stops every session and the daemon on this host.'), entry);
      assert.ok(!/remote access/i.test(entry), `nohup setting names remote access: ${entry}`);
      await shoot(page, `nohup-setting-${scheme}`);
      assert.deepEqual(errors, []);
      await context.close();
    }
    // 2d. A local Windows home (P5): what starts Puddle again comes from windows_start, the
    // note about programs outside the console shows at once, and there is no Remote access
    // step. Review, Stopping held at its Daemon step, Stopped, and the supervisor left running.
    {
      const { context, page, errors } = await open('windows', { colorScheme: scheme }, 600);
      await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
      await dialog(page).waitFor();
      // Known from the frontend's status, before the review: it never moves anything.
      assert.ok((await dialog(page).innerText()).includes(WINDOWS_NOTE), 'no Windows note at once');
      await page.locator('[data-shutdown-state="review"]').waitFor();
      const text = await dialog(page).innerText();
      for (const expected of ['Working now', WINDOWS_SIGN_IN, WINDOWS_NOTE])
        assert.ok(text.includes(expected), `windows review lacks "${expected}"`);
      for (const absent of ['Remote access', 'system service', 'next boot', 'next login'])
        assert.ok(!text.includes(absent), `windows review says "${absent}"`);
      const description = await dialog(page).getByText('Stops every session').textContent();
      assert.equal(description, 'Stops every session and the daemon on this computer.');
      await shoot(page, `windows-review-${scheme}`);
      await page.locator('[data-shutdown-confirm]').click();
      await page.locator('[data-shutdown-progress="stopping"]').waitFor();
      assert.equal(
        await page.locator('li', { hasText: 'Remote access' }).count(),
        0,
        'a Windows home with no connector shows a Remote access step',
      );
      await page.locator('[data-shutdown-progress="stopped"]').waitFor({ timeout: 10000 });
      const stopped = await dialog(page).innerText();
      for (const expected of [
        'Puddle is stopped on UI preview.',
        'Stopped 6 sessions and the daemon.',
        WINDOWS_SIGN_IN,
        WINDOWS_NOTE,
      ])
        assert.ok(stopped.includes(expected), `windows stopped lacks "${expected}"`);
      await shoot(page, `windows-stopped-${scheme}`);
      await dialog(page).getByRole('button', { name: 'Close', exact: true }).first().click();
      await page.locator('[data-stopped-strip]').waitFor();
      await page.getByRole('button', { name: 'Start Puddle', exact: true }).click();
      await page.locator('[data-stopped-strip]').waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
      await context.close();
    }
    {
      // A connector another process serves keeps running, said as on a nohup host (fork 75).
      const { context, page, errors } = await open('windows-kept', { colorScheme: scheme }, 0);
      await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
      await page.locator('[data-shutdown-state="review"]').waitFor();
      const text = await dialog(page).innerText();
      assert.ok(
        text.includes('Remote access was started outside Puddle and keeps running.'),
        'no kept connector line',
      );
      assert.ok(!text.includes('Remote access stops'), 'a kept connector said to stop');
      const description = await dialog(page).getByText('Stops every session').textContent();
      assert.equal(description, 'Stops every session and the daemon on this computer.');
      await shoot(page, `windows-kept-review-${scheme}`);
      await page.locator('[data-shutdown-confirm]').click();
      await page.locator('[data-shutdown-progress="stopping"]').waitFor();
      assert.equal(
        await page.locator('li', { hasText: 'Remote access' }).count(),
        0,
        'a kept Windows connector shows a Remote access step',
      );
      await page.locator('[data-shutdown-progress="stopped"]').waitFor({ timeout: 10000 });
      assert.deepEqual(errors, []);
      await context.close();
    }
    {
      const { context, page, errors } = await open('windows-launch', { colorScheme: scheme }, 0);
      await ENTRIES[0].prepare(page);
      const entry = await page.locator('[data-shutdown-setting]').innerText();
      assert.ok(entry.includes('Stops every session and the daemon on this computer.'), entry);
      await page.keyboard.press('Escape');
      await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
      await page.locator('[data-shutdown-state="review"]').waitFor();
      const text = await dialog(page).innerText();
      assert.ok(text.includes(WINDOWS_LAUNCH), 'windows-launch review lacks its line');
      assert.ok(!text.includes('sign in to Windows'), 'a home with no logon task names sign-in');
      await shoot(page, `windows-launch-review-${scheme}`);
      assert.deepEqual(errors, []);
      await context.close();
    }
    {
      const { context, page, errors } = await open('windows-stopping', { colorScheme: scheme }, 0);
      await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
      await page.locator('[data-shutdown-state="review"]').waitFor();
      await page.locator('[data-shutdown-confirm]').click();
      await page.locator('li[data-state="active"]', { hasText: 'Daemon' }).waitFor();
      await shoot(page, `windows-stopping-${scheme}`);
      assert.deepEqual(errors, []);
      await context.close();
    }
    {
      const { context, page, errors } = await open(
        'windows-incomplete',
        { colorScheme: scheme },
        0,
      );
      await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
      await page.locator('[data-shutdown-state="review"]').waitFor();
      await page.locator('[data-shutdown-confirm]').click();
      await page.locator('[data-shutdown-progress="incomplete"]').waitFor({ timeout: 10000 });
      const text = await dialog(page).innerText();
      assert.ok(text.includes('Shut down did not finish.'));
      assert.ok(text.includes(SUPERVISOR_LEFT), 'no supervisor line');
      assert.ok(!text.includes('left running, so what did not stop'), 'daemon named as running');
      // The daemon is stopped: Start brings it back, a fresh review could not.
      const buttons = await dialog(page).getByRole('button').allInnerTexts();
      assert.ok(buttons.includes('Start Puddle'), `buttons ${buttons}`);
      assert.ok(!buttons.includes('Shut down again'), `buttons ${buttons}`);
      await shoot(page, `windows-incomplete-${scheme}`);
      // Start is refused while the old supervisor may be exiting. As in the real product,
      // the refresh ended this window's own frontend first, so nothing serves it any more:
      // the line never sends the owner to puddle refresh, or to Start Puddle again.
      await dialog(page).getByRole('button', { name: 'Start Puddle', exact: true }).click();
      await dialog(page).getByRole('alert').filter({ hasText: START_REFUSED }).waitFor();
      const refused = await dialog(page).innerText();
      assert.ok(!refused.includes('puddle refresh'), 'refresh advised');
      assert.ok(!refused.includes('choose Start Puddle again'), 'a dead Start advised');
      assert.ok(
        await page.evaluate(() => window.__previewShutdown?.frontendGone === true),
        'the preview frontend still answers after a failed refresh',
      );
      await shoot(page, `windows-start-refused-${scheme}`);
      // A Start still offered fails at once and keeps the line.
      const dialogMs = await startFailsFast(page, DIALOG);
      await dialog(page).getByRole('button', { name: 'Close', exact: true }).first().click();
      const strip = page.locator('[data-stopped-strip]');
      await strip.filter({ hasText: START_REFUSED }).waitFor();
      await shoot(page, `windows-strip-refused-${scheme}`);
      const stripMs = await startFailsFast(page, '[data-stopped-strip]');
      console.log(`windows ${scheme}: a second Start failed in ${dialogMs} and ${stripMs} ms`);
      assert.deepEqual(errors, []);
      await context.close();
    }
    {
      // Closed before Start: the strip carries the supervisor line too (fork 75).
      const { context, page, errors } = await open(
        'windows-incomplete',
        { colorScheme: scheme },
        0,
      );
      await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
      await page.locator('[data-shutdown-state="review"]').waitFor();
      await page.locator('[data-shutdown-confirm]').click();
      await page.locator('[data-shutdown-progress="incomplete"]').waitFor({ timeout: 10000 });
      await dialog(page).getByRole('button', { name: 'Close', exact: true }).first().click();
      await page
        .locator('[data-stopped-strip]', { hasText: `Puddle is stopped. ${SUPERVISOR_LEFT}` })
        .waitFor();
      await shoot(page, `windows-strip-left-${scheme}`);
      assert.deepEqual(errors, []);
      await context.close();
    }
    // 3. Stopping held at its Remote access step.
    {
      const { context, page, errors } = await open('stopping', { colorScheme: scheme }, 0);
      await palette(page);
      await page.getByPlaceholder('Type a command or search…').fill('Shut down');
      await page.getByRole('option', { name: 'Shut down Puddle…' }).click();
      await page.locator('[data-shutdown-state="review"]').waitFor();
      await page.locator('[data-shutdown-confirm]').click();
      await page.locator('li[data-state="active"]', { hasText: 'Remote access' }).waitFor();
      await shoot(page, `stopping-held-${scheme}`);
      assert.deepEqual(errors, []);
      await context.close();
    }
    // 4. Incomplete, and every refusal.
    for (const [scenario, expect] of [
      ['incomplete', 'Draft the release notes started working after you reviewed.'],
      ['incomplete-services', 'stays off until Puddle is next started after a shut down'],
      ['refused-unsupported_supervision', 'Puddle cannot stop its daemon on this host.'],
      ['refusal-update_in_progress', 'An update is being applied. Shut down after it finishes.'],
      ['refusal-busy', 'Puddle is preparing an update. Try again shortly.'],
      ['refusal-removal_in_progress', 'Puddle is being removed from this host'],
      ['refusal-shutdown_in_progress', 'An earlier shut down is still running.'],
    ]) {
      const { context, page, errors } = await open(scenario, { colorScheme: scheme }, 0);
      await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
      if (!scenario.startsWith('refusal-')) {
        await page.locator('[data-shutdown-state="review"]').waitFor();
        await page.locator('[data-shutdown-confirm]').click();
      }
      await page.getByText(expect, { exact: false }).waitFor({ timeout: 10000 });
      const buttons = await dialog(page).getByRole('button').allInnerTexts();
      if (scenario.startsWith('refus'))
        assert.ok(!buttons.includes('Shut down'), `${scenario} offers Shut down`);
      await shoot(page, `${scenario}-${scheme}`);
      if (scenario === 'refusal-shutdown_in_progress') {
        await page
          .getByRole('button', { name: 'Cancel the earlier shut down', exact: true })
          .click();
        await page.locator('[data-shutdown-state="review"]').waitFor();
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
  }

  // 5. A stop answered "changed" sends nothing again: the review is read afresh in place, and the
  // next Shut down consents to what that new review shows.
  {
    const { context, page, errors } = await open('changed', {}, 0);
    await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
    await page.locator('[data-shutdown-state="review"]').waitFor();
    const first = await workingIds(page);
    assert.ok(!first.includes(DRAFT), 'the first review has Draft the release notes idle');
    await page.locator('[data-shutdown-confirm]').click();
    await page.getByText('What is running changed.', { exact: false }).waitFor();
    await page.locator(`[data-shutdown-working] [data-shutdown-session="${DRAFT}"]`).waitFor();
    await page.waitForTimeout(1500);
    let record = await sent(page);
    assert.equal(record.posts.length, 1, 'a changed answer was resent');
    assert.equal(await page.locator('[data-shutdown-progress]').count(), 0, 'followed a refusal');
    const second = await workingIds(page);
    assert.ok(second.includes(DRAFT), 'the new review shows Draft the release notes working');
    await page.locator('[data-shutdown-confirm]').click();
    await page.locator('[data-shutdown-progress]').first().waitFor();
    record = await sent(page);
    assert.equal(record.posts.length, 2, 'one stop per press');
    assert.deepEqual([...record.posts[1].consented].sort(), second);
    assert.equal(record.posts[1].review_id, record.reviews.at(-1));
    assert.notEqual(record.posts[1].review_id, record.posts[0].review_id);
    assert.equal(record.posts[1].fingerprint, 'preview-changed');
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 6. A window already showing Puddle stopped offers Start Puddle, not another review: the
  // palette and the host menu no longer offer Shut down.
  {
    const { context, page, errors } = await open('review', {}, 0);
    await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
    await page.locator('[data-shutdown-state="review"]').waitFor();
    await page.locator('[data-shutdown-confirm]').click();
    await page.locator('[data-shutdown-progress="stopped"]').waitFor({ timeout: 10000 });
    await dialog(page).getByRole('button', { name: 'Close', exact: true }).first().click();
    await page.locator('[data-stopped-strip]').waitFor();
    await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Host updates', exact: true }).waitFor();
    assert.equal(await page.getByRole('menuitem', { name: 'Shut down Puddle…' }).count(), 0);
    await page.keyboard.press('Escape');
    await palette(page);
    await page.getByPlaceholder('Type a command or search…').fill('Shut down');
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole('option', { name: 'Shut down Puddle…' }).count(), 0);
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 7. Hidden on an older host and where the frontend cannot stop the daemon.
  for (const scenario of ['old-host', 'none']) {
    const { context, page, errors } = await open(scenario, {}, 0);
    await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Host updates', exact: true }).waitFor();
    assert.equal(await page.getByRole('menuitem', { name: 'Shut down Puddle…' }).count(), 0);
    await page.keyboard.press('Escape');
    await palette(page);
    await page.getByPlaceholder('Type a command or search…').fill('Shut down');
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole('option', { name: 'Shut down Puddle…' }).count(), 0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: 'Host', exact: true }).click();
    await settings.getByText('Auto-resume').waitFor();
    assert.equal(await page.locator('[data-shutdown-setting]').count(), 0, `${scenario} setting`);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 8. Reduced motion: the dialog opens with no animation running.
  {
    const { context, page, errors } = await open('review', { reducedMotion: 'reduce' }, 0);
    await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Shut down Puddle…', exact: true }).click();
    await dialog(page).waitFor();
    const running = await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            resolve(document.getAnimations().filter((a) => a.playState === 'running').length),
          ),
        ),
    );
    assert.equal(running, 0, 'the dialog animates with reduced motion');
    assert.deepEqual(errors, []);
    await context.close();
  }

  assert.deepEqual(failures, [], `over budget: ${failures.join('; ')}`);
  console.log(
    'Shut down: each entry opens the dialog within the popup budget before the review resolves, ' +
      'its height holds, Stopping reaches Stopped and the strip, a stopped window makes no request, ' +
      'Start Puddle resumes, Incomplete and every refusal are worded, the consent sent is what ' +
      'Working now shows, a changed answer is never resent, and the entries are hidden in a ' +
      'stopped window, ' +
      'on an older host and a none host. A nohup host is offered it with no boot promise. ' +
      'A Windows home says what starts it again, warns about programs outside the console and ' +
      'reports a supervisor that did not exit.',
  );
} finally {
  await browser.close();
}
