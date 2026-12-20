/* global window, document, sessionStorage, Event, requestAnimationFrame */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// The line in an empty continued chat and on an empty continued project's home (memory and
// history M17b), against the synthetic fixture of src/dev/preview/continued-chat.ts, turned on
// with sessionStorage['puddle-preview-continued-chat']. Headless Chromium, no daemon. The
// screenshots go through screenshotPath. The last case builds the web app as production does
// into a temporary folder and checks that no preview hook reached it. CONTINUED_CASES
// (comma-separated) runs only the named cases.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const only = process.env.CONTINUED_CASES?.split(',').filter(Boolean) ?? null;
const wanted = (name) => only === null || only.includes(name);

const SCENARIO = 'puddle-preview-continued-chat';
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const D1 = '00000000d1';
const ID = {
  'd1-wait': '00000000-0000-4000-8000-0000000d1a01',
  'd1-stop': '00000000-0000-4000-8000-0000000d1a02',
  'd1-msgs': '00000000-0000-4000-8000-0000000d1a03',
  'd1-hidden': '00000000-0000-4000-8000-0000000d1a04',
  'd1-unread': '00000000-0000-4000-8000-0000000d1a05',
  'd1-unstop': '00000000-0000-4000-8000-0000000d1a06',
  'd1-unsup': '00000000-0000-4000-8000-0000000d1a07',
  'd1-run': '00000000-0000-4000-8000-0000000d1a08',
  'd1-start': '00000000-0000-4000-8000-0000000d1a09',
};
const START = 'send any message, which asks Claude to start.';
const TERMINAL =
  'If the terminal asks a question, answer it there. If text waits in Claude’s prompt, press Enter there.';
const UNREAD = 'Puddle cannot tell yet whether Claude has started in this chat.';
const LINES = {
  waiting: `Claude has not started in this chat. ${TERMINAL} Or ${START}`,
  stopped: `Claude has not started in this chat, and it is not running. Choose Resume, then ${START}`,
  'waiting-unread': `${UNREAD} ${TERMINAL} Or ${START}`,
  'stopped-unread': `${UNREAD} Claude is not running. Choose Resume, then ${START}`,
  home: 'This project continues a chat from the Claude app. Any message you send in a new chat here asks Claude to start.',
};
const EMPTY_NOTICE = 'No messages yet. The terminal shows everything Claude does.';
const UNAVAILABLE_NOTICE = 'The conversation cannot be read yet. The terminal holds all of it.';
const sessionPath = (name) => `project/${D1}/session/${ID[name]}`;
const continuedRead = (project) => `GET /api/projects/${project}/continued`;

const browser = await chromium.launch({ headless: true });
const failures = [];

async function open({
  viewport = WIDE,
  scheme = 'light',
  scenario = 'on',
  at = sessionPath('d1-wait'),
  init = null,
} = {}) {
  const context = await browser.newContext({ viewport, colorScheme: scheme });
  await context.addInitScript(
    ([key, value]) => {
      if (value !== null) sessionStorage.setItem(key, value);
    },
    [SCENARIO, scenario],
  );
  await context.addInitScript((value) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.theme = value;
    });
  }, scheme);
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL(at, base).href);
  await closeReleaseNotes(page);
  await page.evaluate((value) => (document.documentElement.dataset.theme = value), scheme);
  return { context, page, errors };
}

async function finish({ context, errors }) {
  await context.close();
  assert.deepEqual(errors, [], 'no page errors');
}

const pane = (page, name) => page.locator(`[data-chat-pane="${ID[name]}"]`);
/** Waits until the chat has read its transcript, in whichever settled state. */
const settled = (page, name, status = 'ready') =>
  page.locator(`[data-chat-pane="${ID[name]}"][data-chat-status="${status}"]`).waitFor();
const line = (page, variant) => page.locator(`[data-continued-chat-line="${variant}"]`);
const anyLine = (page) => page.locator('[data-continued-chat-line]');
const log = (page) => page.evaluate(() => [...(window.__previewRequestLog ?? [])]);
const count = async (page, row) => (await log(page)).filter((entry) => entry === row).length;
const set = (page, name, change) =>
  page.evaluate(([n, c]) => window.__previewContinued.set(n, c), [name, change]);
const push = (page, path) => page.evaluate((p) => window.__previewPush(p), `/${path}`);
const home = (page, project) => page.locator(`[data-chat-project-home="${project}"]`);

async function shot(page, name) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: screenshotPath(`${name}.png`) });
}

/** The line shows with its exact copy, under the store's notice, and is a polite status. */
async function shows(page, variant, notice) {
  const shown = line(page, variant);
  await shown.waitFor();
  assert.equal(await anyLine(page).count(), 1, 'one line');
  assert.equal(await shown.textContent(), LINES[variant]);
  assert.equal(await shown.getAttribute('role'), 'status');
  if (notice !== undefined) {
    const above = page.locator('[data-chat-notice]');
    assert.equal(await above.textContent(), notice);
    const [top, below] = [await above.boundingBox(), await shown.boundingBox()];
    assert.ok(top && below && below.y > top.y, 'the line sits under the notice');
  }
}

/** Resolves once the page has run three rounds of pending tasks and painted twice. */
const quiet = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        let left = 3;
        const tick = () =>
          left-- > 0
            ? setTimeout(tick, 0)
            : requestAnimationFrame(() => requestAnimationFrame(resolve));
        tick();
      }),
  );

/**
 * Waits until the preview has answered a project's continued read `times` times, then until the
 * page has handled that answer. The positive controls in the waiting and home cases show that
 * this is long enough for a whole answer to put its line on screen.
 */
async function answered(page, project, times = 1) {
  await page.waitForFunction(
    ([p, n]) => (window.__previewContinuedAnswered?.[p] ?? 0) >= n,
    [project, times],
  );
  await quiet(page);
}

/**
 * No line now. The caller first makes sure nothing can still bring one: the read was answered
 * (`answered`), is held, is already kept, or was never asked (checked in the request log).
 */
async function none(page) {
  await quiet(page);
  assert.equal(await anyLine(page).count(), 0, 'no line');
}

async function run(name, body) {
  if (!wanted(name)) return;
  const started = Date.now();
  try {
    await body();
    console.log(`ok ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failures.push(name);
    console.log(`FAILED ${name}: ${error.message}`);
  }
}

// 1. The waiting line, under "No messages yet.", in both themes and widths.
for (const scheme of ['light', 'dark']) {
  for (const [width, viewport] of [
    ['1440', WIDE],
    ['narrow', NARROW],
  ]) {
    await run(`waiting-${scheme}-${width}`, async () => {
      const opened = await open({ scheme, viewport });
      await settled(opened.page, 'd1-wait');
      // Positive control for `answered`: once it returns, a whole answer's line is on screen.
      await answered(opened.page, D1);
      assert.equal(await line(opened.page, 'waiting').count(), 1, 'the line after answered');
      await shows(opened.page, 'waiting', EMPTY_NOTICE);
      await shot(opened.page, `continued-chat-waiting-${scheme}-${width}`);
      await finish(opened);
    });
  }
}

// 2. The stopped line, with the composer's Resume.
await run('stopped', async () => {
  const opened = await open({ at: sessionPath('d1-stop') });
  await settled(opened.page, 'd1-stop');
  await shows(opened.page, 'stopped', EMPTY_NOTICE);
  await opened.page.locator('[data-chat-resume]').waitFor();
  await finish(opened);
});

// 3. Messages, hidden records only, an unsupported transcript, running and starting: no line.
await run('no-line', async () => {
  const opened = await open({ at: sessionPath('d1-msgs') });
  const { page } = opened;
  await settled(page, 'd1-msgs');
  await none(page);
  // No read was asked, so no line can come later.
  assert.equal(await count(page, continuedRead(D1)), 0, 'no continued read');
  for (const [name, status] of [
    ['d1-hidden', 'ready'],
    ['d1-unsup', 'unavailable'],
    ['d1-run', 'ready'],
    ['d1-start', 'ready'],
  ]) {
    await push(page, sessionPath(name));
    await settled(page, name, status);
    await none(page);
    assert.equal(await count(page, continuedRead(D1)), 0, `no continued read for ${name}`);
  }
  await finish(opened);
});

// 3b. An unreadable transcript: the unread lines, under the store's wording.
for (const scheme of ['light', 'dark']) {
  await run(`unread-${scheme}`, async () => {
    const opened = await open({ scheme, at: sessionPath('d1-unread') });
    const { page } = opened;
    await settled(page, 'd1-unread', 'unavailable');
    await shows(page, 'waiting-unread', UNAVAILABLE_NOTICE);
    await shot(page, `continued-chat-unread-${scheme}-1440`);
    if (scheme === 'light') {
      const reads = await count(page, continuedRead(D1));
      await set(page, 'd1-unread', { entries: 2 });
      await line(page, 'waiting-unread').waitFor({ state: 'detached' });
      await settled(page, 'd1-unread');
      await none(page);
      await push(page, sessionPath('d1-unstop'));
      await settled(page, 'd1-unstop', 'unavailable');
      await shows(page, 'stopped-unread', UNAVAILABLE_NOTICE);
      assert.equal(await count(page, continuedRead(D1)), reads, 'no new continued read');
    }
    await finish(opened);
  });
}

// 4. Running removes the line at once. Back to waiting shows it, with no new read.
await run('status', async () => {
  const opened = await open();
  const { page } = opened;
  await settled(page, 'd1-wait');
  await shows(page, 'waiting');
  const reads = await count(page, continuedRead(D1));
  assert.equal(reads, 1);
  await set(page, 'd1-wait', { status: 'running' });
  await line(page, 'waiting').waitFor({ state: 'detached' });
  await set(page, 'd1-wait', { status: 'waiting_input' });
  await shows(page, 'waiting');
  assert.equal(await count(page, continuedRead(D1)), reads, 'no new continued read');
  await finish(opened);
});

// 5. The first entry removes the line.
await run('entries', async () => {
  const opened = await open();
  const { page } = opened;
  await settled(page, 'd1-wait');
  await shows(page, 'waiting');
  await set(page, 'd1-wait', { entries: 2 });
  await line(page, 'waiting').waitFor({ state: 'detached' });
  await pane(page, 'd1-wait').locator('[data-chat-item]').first().waitFor();
  await none(page);
  await finish(opened);
});

// 6. The home of a continued project with no session.
for (const scheme of ['light', 'dark']) {
  await run(`home-${scheme}`, async () => {
    const opened = await open({ scheme, at: 'project/00000000d2' });
    const { page } = opened;
    await home(page, '00000000d2').waitFor();
    // Positive control for `answered`, as in the waiting case.
    await answered(page, '00000000d2');
    assert.equal(await line(page, 'home').count(), 1, 'the line after answered');
    await shows(page, 'home');
    const text = await home(page, '00000000d2').textContent();
    assert.ok(text.indexOf('No chats yet.') < text.indexOf(LINES.home), 'under "No chats yet."');
    await shot(page, `continued-home-${scheme}-1440`);
    await finish(opened);
  });
}

// 7. Plain, archived-only, refused and malformed homes: no line and no toast.
await run('home-none', async () => {
  const opened = await open({ at: 'project/00000000d3' });
  const { page } = opened;
  for (const project of ['00000000d3', '00000000d4', '00000000d5', '00000000d6', '00000000d7']) {
    if (project !== '00000000d3') await push(page, `project/${project}`);
    await home(page, project).waitFor();
    await home(page, project).getByText('No chats yet.').waitFor();
    // Wait for the refusal or answer to land. The archived-only project asks nothing (below).
    if (project !== '00000000d4') await answered(page, project);
    await none(page);
  }
  for (const project of ['00000000d3', '00000000d5', '00000000d6', '00000000d7']) {
    assert.equal(await count(page, continuedRead(project)), 1, `one read of ${project}`);
  }
  assert.equal(await count(page, continuedRead('00000000d4')), 0, 'an archived row asks nothing');
  assert.equal(await page.locator('[data-sonner-toast]').count(), 0, 'no toast');
  await finish(opened);
});

// 8 and 14. While the read is held there is no line. Released, it shows and takes no focus.
await run('held', async () => {
  const opened = await open({
    init: () => {
      window.__previewHold = {
        '/api/projects/00000000d1/continued': new Promise((resolve) => {
          window.__releaseContinued = resolve;
        }),
      };
    },
  });
  const { page } = opened;
  await settled(page, 'd1-wait');
  await none(page);
  const before = await page.evaluate(() => {
    window.__focusBefore = document.activeElement;
    return document.activeElement?.tagName ?? null;
  });
  await page.evaluate(() => window.__releaseContinued());
  await shows(page, 'waiting');
  const same = await page.evaluate(() => document.activeElement === window.__focusBefore);
  assert.ok(same, `the focus moved from ${before}`);
  await finish(opened);
});

// 9. One read per project in the page. A return to the window and a reconnect read nothing.
await run('once', async () => {
  const opened = await open();
  const { page } = opened;
  await settled(page, 'd1-wait');
  await shows(page, 'waiting');
  await push(page, sessionPath('d1-stop'));
  await shows(page, 'stopped');
  await push(page, 'project/00000000d2');
  await shows(page, 'home');
  await page.evaluate(() => {
    for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
  // A later read of another project, asked after the events, has landed: a read those events
  // had started would be in the log before it.
  await push(page, 'project/00000000d3');
  await home(page, '00000000d3').waitFor();
  await answered(page, '00000000d3');
  const rows = (await log(page)).filter((row) => row.endsWith('/continued'));
  assert.deepEqual(
    rows.sort(),
    [continuedRead(D1), continuedRead('00000000d2'), continuedRead('00000000d3')].sort(),
  );
  assert.ok(!rows.some((row) => row.includes('0000000002')), 'a code project asks nothing');
  await finish(opened);
});

// 10 and 11. A reload shows the same line from one new read, and so does a second page.
await run('reload-and-second-page', async () => {
  const opened = await open();
  const { page, context } = opened;
  await settled(page, 'd1-wait');
  await shows(page, 'waiting');
  await page.reload();
  await settled(page, 'd1-wait');
  await shows(page, 'waiting');
  assert.equal(await count(page, continuedRead(D1)), 1, 'one read after the reload');
  const second = await context.newPage();
  second.setDefaultTimeout(15000);
  await second.goto(new URL(sessionPath('d1-wait'), base).href);
  await settled(second, 'd1-wait');
  await shows(second, 'waiting');
  await second.goto(new URL('project/00000000d2', base).href);
  await shows(second, 'home');
  await second.close();
  await finish(opened);
});

// 12. An older host shows no line anywhere and asks nothing.
await run('old-host', async () => {
  const opened = await open({ scenario: 'old-host' });
  const { page } = opened;
  await settled(page, 'd1-wait');
  await none(page);
  await push(page, 'project/00000000d2');
  await home(page, '00000000d2').waitFor();
  await none(page);
  // No read was asked, so no line can come later.
  assert.ok(!(await log(page)).some((row) => row.endsWith('/continued')), 'no continued read');
  await finish(opened);
});

await browser.close();

// 13. The production build holds no preview hook of this check.
await run('production', async () => {
  const { build } = await import('vite');
  const web = fileURLToPath(new URL('../../', import.meta.url));
  const outDir = await mkdtemp(join(tmpdir(), 'puddle-continued-production-'));
  try {
    await build({
      configFile: join(web, 'vite.build.config.ts'),
      root: web,
      mode: 'production',
      logLevel: 'warn',
      build: { outDir, emptyOutDir: true },
    });
    const assets = join(outDir, 'assets');
    let bundle = '';
    for (const name of await readdir(assets))
      if (name.endsWith('.js')) bundle += await readFile(join(assets, name), 'utf8');
    assert.ok(bundle.includes('asks Claude to start'), 'the line is in the build');
    for (const hook of ['puddle-preview-continued-chat', '__previewContinued'])
      assert.ok(!bundle.includes(hook), `the build holds ${hook}`);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

if (failures.length > 0) {
  console.log(`continued-chat-line: ${failures.length} failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('continued-chat-line: all cases passed');
