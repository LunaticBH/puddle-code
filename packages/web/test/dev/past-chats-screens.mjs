/* global window, document, sessionStorage, requestAnimationFrame */
import { rmSync, statSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// Pictures of the seven past-chat screens of memory and history phase 3 (M20), in light
// and dark, at 1440x900 and 390x844, against the UI-only preview and its synthetic
// fixtures. Headless Chromium, no daemon. It takes pictures for a person to look at and
// asserts no behaviour: each screen's own script in test:preview does that. The pictures
// go to SCREENSHOT_DIR, which must be set. PAST_CHATS_SCREENS (comma-separated) runs only
// the named screens, so a run can be split. Before the first picture a self-check proves
// that a screen that never gets ready and a picture that was never written both fail.
const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174/';

const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const PAIRS = [
  ['light', WIDE],
  ['light', NARROW],
  ['dark', WIDE],
  ['dark', NARROW],
];
const TIMEOUT = 15000;
const SETTLE_MS = 5000;
const SELF_CHECK_MISSING = 'past-chats-self-check-missing.png';

const ARCHIVED_TOOL_CHAT = '00000000-0000-4000-8000-000000000002';
const CONTINUE_CHAT = '00000000-0000-4000-8000-000000000008';
const CONTINUED_PROJECT = '00000000d1';
const CONTINUED_SESSION = '00000000-0000-4000-8000-0000000d1a01';

/** Waits until `selector` is visible, or throws after `timeout` ms. */
async function ready(page, selector, timeout = TIMEOUT) {
  await page.locator(selector).first().waitFor({ state: 'visible', timeout });
}

/** Waits until the selector's text is not empty. */
async function hasText(page, selector) {
  await page.waitForFunction(
    (target) => (document.querySelector(target)?.textContent ?? '').trim() !== '',
    selector,
    { timeout: TIMEOUT },
  );
}

/** The screens, in order. Each reaches its screen and waits until it is ready. */
const SCREENS = [
  {
    name: 'archive-list',
    async reach(page, go) {
      await go('archive');
      await ready(page, '[data-archive-row]');
      await hasText(page, '[data-archive-counts]');
    },
  },
  {
    name: 'archived-chat',
    async reach(page, go) {
      await go(`archive/${ARCHIVED_TOOL_CHAT}`);
      await ready(page, `[data-archive-chat="${ARCHIVED_TOOL_CHAT}"] h1`);
      await ready(page, '[data-archive-part="tool-result"]');
    },
  },
  {
    name: 'import-report',
    async reach(page, go, theme) {
      await go('archive');
      await ready(page, '[data-archive-row]');
      // A running import the reload adopts. Its end is 7000 ms after `started`.
      await page.evaluate(() => {
        sessionStorage.setItem(
          'puddle-preview-import',
          JSON.stringify({
            id: '00000000000000a1',
            account: 1,
            started: Date.now() - 1000,
            cancelled: null,
          }),
        );
      });
      await page.reload();
      await theme();
      await page
        .locator('[data-archive-page]')
        .getByRole('button', { name: 'Import', exact: true })
        .click();
      await ready(page, '[data-archive-import-report] [data-archive-import-warnings]', 20000);
    },
  },
  {
    name: 'search-results',
    async reach(page, go) {
      await go('archive');
      await ready(page, '[data-archive-row]');
      await page.locator('[data-archive-mode="messages"]').click();
      await page.locator('#archive-filter').fill('answer');
      await ready(page, '[data-history-hit]');
      // With hits the status shows no state line: it is gone once no reply is pending.
      await page.waitForFunction(
        () =>
          document.querySelector('[data-history-search-status]') !== null &&
          !document.querySelector('[data-history-search-status] [data-history-search-line]'),
        null,
        { timeout: TIMEOUT },
      );
    },
  },
  {
    name: 'conversation',
    async reach(page, go) {
      await go('conversation/claude-code/preview-conversation');
      await ready(page, '[data-chat-pane="conversation"][data-chat-status="ready"]');
      await page.waitForFunction(() => !document.querySelector('[data-chat-prose-loading]'), null, {
        timeout: TIMEOUT,
      });
    },
  },
  {
    name: 'continue-dialog',
    async reach(page, go) {
      await go(`archive/${CONTINUE_CHAT}`);
      await ready(page, `[data-archive-chat="${CONTINUE_CHAT}"] h1`);
      await page.locator('[data-continue-action]').click();
      await ready(page, '[data-continue-dialog]');
      await ready(page, '[data-continue-lines="answered"]');
    },
  },
  {
    name: 'continued-line',
    async before(page) {
      await page.addInitScript(() => {
        sessionStorage.setItem('puddle-preview-continued-chat', 'on');
      });
    },
    async reach(page, go) {
      await go(`project/${CONTINUED_PROJECT}/session/${CONTINUED_SESSION}`);
      await ready(page, `[data-chat-pane="${CONTINUED_SESSION}"][data-chat-status="ready"]`);
      await page.waitForFunction(
        (project) => (window.__previewContinuedAnswered?.[project] ?? 0) >= 1,
        CONTINUED_PROJECT,
        { timeout: TIMEOUT },
      );
      await ready(page, '[data-continued-chat-line="waiting"]');
    },
  },
];

/** The screens this run takes, or null for an unknown name. */
function chosen() {
  const only = process.env.PAST_CHATS_SCREENS?.split(',').filter(Boolean) ?? null;
  if (only === null) return SCREENS;
  const known = new Set(SCREENS.map((screen) => screen.name));
  if (!only.every((name) => known.has(name))) return null;
  return SCREENS.filter((screen) => only.includes(screen.name));
}

const pictureName = (screen, theme, viewport) =>
  `past-chats-${screen}-${theme}-${viewport.width}.png`;

/** The names of `names` that are not a file of more than 0 bytes in the shots folder. */
function missing(names) {
  return names.filter((name) => {
    try {
      const stats = statSync(screenshotPath(name));
      return !stats.isFile() || stats.size === 0;
    } catch {
      return true;
    }
  });
}

/** Fonts loaded, every finite animation finished (5 s at most), then two frames. */
async function settle(page) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.evaluate(
    (limit) =>
      Promise.race([
        Promise.all(
          document
            .getAnimations()
            .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
            .map((animation) => animation.finished.catch(() => null)),
        ).then(() => true),
        new Promise((_, reject) =>
          window.setTimeout(() => reject(new Error('animations did not settle')), limit),
        ),
      ]),
    SETTLE_MS,
  );
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
      ),
  );
}

/** Proves the failure path: a screen that never gets ready throws, a missing picture is missing. */
async function selfCheck(browser) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto('about:blank');
    let threw = false;
    try {
      await ready(page, '[data-past-chats-self-check-never]', 500);
    } catch {
      threw = true;
    }
    const absent = missing([SELF_CHECK_MISSING]);
    return threw && absent.length === 1;
  } finally {
    await context.close();
  }
}

async function run() {
  // Without a shots folder the pictures would land in a shared temporary folder.
  if (!process.env.SCREENSHOT_DIR) {
    console.log('FAILED no SCREENSHOT_DIR');
    return 1;
  }
  const screens = chosen();
  if (screens === null) {
    console.log('FAILED unknown screen');
    return 1;
  }
  const expected = [];
  for (const [theme, viewport] of PAIRS)
    for (const screen of screens) expected.push(pictureName(screen.name, theme, viewport));
  for (const name of [...expected, SELF_CHECK_MISSING])
    rmSync(screenshotPath(name), { force: true });

  const started = Date.now();
  const failed = new Set();
  let consoleErrors = 0;
  const browser = await chromium.launch({ headless: true });
  const contexts = [];
  try {
    if (!(await selfCheck(browser))) {
      console.log('FAILED self-check');
      return 1;
    }
    for (const [theme, viewport] of PAIRS) {
      const context = await browser.newContext({ viewport, colorScheme: theme });
      contexts.push(context);
      await context.addInitScript((value) => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.dataset.theme = value;
        });
      }, theme);
      let notesClosed = false;
      for (const screen of screens) {
        const name = pictureName(screen.name, theme, viewport);
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', () => errors.push(true));
        page.on('console', (message) => {
          if (message.type() === 'error') consoleErrors++;
        });
        page.setDefaultTimeout(TIMEOUT);
        const setTheme = () =>
          page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
        const go = async (path) => {
          await page.goto(new URL(path, base).href);
          if (!notesClosed) {
            notesClosed = true;
            await closeReleaseNotes(page);
          }
          await setTheme();
        };
        try {
          if (screen.before) await screen.before(page);
          await screen.reach(page, go, setTheme);
        } catch {
          console.log(`FAILED ${name}: not ready`);
          failed.add(name);
          await page.close();
          continue;
        }
        try {
          await settle(page);
          await page.screenshot({ path: screenshotPath(name), fullPage: false });
        } catch {
          console.log(`FAILED ${name}: no file`);
          failed.add(name);
        }
        if (errors.length > 0 && !failed.has(name)) {
          console.log(`FAILED ${name}: page error`);
          failed.add(name);
        }
        await page.close();
      }
    }
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    await browser.close();
  }

  for (const name of missing(expected)) {
    if (failed.has(name)) continue;
    console.log(`FAILED ${name}: no file`);
    failed.add(name);
  }
  const taken = expected.filter((name) => !failed.has(name)).length;
  console.log(`console errors: ${consoleErrors}`);
  console.log(`run time: ${Math.round((Date.now() - started) / 1000)} s`);
  console.log(`screens: ${taken} of ${expected.length}`);
  return failed.size === 0 ? 0 : 1;
}

process.exitCode = await run();
