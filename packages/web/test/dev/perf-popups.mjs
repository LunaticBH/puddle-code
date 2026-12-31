/* global document, window, performance, requestAnimationFrame, MutationObserver, getComputedStyle, Element, CSSAnimation, localStorage */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';

// Popup timing (roadmap responsiveness L1, section 4). Opens the Settings dialog, the New agent
// dialog, the Layouts popover and the host menu five times each in the UI-only preview and times
// every open from the pointer event. It bounds two parts separately, since a development build
// spends a long task mounting a dialog: from the event to the popup node entering the page, and
// from that node to the end of the overlay's own appear animation (the keyframes named overlay-*
// on the popup and its backdrop). It also counts the frames in the 300 ms after the node is in
// the page and the longest of them. Motion of controls inside the popup, such as a hover surface
// sliding to the focused row, is printed as "inner" and not bounded: it is not the popup
// arriving. Every run is printed, the medians are checked, and a popup that does not open, or
// opens with no overlay animation at all, fails the script. Reduced motion must still remove
// every overlay animation. Headless Chromium paints in software, so this guards against
// regressions on a slow graphics path. It does not show what a release build does on a real GPU.
// Set SCREENSHOT_DIR to keep the Settings dialog in light, under a host accent and in dark.
// RUNS sets the opens per popup (at least five).
// Under software rendering (WebGL names SwiftShader or llvmpipe, or there is no WebGL) the bounds are
// asserted with translucentPanels off, as they were decided, and the default appearance is measured
// and printed only. Under hardware rendering they are asserted with the default appearance.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const RUNS = Math.max(5, Number(process.env.RUNS ?? 5));
// The bounds decided for L1 (roadmap section 4). settle: the 90 ms animation, read on a frame.
const BUDGET = {
  dialog: { mount: 100, settle: 115 },
  popover: { mount: 40, settle: 110 },
  menu: { mount: 40, settle: 110 },
};
// Of the 18 frames a 60 Hz display shows in 300 ms. Frame gaps are read from the frame
// timestamps, so they come in steps of 16.7 ms: 34 allows one dropped frame in a row, no more.
const FRAMES_WINDOW = 300;
const FRAMES_AFTER_MOUNT = 15;
const WORST_FRAME = 34;
// A Radix popover's content is also a dialog, and a tooltip also sits in a popper wrapper.
const SELECTOR = {
  dialog: '[role="dialog"]:not([data-radix-popper-content-wrapper] *)',
  popover: '[data-radix-popper-content-wrapper] [role="dialog"]',
  menu: '[role="menu"]',
};

const browser = await chromium.launch({ headless: true });
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** The WebGL renderer string, or null without WebGL, read in a blank page of its own. */
async function webglRenderer() {
  const context = await browser.newContext();
  const page = await context.newPage();
  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return String(name);
  });
  await context.close();
  return renderer;
}

/**
 * Opens the workspace in a fresh context with no popup showing. `translucent: false` stores
 * translucentPanels off before the app loads, as the Appearance switch does.
 */
async function workspace({ translucent = true, ...options } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    ...options,
  });
  if (!translucent)
    await context.addInitScript(() => {
      const key = 'puddle.client-settings';
      const stored = JSON.parse(localStorage.getItem(key) ?? '{}');
      localStorage.setItem(key, JSON.stringify({ ...stored, translucentPanels: false }));
    });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL('project/0000000002', base).href);
  await closeReleaseNotes(page);
  await page.getByRole('button', { name: 'New agent', exact: true }).first().waitFor();
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('[role="dialog"],[role="menu"]').count(), 0, 'nothing open');
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.translucentPanels),
    String(translucent),
    'translucent panels as asked',
  );
  return { context, page, errors };
}

/** Arms the page: the next pointer or key event is time zero. */
function arm(page, selector) {
  return page.evaluate(
    ([target, frameWindow]) => {
      const m = {
        t0: null,
        inDom: null,
        frames: [],
        running: [],
        inner: [],
        frameWindow,
        done: false,
      };
      window.__popup = m;
      const observer = new MutationObserver(() => {
        if (m.t0 !== null && m.inDom === null && document.querySelector(target))
          m.inDom = performance.now() - m.t0;
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const start = () => {
        if (m.t0 !== null) return;
        m.t0 = performance.now();
        // The frame's own timestamp, not performance.now() inside the callback, so a gap is
        // the time between two frames and carries no script jitter.
        const tick = (timestamp) => {
          const now = timestamp - m.t0;
          m.frames.push(now);
          // The popup's own appear and its backdrop, never a tooltip on the trigger. Anything
          // else that moves inside the popup is counted apart.
          let own = 0;
          let inner = 0;
          for (const a of document.getAnimations()) {
            const node = a.effect?.target;
            if (a.playState !== 'running' || !(node instanceof Element)) continue;
            const overlay = a instanceof CSSAnimation && a.animationName.startsWith('overlay-');
            if (overlay && (node.matches(target) || node.matches('.overlay-backdrop-motion')))
              own++;
            else if (node.closest(target) !== null) inner++;
          }
          m.running.push(own);
          m.inner.push(inner);
          if (now < 900) requestAnimationFrame(tick);
          else {
            observer.disconnect();
            m.done = true;
          }
        };
        requestAnimationFrame(tick);
      };
      document.addEventListener('pointerdown', start, { capture: true, once: true });
      document.addEventListener('keydown', start, { capture: true, once: true });
    },
    [selector, FRAMES_WINDOW],
  );
}

async function collect(page) {
  await page.waitForFunction(() => window.__popup?.done === true, null, { timeout: 5000 });
  return page.evaluate(() => {
    const m = window.__popup;
    if (m.inDom === null) return { mount: null };
    /** The frame after the last one on which any of `counts` ran, or null when none ran. */
    const lastRunning = (counts) => {
      for (let i = counts.length - 1; i >= 0; i--)
        if (counts[i] > 0) return m.frames[Math.min(i + 1, m.frames.length - 1)];
      return null;
    };
    const settled = lastRunning(m.running);
    const inner = lastRunning(m.inner);
    const after = m.frames
      .slice(1)
      .map((end, i) => ({ start: m.frames[i], end }))
      .filter((gap) => gap.start >= m.inDom && gap.end <= m.inDom + m.frameWindow);
    return {
      mount: Math.round(m.inDom),
      animated: settled !== null,
      settle: settled === null ? 0 : Math.max(0, Math.round(settled - m.inDom)),
      inner: inner === null ? 0 : Math.max(0, Math.round(inner - m.inDom)),
      frames: after.length,
      worst: Math.round(Math.max(0, ...after.map((gap) => gap.end - gap.start))),
      // Where the longest frame starts, from mount, so a dropped frame can be traced.
      worstAt: Math.round(
        after.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a), {
          start: m.inDom,
          end: m.inDom,
        }).start - m.inDom,
      ),
    };
  });
}

/** Opens one popup RUNS times and returns the medians. Fails loudly if it does not open. */
async function time(page, popup) {
  const selector = SELECTOR[popup.kind];
  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    await arm(page, selector);
    await popup.open(page);
    await page
      .locator(selector)
      .first()
      .waitFor({ timeout: 3000 })
      .catch(() => {
        throw new Error(`${popup.label} did not open on run ${i + 1}`);
      });
    const run = await collect(page);
    assert.notEqual(run.mount, null, `${popup.label} never entered the page on run ${i + 1}`);
    assert.ok(run.animated, `${popup.label} showed no overlay animation on run ${i + 1}`);
    runs.push(run);
    await page.keyboard.press('Escape');
    await page.locator(selector).first().waitFor({ state: 'detached', timeout: 3000 });
    await page.waitForTimeout(350);
  }
  const row = Object.fromEntries(
    ['mount', 'settle', 'inner', 'frames', 'worst'].map((key) => [
      key,
      median(runs.map((r) => r[key])),
    ]),
  );
  console.log(
    `${popup.label.padEnd(18)} median ${JSON.stringify(row)} runs ${runs
      .map((r) => `${r.mount}/${r.settle}/${r.inner}/${r.frames}/${r.worst}@${r.worstAt}`)
      .join(' ')}`,
  );
  return row;
}

const POPUPS = [
  {
    label: 'Settings dialog',
    kind: 'dialog',
    open: (page) => page.getByRole('button', { name: 'Settings', exact: true }).first().click(),
  },
  {
    label: 'New agent dialog',
    kind: 'dialog',
    open: (page) => page.getByRole('button', { name: 'New agent', exact: true }).first().click(),
  },
  {
    label: 'Layouts popover',
    kind: 'popover',
    open: (page) => page.getByRole('button', { name: 'Layouts', exact: true }).first().click(),
  },
  {
    label: 'Host menu',
    kind: 'menu',
    open: (page) => page.getByRole('link', { name: /all projects/i }).click({ button: 'right' }),
  },
];

/** Times every popup in `page` and returns the bounds it exceeds. */
async function measure(page) {
  const failures = [];
  for (const popup of POPUPS) {
    const row = await time(page, popup);
    const budget = BUDGET[popup.kind];
    if (row.mount > budget.mount)
      failures.push(`${popup.label} mount ${row.mount} > ${budget.mount}`);
    if (row.settle > budget.settle)
      failures.push(`${popup.label} settle ${row.settle} > ${budget.settle}`);
    if (row.frames < FRAMES_AFTER_MOUNT)
      failures.push(
        `${popup.label} ${row.frames} frames in ${FRAMES_WINDOW} ms < ${FRAMES_AFTER_MOUNT}`,
      );
    if (row.worst > WORST_FRAME)
      failures.push(`${popup.label} worst frame ${row.worst} > ${WORST_FRAME}`);
  }
  return failures;
}

let mode = 'mode not decided';
try {
  const renderer = await webglRenderer();
  const software = renderer === null || /swiftshader|llvmpipe/i.test(renderer);
  mode = software
    ? `Mode: software rendering (${renderer ?? 'no WebGL'}): bounds asserted with translucent ` +
      'panels off, the default appearance printed only.'
    : `Mode: hardware rendering (${renderer}): bounds asserted with the default appearance.`;
  console.log(
    'ms. mount: pointer event to the popup node entering the page. settle: from mount to the end ' +
      'of the overlay animation. inner: from mount to the end of any motion inside the popup (not ' +
      `bounded). frames: frames in the ${FRAMES_WINDOW} ms after mount. worst: the longest of them. ` +
      'runs: mount/settle/inner/frames/worst@where the worst frame starts, from mount.',
  );
  let failures = [];
  if (software) {
    // Translucent panels off, as the bounds were decided. These are the asserted numbers.
    console.log('Translucent panels off (asserted):');
    const opaque = await workspace({ colorScheme: 'light', translucent: false });
    failures = await measure(opaque.page);
    assert.deepEqual(opaque.errors, []);
    await opaque.context.close();
  }
  // Timing, as built, in the light theme: asserted under hardware rendering, printed under software.
  const { context, page, errors } = await workspace({ colorScheme: 'light' });
  console.log(`Default appearance (${software ? 'printed, not asserted' : 'asserted'}):`);
  const defaults = await measure(page);
  if (software) {
    if (defaults.length > 0)
      console.log(`Default appearance over the bounds: ${defaults.join('; ')}`);
  } else failures = defaults;

  // The overlays animate with the shared short durations and no backdrop filter.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.waitFor();
  const paint = await dialog.evaluate((element) => {
    const backdrop = document.querySelector('.overlay-backdrop-motion');
    return {
      animation: getComputedStyle(element).animationName,
      duration: getComputedStyle(element).animationDuration,
      backdrop: backdrop ? getComputedStyle(backdrop).backdropFilter : 'missing',
    };
  });
  assert.deepEqual(paint, { animation: 'overlay-appear', duration: '0.09s', backdrop: 'none' });
  if (process.env.SCREENSHOT_DIR) {
    await page.waitForTimeout(300);
    await page.screenshot({
      path: join(process.env.SCREENSHOT_DIR, 'perf-popups-dialog-light.png'),
    });
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  if (process.env.SCREENSHOT_DIR) {
    // The same dialog under a host accent, set as the header menu sets it.
    await page.getByRole('link', { name: /all projects/i }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Change host colour', exact: true }).click();
    const accents = page.getByRole('group', { name: 'Host accent', exact: true });
    await accents.getByRole('button', { name: 'blue', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.hostColour === 'blue');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await dialog.waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: join(process.env.SCREENSHOT_DIR, 'perf-popups-dialog-light-accent.png'),
    });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
  await context.close();

  if (process.env.SCREENSHOT_DIR) {
    const dark = await workspace({ colorScheme: 'dark' });
    await dark.page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await dark.page.getByRole('dialog', { name: 'Settings', exact: true }).waitFor();
    await dark.page.waitForTimeout(300);
    await dark.page.screenshot({
      path: join(process.env.SCREENSHOT_DIR, 'perf-popups-dialog-dark.png'),
    });
    assert.deepEqual(dark.errors, []);
    await dark.context.close();
  }

  // Reduced motion is unchanged: no overlay animates, and every popup still opens.
  const reduced = await workspace({ reducedMotion: 'reduce' });
  for (const popup of POPUPS) {
    await popup.open(reduced.page);
    const node = reduced.page.locator(SELECTOR[popup.kind]).first();
    await node.waitFor({ timeout: 3000 }).catch(() => {
      throw new Error(`${popup.label} did not open with reduced motion`);
    });
    const motion = await reduced.page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            resolve({
              running: document.getAnimations().filter((a) => a.playState === 'running').length,
            }),
          ),
        ),
    );
    assert.equal(motion.running, 0, `${popup.label} animates with reduced motion`);
    await reduced.page.keyboard.press('Escape');
    await node.waitFor({ state: 'detached', timeout: 3000 });
  }
  assert.deepEqual(reduced.errors, []);
  await reduced.context.close();

  if (failures.length > 0) {
    console.error(`over budget: ${failures.join('; ')}`);
    process.exitCode = 1;
  } else
    console.log(
      'Popups: Settings, New agent, Layouts and the host menu open within their budgets, overlays ' +
        'use 90 ms with no backdrop filter, and reduced motion animates none of them.',
    );
} finally {
  await browser.close();
  // The last line names the mode that ran.
  console.log(mode);
}
