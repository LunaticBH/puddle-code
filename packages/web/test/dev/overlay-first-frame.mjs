/* global document, window, requestAnimationFrame, MutationObserver, getComputedStyle, Element, CSSAnimation */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// Popups readable from their first frame (roadmap ui-quality, 2026-12-29, finding R3 of the
// integration acceptance record). A popup opens at once and is readable at once, so its own
// surface never lets the rows behind it show through its rows, not even while it grows in.
// For each popup this reads the first three frames after the popup's node enters the page: the
// opacity of the node times that of every ancestor, and the alpha of the surface's background.
// Both must be 1 on every one of those frames, while the popup's own overlay animation runs.
// HUMANS.md's gentle fade stays inside the surface: the first child of the surface that is not a
// disabled row (of the popup's node, or of its island where the node has no fill, as Settings) must
// run `overlay-content-appear` on the first frame, at an opacity of at least 0.8 on every frame.
// Primary and secondary text at that opacity over the surface must keep 4.5:1 (WCAG AA) on every
// frame, so the content fades in and is readable at once. A dimmed row of the surface (a disabled
// item, such as the current account in "Continue on…") never shows brighter than it rests: on
// every frame its opacity is at most the one it has once every animation has finished.
// Covered: the session menu that holds "Continue on…" (the row's menu button and a right click
// on the row, over the full session list of the migration fixture) and its account submenu,
// then in the workspace the host menu, the Layouts popover, the Settings dialog with one of
// its selects, and the command palette, in light and dark, with and without a preset accent.
// With reduced motion the session menu still opens, fully opaque, and animates nothing.
// Set SCREENSHOT_DIR to keep a screenshot of each popup on its first frame.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const FRAMES = 3;

const browser = await chromium.launch({ headless: true });

/**
 * Arms the page: the next node matching `selector` that is not already in the page is read on
 * its first FRAMES animation frames. With `pause`, the popup's own animations are paused on the
 * first frame, so a screenshot shows that frame. `surface` names the popup's own island inside
 * the node when the node itself has no fill, as the Settings dialog's section island.
 */
function arm(page, selector, pause, surface) {
  return page.evaluate(
    ([target, frames, hold, inner]) => {
      const known = new Set(document.querySelectorAll(target));
      const m = { frames: [], done: false, node: null, inner };
      window.__firstFrame = m;
      /** [r, g, b] in 0 to 255 of a computed colour, or null. */
      const channels = (colour) => {
        let match = /^rgba?\(([^)]+)\)$/.exec(colour);
        if (match)
          return match[1]
            .split(/[\s,/]+/)
            .filter(Boolean)
            .slice(0, 3)
            .map(Number);
        match = /^color\(srgb ([^)]+)\)$/.exec(colour);
        if (match)
          return match[1]
            .split(/[\s/]+/)
            .filter(Boolean)
            .slice(0, 3)
            .map((v) => Number(v) * 255);
        return null;
      };
      const luminance = (rgb) =>
        rgb
          .map((c) => {
            const v = c / 255;
            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          })
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const ratio = (a, b) => {
        const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
        return (x + 0.05) / (y + 0.05);
      };
      // The theme's text colours, as the root's tokens (with any host accent) resolve them.
      const probe = document.createElement('span');
      document.body.append(probe);
      const texts = ['--text-primary', '--text-secondary'].map((token) => {
        probe.style.color = `var(${token})`;
        return [token, channels(getComputedStyle(probe).color)];
      });
      probe.remove();
      const alpha = (colour) => {
        if (colour === 'transparent') return 0;
        const match = /^rgba?\(([^)]+)\)$/.exec(colour);
        if (!match) return `unparsed ${colour}`;
        const parts = match[1].split(/[\s,/]+/).filter(Boolean);
        return parts.length === 4 ? Number(parts[3]) : 1;
      };
      const read = (node) => {
        let opacity = 1;
        for (let n = node; n instanceof Element; n = n.parentElement)
          opacity *= Number(getComputedStyle(n).opacity);
        const own = node
          .getAnimations()
          .filter((a) => a instanceof CSSAnimation && a.animationName.startsWith('overlay-'));
        // The surface's own content (the node's, or its island's where the node has no fill): its
        // first shown child that is not a disabled row, since a disabled row settles dimmed at its
        // own opacity. A select puts a <style> first.
        const child = node.querySelector(
          `${inner ?? ':scope'} > :not(style, script, [data-disabled], [aria-disabled="true"])`,
        );
        const fill = getComputedStyle(inner ? node.querySelector(inner) : node).backgroundColor;
        const content = child ? Number(getComputedStyle(child).opacity) : null;
        // The lowest contrast of primary or secondary text at the content's opacity over the fill.
        let contrast = null;
        if (content !== null) {
          const bg = channels(fill);
          for (const [token, fg] of texts) {
            if (!bg || !fg) {
              contrast = `unparsed ${token} ${fill}`;
              break;
            }
            const shown = fg.map((c, i) => bg[i] + content * (c - bg[i]));
            const value = Math.round(ratio(shown, bg) * 100) / 100;
            if (contrast === null || value < contrast) contrast = value;
          }
        }
        // Every disabled row of the surface, by its opacity on this frame.
        const dimmed = [
          ...node.querySelectorAll(
            `${inner ?? ':scope'} > :is([data-disabled], [aria-disabled="true"], :disabled)`,
          ),
        ].map((row) => Number(getComputedStyle(row).opacity));
        const fade = child
          ? child
              .getAnimations()
              .filter((a) => a instanceof CSSAnimation && a.animationName.startsWith('overlay-'))
          : [];
        return {
          opacity,
          background: alpha(fill),
          animation: own.map((a) => a.animationName).join(' ') || 'none',
          content,
          contrast,
          contentAnimation: fade.map((a) => a.animationName).join(' ') || 'none',
          dimmed,
        };
      };
      const observer = new MutationObserver(() => {
        const node = [...document.querySelectorAll(target)].find((n) => !known.has(n));
        if (!node) return;
        observer.disconnect();
        m.node = node;
        const tick = () => {
          if (m.frames.length === 0 && hold)
            for (const a of node.getAnimations({ subtree: true })) a.pause();
          m.frames.push(read(node));
          if (m.frames.length < frames) requestAnimationFrame(tick);
          else m.done = true;
        };
        requestAnimationFrame(tick);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    },
    [selector, FRAMES, pause, surface],
  );
}

/**
 * The opacity each disabled row of the popup rests at: every overlay animation of the popup
 * finished (paused ones too), then read in the order the frames read them.
 */
function restingDimmed(page) {
  return page.evaluate(() => {
    const { node, inner } = window.__firstFrame;
    for (const a of node.getAnimations({ subtree: true }))
      if (a instanceof CSSAnimation && a.animationName.startsWith('overlay-')) a.finish();
    return [
      ...node.querySelectorAll(
        `${inner ?? ':scope'} > :is([data-disabled], [aria-disabled="true"], :disabled)`,
      ),
    ].map((row) => Number(getComputedStyle(row).opacity));
  });
}

/** Opens one popup, reads its first frames and checks them. Returns the failures. */
async function check(
  page,
  label,
  selector,
  open,
  { reduced = false, shot = null, surface = null, dimmed = false } = {},
) {
  await arm(page, selector, shot !== null, surface);
  await open();
  await page.waitForFunction(() => window.__firstFrame?.done === true, null, { timeout: 5000 });
  const frames = await page.evaluate(() => window.__firstFrame.frames);
  if (shot && shots) await page.screenshot({ path: screenshotPath(shot) });
  const resting = await restingDimmed(page);
  console.log(
    `${label.padEnd(44)} ${JSON.stringify(frames)} resting dimmed ${JSON.stringify(resting)}`,
  );
  const failures = [];
  if (dimmed && resting.length === 0)
    failures.push(`${label}: no disabled row, so the dimmed row was not tested`);
  if (reduced) {
    if (frames.some((f) => f.animation !== 'none' || f.contentAnimation !== 'none'))
      failures.push(`${label}: an overlay animation ran with reduced motion`);
  } else if (frames[0].animation === 'none') {
    failures.push(`${label}: no overlay animation on the first frame, so nothing was tested`);
  } else if (!frames[0].contentAnimation.includes('overlay-content-appear')) {
    failures.push(`${label}: its content does not fade in (HUMANS.md)`);
  }
  frames.forEach((f, i) => {
    if (f.opacity !== 1) failures.push(`${label}: frame ${i + 1} opacity ${f.opacity}`);
    if (f.background !== 1)
      failures.push(`${label}: frame ${i + 1} background alpha ${f.background}`);
    if (f.content !== null && f.content < 0.8)
      failures.push(`${label}: frame ${i + 1} content opacity ${f.content}`);
    if (f.contrast !== null && !(f.contrast >= 4.5))
      failures.push(`${label}: frame ${i + 1} text contrast ${f.contrast}`);
    f.dimmed.forEach((value, row) => {
      if (row < resting.length && value > resting[row] + 0.001)
        failures.push(
          `${label}: frame ${i + 1} disabled row ${row + 1} at ${value}, brighter than its rest ${resting[row]}`,
        );
    });
  });
  return failures;
}

async function closeAll(page, selector) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.locator(selector).first().waitFor({ state: 'detached' });
  await page.waitForTimeout(200);
}

/** The session menu, its right-click twin and its account submenu, over the session list. */
async function sessionMenus(scheme, palette, tag, reduced) {
  const context = await browser.newContext({
    viewport: { width: 900, height: 700 },
    colorScheme: scheme,
    reducedMotion: reduced ? 'reduce' : 'no-preference',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(new URL('/test/dev/migration-preflight-fixture.html', base).href);
  // The accent palette as the workspace's host appearance writes it on the root.
  await page.evaluate(
    ([theme, props]) => {
      document.documentElement.dataset.theme = theme;
      for (const [key, value] of Object.entries(props))
        document.documentElement.style.setProperty(key, value);
    },
    [scheme, palette],
  );
  const rows = page.locator('[data-session-hover]');
  await rows.nth(7).waitFor();
  const row = rows.nth(1);
  const menuButton = async () => {
    await page.mouse.move(890, 690);
    await row.hover();
    await row.getByRole('button', { name: 'Session actions' }).click();
  };
  const failures = [];
  failures.push(
    ...(await check(page, `${tag} session menu`, '[role="menu"]', menuButton, {
      reduced,
      shot: `overlay-first-frame-session-menu-${tag}.png`,
    })),
  );
  await closeAll(page, '[role="menu"]');
  failures.push(
    ...(await check(
      page,
      `${tag} session right-click menu`,
      '[role="menu"]',
      async () => {
        await page.mouse.move(890, 690);
        await row.click({ button: 'right' });
      },
      { reduced },
    )),
  );
  await closeAll(page, '[role="menu"]');
  if (!reduced) {
    await menuButton();
    await page.getByRole('menuitem', { name: /Continue on/ }).waitFor();
    await page.waitForTimeout(200);
    failures.push(
      ...(await check(
        page,
        `${tag} Continue on submenu`,
        '[role="menu"]',
        () => page.getByRole('menuitem', { name: /Continue on/ }).hover(),
        { shot: `overlay-first-frame-continue-on-${tag}.png`, dimmed: true },
      )),
    );
    await closeAll(page, '[role="menu"]');
  }
  assert.deepEqual(errors, []);
  await context.close();
  return failures;
}

/** The workspace's own popups. Returns the failures and the accent palette it set, if any. */
async function workspacePopups(scheme, accent) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: scheme,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL('project/0000000002', base).href);
  await closeReleaseNotes(page);
  await page.getByRole('button', { name: 'New agent', exact: true }).first().waitFor();
  await page.waitForTimeout(1000);
  const tag = `${scheme} ${accent ?? 'default'}`;
  const host = page.getByRole('link', { name: /all projects/i });
  let palette = {};
  if (accent) {
    // Set as the header menu sets it, then keep what it wrote for the fixture page.
    await host.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Change host colour', exact: true }).click();
    const accents = page.getByRole('group', { name: 'Host accent', exact: true });
    await accents.getByRole('button', { name: accent, exact: true }).click();
    await page.waitForFunction((c) => document.documentElement.dataset.hostColour === c, accent);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    palette = await page.evaluate(() => {
      const style = document.documentElement.style;
      const out = {};
      for (let i = 0; i < style.length; i++) out[style[i]] = style.getPropertyValue(style[i]);
      return out;
    });
  }
  const failures = [];
  failures.push(
    ...(await check(page, `${tag} host menu`, '[role="menu"]', () =>
      host.click({ button: 'right' }),
    )),
  );
  await closeAll(page, '[role="menu"]');
  const popover = '[data-radix-popper-content-wrapper] [role="dialog"]';
  failures.push(
    ...(await check(page, `${tag} Layouts popover`, popover, () =>
      page.getByRole('button', { name: 'Layouts', exact: true }).first().click(),
    )),
  );
  await closeAll(page, popover);
  const dialog = '[role="dialog"]:not([data-radix-popper-content-wrapper] *)';
  failures.push(
    ...(await check(
      page,
      `${tag} Settings dialog`,
      dialog,
      () => page.getByRole('button', { name: 'Settings', exact: true }).first().click(),
      // Upstream's 0.6 islands have no outline. The content island is the one with a fill.
      { surface: ':scope > .bg-surface' },
    )),
  );
  await page.waitForTimeout(200);
  failures.push(
    ...(await check(page, `${tag} Settings select`, '[role="listbox"]', () =>
      page
        .getByRole('dialog', { name: 'Settings', exact: true })
        .getByRole('combobox')
        .first()
        .click(),
    )),
  );
  await page.keyboard.press('Escape');
  await page.locator('[role="listbox"]').waitFor({ state: 'detached' });
  await closeAll(page, dialog);
  failures.push(
    ...(await check(page, `${tag} command palette`, dialog, () =>
      page.getByRole('button', { name: 'Open command palette', exact: true }).click(),
    )),
  );
  await closeAll(page, dialog);
  assert.deepEqual(errors, []);
  await context.close();
  return { failures, palette };
}

try {
  const failures = [];
  for (const scheme of ['light', 'dark']) {
    for (const accent of [null, 'blue']) {
      const workspace = await workspacePopups(scheme, accent);
      failures.push(...workspace.failures);
      const tag = `${scheme}-${accent ?? 'default'}`;
      failures.push(...(await sessionMenus(scheme, workspace.palette, tag, false)));
    }
  }
  failures.push(...(await sessionMenus('dark', {}, 'dark-reduced', true)));
  assert.deepEqual(
    failures,
    [],
    `popups not readable on their first frame:\n${failures.join('\n')}`,
  );
  console.log('Every popup was opaque on its first three frames, with its content fading in.');
} finally {
  await browser.close();
}
