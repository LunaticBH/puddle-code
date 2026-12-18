/* global window */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { atHome, conversationPushTasks } from './past-chats-conversation-tasks.mjs';

// The conversation view's long tasks in a production build (memory and history M10b). The brief
// allows no task over 50 ms from a warm push to the header line. The UI preview runs React's
// development build, whose push alone makes a task of about that length, so
// `past-chats-conversation.mjs` allows more there. This check builds the web app as production
// does (React's production build, minified), plus the preview's synthetic data and its navigation
// hooks, into a temporary folder, serves it with Vite's static preview server inside this process
// on 127.0.0.1, and asserts the brief's rule on three warm pushes. It ignores PREVIEW_URL. The
// server is stopped and the folder removed before it ends. Synthetic data only, headless Chromium.

process.env.NODE_ENV = 'production';
const { build, preview } = await import('vite');

const web = fileURLToPath(new URL('../../', import.meta.url));
const configFile = join(web, 'vite.build.config.ts');
const PORT = 5180;
/** The preview's guard (`import.meta.env.DEV` and the `ui-preview` mode), held true in a build. */
const previewBuild = {
  configFile,
  root: web,
  mode: 'ui-preview',
  logLevel: 'warn',
  define: { 'import.meta.env.DEV': 'true' },
};

const outDir = await mkdtemp(join(tmpdir(), 'puddle-conversation-production-'));
let server = null;
let browser = null;
try {
  await build({ ...previewBuild, build: { outDir, emptyOutDir: true } });
  // The build holds the preview hook, and React's production build, not its development one.
  const assets = join(outDir, 'assets');
  let bundle = '';
  for (const name of await readdir(assets))
    if (name.endsWith('.js')) bundle += await readFile(join(assets, name), 'utf8');
  assert.ok(bundle.includes('__previewConversation'), 'the preview hook is in this build');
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
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  // Warm: the view opens once, then Back returns home.
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await closeReleaseNotes(page);
  await page.waitForFunction(atHome);
  await page.waitForFunction(() => typeof window.__previewConversation === 'function');
  await conversationPushTasks(page);

  const runs = [];
  for (let run = 0; run < 3; run += 1) runs.push(await conversationPushTasks(page));
  console.log(
    `past-chats-conversation-production: long tasks up to the header line ` +
      `${runs.map((run) => JSON.stringify(run.before)).join(' ')}, after it ` +
      `${runs.map((run) => JSON.stringify(run.after)).join(' ')} (ms)`,
  );
  for (const run of runs) assert.deepEqual(run.before, [], 'no task over 50 ms to the header');
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
  console.log('past-chats-conversation-production: no task over 50 ms, passed');
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
