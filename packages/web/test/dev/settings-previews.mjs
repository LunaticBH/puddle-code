/* global document, window, performance, requestAnimationFrame, MutationObserver, Element, HTMLElement */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { BACKGROUND_GROUPS } from '../../src/features/host/background/background-library.ts';
import { closeReleaseNotes } from './release-notes.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// Settings wallpaper previews (roadmap upstream-merge, 2026-12-31). Opening Settings on
// Appearance shows the dialogue and the section's own controls on its first frame. The
// wallpaper scenes arrive after that frame, into tiles whose size is kept from the start, so
// nothing moves when they come in. Opening Settings on another section creates no scene at all,
// and leaving Appearance before the scenes arrive leaves none behind. Prints the time from the
// click to the last scene, in ms. Keeps the section and the scenes as screenshots (screenshot-path.mjs).
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
// The abstract patterns are CSS backgrounds. Places and Life each draw an SVG scene.
const SCENES = BACKGROUND_GROUPS.Places.length + BACKGROUND_GROUPS.Life.length;
const SCENE = '[role="dialog"] .host-background-sample > svg';

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: 'light',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL('project/0000000002', base).href);
  await closeReleaseNotes(page);
  await page.getByRole('button', { name: 'New agent', exact: true }).first().waitFor();
  await page.waitForTimeout(1500);

  const close = async () => {
    await page.keyboard.press('Escape');
    await page.locator('[role="dialog"]').first().waitFor({ state: 'detached' });
    await page.waitForTimeout(300);
  };

  // 1. Appearance: controls on the first frame, scenes after it, nothing moves.
  const appearance = await page.evaluate(
    ([scene, expected]) =>
      new Promise((resolve) => {
        const rects = () =>
          // Layout boxes, which the dialogue's grow-in transform does not change.
          [...document.querySelectorAll('[role="dialog"] .host-background-sample')].map((el) => {
            let x = 0;
            let y = 0;
            for (let node = el; node instanceof HTMLElement; node = node.offsetParent) {
              x += node.offsetLeft;
              y += node.offsetTop;
            }
            return [x, y, el.offsetWidth, el.offsetHeight].join(',');
          });
        let t0 = null;
        let first = null;
        const observer = new MutationObserver(() => {
          if (first !== null || !document.querySelector('[role="dialog"]')) return;
          first = 'pending';
          // The first frame that paints the dialogue.
          requestAnimationFrame(() => {
            first = {
              scenes: document.querySelectorAll(scene).length,
              controls: document.querySelector('#appearance-density') !== null,
              tiles: rects(),
            };
            const wait = () => {
              const now = performance.now() - t0;
              if (document.querySelectorAll(scene).length >= expected || now > 2000) {
                observer.disconnect();
                resolve({
                  first,
                  last: Math.round(now),
                  scenes: document.querySelectorAll(scene).length,
                  tiles: rects(),
                });
              } else requestAnimationFrame(wait);
            };
            requestAnimationFrame(wait);
          });
        });
        observer.observe(document.body, { childList: true, subtree: true });
        const button = [...document.querySelectorAll('button')].find(
          (b) =>
            b.getAttribute('aria-label') === 'Settings' || b.textContent?.trim() === 'Settings',
        );
        t0 = performance.now();
        button.click();
      }),
    [SCENE, SCENES],
  );
  console.log(
    `Appearance: first frame ${appearance.first.scenes} scenes, controls ${appearance.first.controls}; ` +
      `${appearance.scenes} of ${SCENES} scenes in by ${appearance.last} ms after the click`,
  );
  assert.equal(appearance.first.controls, true, 'the section controls show on the first frame');
  assert.equal(appearance.first.scenes, 0, 'no wallpaper scene is drawn on the first frame');
  assert.equal(appearance.scenes, SCENES, 'every wallpaper scene arrives');
  assert.ok(
    appearance.first.tiles.length > SCENES,
    'the preview tiles are there on the first frame',
  );
  assert.deepEqual(appearance.tiles, appearance.first.tiles, 'no preview tile moved or resized');
  await page.screenshot({ path: screenshotPath('settings-previews.png') });
  // The scenes themselves, scrolled into view.
  await page.locator('[role="dialog"] .host-background-settings').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: screenshotPath('settings-previews-scenes.png') });
  await close();

  // 2. Another section: no scene is created at all.
  const other = await page.evaluate(
    (scene) =>
      new Promise((resolve) => {
        let added = 0;
        const observer = new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.addedNodes)
              if (node instanceof Element && (node.matches('svg') || node.querySelector('svg')))
                if (node.closest('.host-background-sample') || node.querySelector(scene)) added++;
        });
        observer.observe(document.body, { childList: true, subtree: true });
        window.location.hash = '#settings/profile';
        setTimeout(() => {
          observer.disconnect();
          resolve({ added, open: document.querySelector('[role="dialog"]') !== null });
        }, 800);
      }),
    SCENE,
  );
  assert.equal(other.open, true, 'Settings opened on Profile');
  assert.equal(other.added, 0, 'Profile creates no wallpaper scene');
  await close();

  // 3. Leaving Appearance before the scenes arrive: none is ever added.
  const left = await page.evaluate(
    (scene) =>
      new Promise((resolve) => {
        let added = 0;
        let switched = false;
        const observer = new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.addedNodes)
              if (
                node instanceof Element &&
                (node.closest('.host-background-sample') !== null || node.querySelector(scene))
              )
                added++;
          if (switched) return;
          const profile = [...document.querySelectorAll('[role="dialog"] nav button')].find(
            (b) => b.textContent?.trim() === 'Profile',
          );
          if (!profile) return;
          switched = true;
          // Before the dialogue's first frame.
          profile.click();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        const button = [...document.querySelectorAll('button')].find(
          (b) =>
            b.getAttribute('aria-label') === 'Settings' || b.textContent?.trim() === 'Settings',
        );
        button.click();
        setTimeout(() => {
          observer.disconnect();
          resolve({
            added,
            switched,
            profile: document.querySelector('[role="dialog"] nav [aria-current="page"]')
              ?.textContent,
          });
        }, 800);
      }),
    SCENE,
  );
  assert.equal(left.switched, true, 'switched to Profile');
  assert.equal(left.profile?.trim(), 'Profile');
  assert.equal(left.added, 0, 'no wallpaper scene arrives after leaving Appearance');
  await close();

  assert.deepEqual(errors, []);
  await context.close();
  console.log(
    'Settings previews: controls first, scenes after the first frame with no movement, none for ' +
      'another section and none after leaving Appearance.',
  );
} finally {
  await browser.close();
}
