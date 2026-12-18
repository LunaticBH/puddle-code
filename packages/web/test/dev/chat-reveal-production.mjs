/* global window, sessionStorage */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { revealTasks } from './chat-reveal-tasks.mjs';

// The chat reveal's long tasks in a production build (memory and history M10a review). The brief
// allows no task over 50 ms from the hook call to the highlight. The UI preview runs React's
// development build, whose router push alone makes a longer task, so `chat-reveal.mjs` can only
// compare the reveal with that push. This check builds the web app as production does (React's
// production build, minified), plus the preview's synthetic data and its navigation hook, into a
// temporary folder, serves it with Vite's static preview server inside this process on
// 127.0.0.1, and asserts the absolute rule there. It ignores PREVIEW_URL. The build and the server
// are stopped and the folder removed before it ends. Synthetic data only, headless Chromium.

process.env.NODE_ENV = 'production';
const { build, preview } = await import('vite');

const web = fileURLToPath(new URL('../../', import.meta.url));
const configFile = join(web, 'vite.build.config.ts');
const PORT = 5179;
const PROJECT = '0000000002';
const CHAT = '00000000-0000-4000-8000-0000000000c1';
const sessionPath = `/project/${PROJECT}/session/${CHAT}`;
/** The preview's guard (`import.meta.env.DEV` and the `ui-preview` mode), held true in a build. */
const previewBuild = {
  configFile,
  root: web,
  mode: 'ui-preview',
  logLevel: 'warn',
  define: { 'import.meta.env.DEV': 'true' },
};

const outDir = await mkdtemp(join(tmpdir(), 'puddle-reveal-production-'));
let server = null;
let browser = null;
try {
  await build({ ...previewBuild, build: { outDir, emptyOutDir: true } });
  // The build holds the preview hook, and React's production build, not its development one.
  const assets = join(outDir, 'assets');
  let bundle = '';
  for (const name of await readdir(assets))
    if (name.endsWith('.js')) bundle += await readFile(join(assets, name), 'utf8');
  assert.ok(bundle.includes('__previewChatReveal'), 'the preview hook is in this build');
  assert.ok(
    !bundle.includes('Each child in a list should have a unique'),
    'React is its production build',
  );

  server = await preview({
    ...previewBuild,
    build: { outDir },
    preview: { host: '127.0.0.1', port: PORT, strictPort: true },
  });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => sessionStorage.setItem('puddle-preview-chat-reveal', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(`http://127.0.0.1:${PORT}${sessionPath}`);
  await closeReleaseNotes(page);
  const pane = page.locator(`[data-chat-pane="${CHAT}"]`);
  await page.locator(`[data-chat-pane="${CHAT}"][data-chat-status="ready"]`).waitFor();
  await page.waitForFunction(() => typeof window.__previewChatReveal === 'function');
  // A warm pane at a place in the middle, as in `chat-reveal.mjs`.
  await pane.evaluate((element) => {
    element.scrollTop = Math.round(element.scrollHeight / 2);
  });
  await page.waitForTimeout(800);
  await page.evaluate(([p, s]) => window.__previewChatReveal(p, s, 'l40'), [sessionPath, CHAT]);
  await page.locator('[data-chat-revealed]').waitFor({ state: 'attached' });
  // The fill fades while it is on screen (see `chat-reveal.mjs`), then Latest.
  await page.locator('[data-chat-revealed]').waitFor({ state: 'detached', timeout: 4000 });
  await page.locator('[data-chat-latest]').click();
  await page.waitForTimeout(500);

  const { pushes, reveals, times } = await revealTasks(page, {
    path: sessionPath,
    session: CHAT,
    cursors: ['l20', 'l40'],
  });
  console.log(
    `chat-reveal-production: longest task, the router push alone ${pushes.join('/')} ms, ` +
      `the reveal from the hook call to the highlight ${reveals.join('/')} ms ` +
      `(0: none over 50 ms), highlighted after ${times.join('/')} ms`,
  );
  for (const task of reveals) assert.ok(task < 50, `a reveal made a task of ${task} ms`);
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
  console.log('chat-reveal-production: no task over 50 ms, passed');
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
