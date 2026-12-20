/* global window, document, sessionStorage, getComputedStyle */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// The Artifacts navigator (artifacts and schedules A2), against the synthetic fixture of
// src/dev/preview/artifacts.ts, turned on with sessionStorage['puddle-preview-artifacts']. Headless
// Chromium, no daemon, no window on the desktop. It checks that showing the icon reads nothing, that
// opening the mode reads the index once and an idle 30 s reads no file, that rows have no borders,
// that a malformed row shows with its line, that "Not published" and "No local copy" rows read so,
// that the title opens the current link and the file opens a tab, that a turn end refreshes the
// rows, and that a turn end in another project reads nothing. Screenshots go through screenshotPath. ARTIFACTS_CASES (comma-separated) runs only the named
// cases.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const only = process.env.ARTIFACTS_CASES?.split(',').filter(Boolean) ?? null;
const wanted = (name) => only === null || only.includes(name);

const SCENARIO = 'puddle-preview-artifacts';
const WIDE = { width: 1440, height: 900 };
const CHAT = '00000000a1';
const CODE = '0000000002';
const IDLE_MS = 30_000;

const browser = await chromium.launch({ headless: true });
const failures = [];

async function open({ at = `project/${CHAT}`, scheme = 'light' } = {}) {
  const context = await browser.newContext({ viewport: WIDE, colorScheme: scheme });
  await context.addInitScript((key) => sessionStorage.setItem(key, 'on'), SCENARIO);
  await context.addInitScript((value) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.theme = value;
    });
  }, scheme);
  // The browser opens nothing: a link the panel opens is recorded instead.
  await context.addInitScript(() => {
    window.__opened = [];
    window.open = (url) => {
      window.__opened.push(String(url));
      return null;
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL(at, base).href);
  await closeReleaseNotes(page);
  return { context, page, errors };
}

const icon = (page) => page.locator('[data-sidebar-motion="navigator-mode-artifacts"]').first();
const panel = (page) => page.locator('[data-artifacts-navigator]');
const reads = (page) => page.evaluate(() => window.__previewArtifactReads ?? 0);
const fileRequests = (page) =>
  page.evaluate(() => (window.__previewRequestLog ?? []).filter((row) => row.endsWith('/file')));
const row = (page, file) => panel(page).locator(`[data-artifact-row="${file}"]`);

async function openMode(page) {
  await icon(page).waitFor();
  await icon(page).click();
  await panel(page).locator('[data-artifact-row]').first().waitFor();
  assert.equal(await icon(page).getAttribute('aria-current'), 'page');
}

/** Lets the tray's selection marker finish sliding before a screenshot. */
const settle = (page) => page.waitForTimeout(700);

async function run(name, body) {
  if (!wanted(name)) return;
  try {
    await body();
    console.log(`ok ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}: ${error.stack ?? error}`);
  }
}

await run('icon-without-read', async () => {
  const { context, page, errors } = await open();
  await icon(page).waitFor();
  // The icon came from the project kind alone. Give any stray read a moment to land.
  await page.waitForTimeout(500);
  assert.equal(await reads(page), 0, 'showing the icon read the index');
  await openMode(page);
  assert.equal(await reads(page), 1, 'opening the mode reads the index once');
  assert.deepEqual(errors, []);
  await context.close();
});

await run('code-project-without-artifacts', async () => {
  const { context, page, errors } = await open({ at: `project/${CODE}` });
  await page.locator('[data-sidebar-motion="navigator-mode-files"]').first().waitFor();
  // The Files tree of the sample project has loaded its root, which has no artifacts folder.
  await page.locator('[data-path="README.md"]').first().waitFor();
  assert.equal(await icon(page).count(), 0, 'a project without artifacts/ offers the mode');
  assert.deepEqual(errors, []);
  await context.close();
});

await run('rows', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  const malformed = panel(page).locator('[data-artifact-malformed="12"]');
  await malformed.waitFor();
  const text = await malformed.innerText();
  assert.match(text, /Line 12/);
  assert.match(text, /\| Broken row \| artifacts\/broken\.html \|/);
  assert.match(
    text,
    /2 cells, the header has 4 columns: Title, Local file, Link, Publishing account/,
  );
  const unread = await panel(page).locator('[data-artifact-malformed="14"]').innerText();
  assert.match(unread, /Not read: this table has no Title and Link columns/);
  assert.equal(
    (await row(page, 'artifacts/notes.md').locator('[data-artifact-status]').innerText()).trim(),
    'Not published',
  );
  const noCopy = panel(page).locator('[data-artifact-row=""]');
  assert.equal(await noCopy.count(), 1);
  assert.equal(
    (await noCopy.locator('[data-artifact-no-copy]').innerText()).trim(),
    'No local copy',
  );
  assert.equal(
    (await row(page, 'artifacts/hours.html').locator('[data-artifact-status]').innerText()).trim(),
    'Not an artifact link',
  );
  // The republished artifact shows once, with its newest row.
  assert.equal(await row(page, 'artifacts/summer-list.html').count(), 1);
  assert.equal(
    (
      await row(page, 'artifacts/summer-list.html').locator('[data-artifact-status]').innerText()
    ).trim(),
    'personal',
  );
  // No boxes: nothing in the panel draws a border.
  const borders = await panel(page).evaluate((root) =>
    [root, ...root.querySelectorAll('*')]
      .map((element) => {
        const style = getComputedStyle(element);
        const widths = [
          style.borderTopWidth,
          style.borderRightWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
        ];
        return widths.some((width) => width !== '0px')
          ? `${element.tagName} ${widths.join(' ')}`
          : null;
      })
      .filter(Boolean),
  );
  assert.deepEqual(borders, []);
  await settle(page);
  await page.screenshot({ path: screenshotPath('artifacts-light.png') });
  assert.deepEqual(errors, []);
  await context.close();
});

await run('title-and-file', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  await row(page, 'artifacts/summer-list.html').locator('[data-artifact-title]').click();
  assert.deepEqual(await page.evaluate(() => window.__opened), [
    'https://claude.ai/code/artifact/7e1d2c3b-4a5f-4e6d-8c7b-9a0f1e2d3c4b',
  ]);
  // A row whose title has no https link offers no link to open.
  assert.equal(await row(page, 'artifacts/notes.md').locator('[data-artifact-title]').count(), 0);
  await row(page, 'artifacts/notes.md').locator('[data-artifact-file]').click();
  await page.locator('[data-pane-tab*="artifacts/notes.md"]').first().waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

await run('idle-and-turn-end', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  const before = (await fileRequests(page)).length;
  const readsBefore = await reads(page);
  await page.waitForTimeout(IDLE_MS);
  assert.equal((await fileRequests(page)).length - before, 0, 'file requests while idle');
  assert.equal(await reads(page), readsBefore);
  await page.evaluate(() => {
    const index = [
      '| Title | Local file | Link | Publishing account |',
      '| --- | --- | --- | --- |',
      '| Fresh page | artifacts/fresh.html | https://claude.ai/code/artifact/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d | work |',
    ].join('\n');
    window.__previewArtifacts.write(index);
    window.__previewArtifacts.turnEnd('waiting_input');
  });
  await row(page, 'artifacts/fresh.html').waitFor();
  assert.equal(await reads(page), readsBefore + 1, 'one read for the turn end');
  assert.deepEqual(errors, []);
  await context.close();
});

await run('other-project-turn-end', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  const readsBefore = await reads(page);
  // The sample project's session is in the workspace's tab list but not in this project.
  await page.evaluate(() => {
    window.__previewArtifacts.otherTurnEnd('waiting_input');
    window.__previewArtifacts.otherTurnEnd('exited');
  });
  await page.waitForTimeout(1000);
  assert.equal(await reads(page), readsBefore, 'a turn end in another project read the index');
  // The same wiring still reads for this project's own chat.
  await page.evaluate(() => window.__previewArtifacts.turnEnd('waiting_input'));
  await page.waitForFunction((before) => window.__previewArtifactReads === before + 1, readsBefore);
  assert.deepEqual(errors, []);
  await context.close();
});

await run('dark', async () => {
  const { context, page, errors } = await open({ scheme: 'dark' });
  await openMode(page);
  await settle(page);
  await page.screenshot({ path: screenshotPath('artifacts-dark.png') });
  assert.deepEqual(errors, []);
  await context.close();
});

await browser.close();
if (failures.length > 0) {
  console.log(`artifacts: ${failures.length} failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('artifacts: all passed');
