/* global window, document, sessionStorage, requestAnimationFrame, performance, PerformanceObserver, Event, location */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// The memory view (memory and history M18b): the chat project home's "Memory" disclosure on the
// fixture page, and a code project's "Memory" menu item and dialogue in the preview shell, against
// the synthetic fixture of src/dev/preview/project-memory.ts. Headless Chromium, no daemon. A scenario is sessionStorage['puddle-preview-memory'] followed by a reload,
// and faults are the fixture's window hooks. Every case fails on a page error. Screenshots go
// through screenshotPath when SCREENSHOT_DIR is set. MEMORY_CASES (comma-separated numbers) runs
// only the named cases. Cases 1, 14 and 19 are guards: they check that nothing shows and nothing is
// sent, so they would pass without the view too.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const only = process.env.MEMORY_CASES?.split(',').filter(Boolean).map(Number) ?? null;
const wanted = (n) => only === null || only.includes(n);
const shots = Boolean(process.env.SCREENSHOT_DIR);

const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const CHAT = '00000000c2';
const CODE = '0000000002';
const SHARED = 'previewsharedplace0001';
const STORE = 'previewstoreplace00002';
const ACCOUNT = 'previewaccountplace003';
const listPath = (project) => `/api/projects/${project}/memory`;
const filePath = (project, place, name) =>
  `${listPath(project)}/${encodeURIComponent(place)}/${encodeURIComponent(name)}`;
const sharedModule = fileURLToPath(
  new URL('../../../shared/src/api/workspace/memory.ts', import.meta.url),
);

const browser = await chromium.launch({ headless: true });
/** The view's words, read from the modules the page runs. */
let LINES = null;
let UNAVAILABLE = null;

async function readLines(page) {
  if (LINES) return;
  const read = await page.evaluate(
    async (shared) => {
      const text = await import('/src/features/project-memory/memory-text.ts');
      const memory = await import(`/@fs${shared.startsWith('/') ? '' : '/'}${shared}`);
      return {
        lines: JSON.parse(JSON.stringify(text.MEMORY_LINES)),
        unavailable: { ...memory.PROJECT_MEMORY_UNAVAILABLE_LINES },
        shown: text.shownPart(262144, 307200),
        refused: text.refusedLine(1),
      };
    },
    sharedModule.replace(/\\/g, '/'),
  );
  LINES = read.lines;
  LINES.shownPart = read.shown;
  LINES.refusedOne = read.refused;
  UNAVAILABLE = read.unavailable;
  // The unit test pins this from formatBytes.
  assert.equal(LINES.shownPart, 'Shown: the first 256 KiB of 300 KiB.');
}

async function context(viewport = WIDE, colorScheme = 'light') {
  const ctx = await browser.newContext({ viewport, colorScheme });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.errorsSeen = errors;
  page.setDefaultTimeout(10000);
  return { ctx, page, errors };
}

/** The chat project home on the fixture page, rows shown. */
async function fixture(viewport = WIDE) {
  const opened = await context(viewport);
  await opened.page.goto(fixtureUrl);
  await home(opened.page);
  await readLines(opened.page);
  return opened;
}

async function home(page) {
  await page
    .locator(`[data-chat-project-home="${CHAT}"]`)
    .waitFor()
    .catch((error) => {
      throw new Error(`${error.message}\npage errors: ${page.errorsSeen?.join(' | ')}`);
    });
  await page.locator('[data-chat-project-row]').first().waitFor();
}

const fixtureUrl = new URL('/test/dev/chat-projects-fixture.html', base).href;
const shellUrl = new URL(`project/${CODE}`, base).href;
// Since 0.6.2 a workspace on one project names it in the top bar's project switcher, whose
// context menu is the project's menu. The sessions list names projects only for all projects.
const header = (page) =>
  page.getByRole('button', { name: /^Switch project, current project /, exact: false });
const memoryItem = (page) => page.getByRole('menuitem', { name: 'Memory', exact: true });

/** The preview shell on the code project, its header shown. */
async function shell(viewport = WIDE, colorScheme = 'light') {
  const opened = await context(viewport, colorScheme);
  await opened.page.goto(shellUrl);
  await closeReleaseNotes(opened.page);
  await header(opened.page).waitFor();
  await readLines(opened.page);
  return opened;
}

/** The code project's dialogue, opened from its header's menu. */
async function openDialog(page) {
  await header(page).click({ button: 'right' });
  await memoryItem(page).click();
  await view(page, CODE).waitFor();
}

/**
 * Loads the page again in the same tab, so its sessionStorage stays. The fixture page's address
 * does not keep its path once it runs, so this goes to the page by its address.
 */
async function reload(page, url = fixtureUrl) {
  await page.goto(url);
}

async function scenario(page, value, url = fixtureUrl) {
  await page.evaluate((v) => sessionStorage.setItem('puddle-preview-memory', v), value);
  await reload(page, url);
}

const view = (page, project = CHAT) => page.locator(`[data-project-memory="${project}"]`);
const status = (page, project = CHAT) => view(page, project).locator('[role="status"]');
const memoryLog = (page) => page.evaluate(() => [...(window.__previewMemoryLog ?? [])]);
const count = async (page, entry) => (await memoryLog(page)).filter((e) => e === entry).length;
const puts = async (page) => (await memoryLog(page)).filter((e) => e.startsWith('PUT ')).length;
const summary = (page) => page.locator(`[data-memory-disclosure="${CHAT}"] > summary`);
const row = (page, place, name, project = CHAT) =>
  view(page, project).locator(`button[data-memory-place="${place}"][data-memory-name="${name}"]`);
const area = (page, name, project = CHAT) =>
  view(page, project).getByRole('textbox', { name: `Text of ${name}`, exact: true });
const theirs = (page) =>
  view(page).getByRole('textbox', { name: 'The file now holds', exact: true });
const button = (page, name, project = CHAT) =>
  view(page, project).getByRole('button', { name, exact: true });

async function line(page, text, project = CHAT) {
  await status(page, project).getByText(text, { exact: true }).waitFor();
}

async function expand(page) {
  await summary(page).click();
  await view(page).locator('button[data-memory-place]').first().waitFor();
}

async function open(page, place, name, project = CHAT) {
  await row(page, place, name, project).click();
  await view(page, project).locator('h3[tabindex="-1"]').waitFor();
  await page.waitForFunction(
    ([p]) =>
      !document
        .querySelector(`[data-project-memory="${p}"] [role="status"]`)
        ?.textContent?.includes('Reading the file'),
    [project],
  );
}

async function back(page, project = CHAT) {
  await button(page, 'All memory files', project).click();
  await view(page, project).locator('button[data-memory-place]').first().waitFor();
}

async function typeAtEnd(page, name, text, project = CHAT) {
  const box = area(page, name, project);
  await box.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text);
}

async function hold(page, path) {
  await page.evaluate((p) => {
    window.__releases ??= {};
    window.__previewHold ??= {};
    window.__previewHold[p] = new Promise((resolve) => (window.__releases[p] = resolve));
  }, path);
}

async function release(page, path) {
  await page.evaluate((p) => {
    window.__releases[p]();
    delete window.__previewHold[p];
  }, path);
}

/** The fixture's text of a file, read through the fixture module the page runs. */
async function fixtureText(page, place, name, project = CHAT) {
  return page.evaluate(
    async ([path]) => {
      const fixture = await import('/src/dev/preview/project-memory.ts');
      const log = window.__previewMemoryLog;
      const before = log.length;
      const reply = await fixture.previewMemoryAnswer(
        'GET',
        new URL(path, location.href),
        undefined,
      );
      log.splice(before);
      return (await reply.json()).text;
    },
    [filePath(project, place, name)],
  );
}

const settle = (page, ms = 300) => page.waitForTimeout(ms);
const fault = (page, hook, kind) => page.evaluate(([h, k]) => window[h](k), [hook, kind]);

async function finish(ctx, errors, name) {
  assert.deepEqual(errors, [], `${name}: page errors`);
  await ctx.close();
}

// 1. Closed costs nothing (a guard).
if (wanted(1)) {
  const { ctx, page, errors } = await fixture();
  const before = await page.evaluate(() => (window.__previewRequestLog ?? []).length);
  await page.waitForTimeout(1000);
  assert.deepEqual(await memoryLog(page), []);
  for (let i = 0; i < 2; i++)
    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
  await settle(page);
  assert.deepEqual(await memoryLog(page), []);
  const after = await page.evaluate((n) => (window.__previewRequestLog ?? []).slice(n), before);
  assert.ok(!after.includes('GET /api/agents'), 'no agents read after the home showed');
  await finish(ctx, errors, 'closed');
  console.log('1 closed: no memory request, no agents read, before or after focus');
}

// 2. The first frame holds the reading line.
if (wanted(2)) {
  const { ctx, page, errors } = await fixture();
  await hold(page, listPath(CHAT));
  const seen = await page.evaluate((project) => {
    const root = document.querySelector(`[data-project-memory="${project}"]`);
    const statusNode = root.querySelector('[role="status"]');
    const before = statusNode.textContent;
    document.querySelector(`[data-memory-disclosure="${project}"] > summary`).click();
    return new Promise((resolve) =>
      requestAnimationFrame(() =>
        resolve({
          before,
          frame: document.querySelector(`[data-project-memory="${project}"] [role="status"]`)
            .textContent,
        }),
      ),
    );
  }, CHAT);
  assert.equal(seen.before, '');
  assert.equal(seen.frame, LINES.listReading);
  await release(page, listPath(CHAT));
  await view(page).locator('button[data-memory-place]').first().waitFor();
  assert.equal(await count(page, `GET ${listPath(CHAT)}`), 1);
  await finish(ctx, errors, 'first frame');
  console.log('2 first frame: the reading line in the frame of the click, one list read');
}

// 3. The default list.
if (wanted(3)) {
  const { ctx, page, errors } = await fixture();
  await expand(page);
  const text = await view(page).innerText();
  for (const label of ['Shared memory folder', 'Profile store', 'Account work'])
    assert.ok(text.includes(label), label);
  for (const path of [
    '/preview/profiles/0000000001/shared/claude-code/memory/-preview-repo',
    '/preview/profiles/0000000001/sessions/claude-code/-preview-repo/memory',
    '/preview/profiles/0000000001/accounts/claude-code/work/projects/-preview-repo/memory',
  ])
    assert.ok(text.includes(path), path);
  const folder = (id) => view(page).locator(`[data-memory-folder="${id}"]`);
  assert.ok((await folder(SHARED).innerText()).includes(LINES.namedByPuddle));
  assert.ok(!(await folder(STORE).innerText()).includes(LINES.namedByPuddle));
  assert.ok((await folder(STORE).innerText()).includes(LINES.placeBusy));
  assert.ok(!(await folder(SHARED).innerText()).includes(LINES.placeBusy));
  assert.equal(await view(page).locator('button[data-memory-name="notes.txt"]').count(), 0);
  assert.ok((await folder(SHARED).innerText()).includes('notes.txt'));
  assert.ok(text.includes(LINES.notMd));
  assert.ok(text.includes('linked.md · link'));
  assert.ok(text.includes('old · folder'));
  assert.ok(text.includes('2 more entries are not shown.'));
  assert.ok(text.includes(LINES.refusedOne));
  assert.ok(text.includes('<img src=x onerror=alert(1)>.md'), 'the hostile name is text');
  assert.equal(await view(page).locator('img').count(), 0);
  await finish(ctx, errors, 'list');
  console.log('3 list: labels, paths, notes, rows, not shown, refused, hostile name as text');
}

// 4. Encoded names.
if (wanted(4)) {
  const { ctx, page, errors } = await fixture();
  await expand(page);
  await open(page, SHARED, 'travel notes.md');
  assert.match(await area(page, 'travel notes.md').inputValue(), /Travel notes/);
  await back(page);
  await open(page, SHARED, '50% off + more #1.md');
  assert.match(await area(page, '50% off + more #1.md').inputValue(), /Half price/);
  const log = await memoryLog(page);
  assert.ok(log.includes(`GET ${listPath(CHAT)}/${SHARED}/travel%20notes.md`));
  assert.ok(log.includes(`GET ${listPath(CHAT)}/${SHARED}/50%25%20off%20%2B%20more%20%231.md`));
  await finish(ctx, errors, 'encoded');
  console.log('4 encoded names: both paths encoded, both texts shown');
}

// 5. Read, edit, save with the keyboard.
if (wanted(5)) {
  const { ctx, page, errors } = await fixture();
  let downloads = 0;
  page.on('download', () => downloads++);
  await expand(page);
  await open(page, SHARED, 'MEMORY.md');
  assert.equal(
    await page.evaluate(
      () => document.activeElement?.tagName + ' ' + document.activeElement?.textContent,
    ),
    'H3 MEMORY.md',
  );
  assert.ok(await button(page, 'Save').isDisabled());
  await typeAtEnd(page, 'MEMORY.md', '- Added by the check.\n');
  assert.ok(await button(page, 'Save').isEnabled());
  const typed = await area(page, 'MEMORY.md').inputValue();
  await page.keyboard.press('ControlOrMeta+KeyS');
  await line(page, LINES.saved);
  await settle(page);
  assert.equal(await puts(page), 1);
  assert.equal(downloads, 0);
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
  assert.equal(await fixtureText(page, SHARED, 'MEMORY.md'), typed);
  await back(page);
  assert.deepEqual(
    await page.evaluate(() => [
      document.activeElement?.dataset.memoryPlace,
      document.activeElement?.dataset.memoryName,
    ]),
    [SHARED, 'MEMORY.md'],
  );
  await finish(ctx, errors, 'save');
  console.log('5 save: focus on the heading, Ctrl+S sent one PUT, Saved., focus back on the row');
}

// 6. Changed, then Keep mine or Take the file's version.
if (wanted(6)) {
  const { ctx, page, errors } = await fixture();
  await expand(page);
  await open(page, SHARED, 'MEMORY.md');
  await typeAtEnd(page, 'MEMORY.md', '- Mine.\n');
  const mine = await area(page, 'MEMORY.md').inputValue();
  await page.evaluate(
    ([place]) => window.__previewMemoryChange(place, 'MEMORY.md', 'Claude wrote this.\n'),
    [SHARED],
  );
  const reads = await count(page, `GET ${filePath(CHAT, SHARED, 'MEMORY.md')}`);
  await button(page, 'Save').click();
  await line(page, LINES.outcomes.changed);
  assert.equal(await puts(page), 1);
  assert.equal(await count(page, `GET ${filePath(CHAT, SHARED, 'MEMORY.md')}`), reads + 1);
  assert.equal(await area(page, 'MEMORY.md').inputValue(), mine);
  assert.equal(await theirs(page).inputValue(), 'Claude wrote this.\n');
  await button(page, 'Keep mine').click();
  await button(page, 'Save').click();
  await line(page, LINES.saved);
  assert.equal(await puts(page), 2);
  assert.equal(await fixtureText(page, SHARED, 'MEMORY.md'), mine);
  // Again, taking the file's version.
  await typeAtEnd(page, 'MEMORY.md', '- Mine again.\n');
  await page.evaluate(
    ([place]) => window.__previewMemoryChange(place, 'MEMORY.md', 'Claude wrote this.\n'),
    [SHARED],
  );
  await button(page, 'Save').click();
  await line(page, LINES.outcomes.changed);
  await button(page, "Take the file's version").click();
  assert.equal(await area(page, 'MEMORY.md').inputValue(), 'Claude wrote this.\n');
  assert.ok(await button(page, 'Save').isDisabled());
  assert.equal(await puts(page), 3);
  await finish(ctx, errors, 'changed');
  console.log('6 changed: one PUT and one GET, both texts, Keep mine saved, Take the file used');
}

// 7. Busy.
if (wanted(7)) {
  const { ctx, page, errors } = await fixture();
  await expand(page);
  await open(page, STORE, 'MEMORY.md');
  await line(page, LINES.reasons.busy);
  assert.equal(await area(page, 'MEMORY.md').getAttribute('readonly'), '');
  assert.equal(await button(page, 'Save').count(), 0);
  await back(page);
  await open(page, SHARED, 'travel notes.md');
  await typeAtEnd(page, 'travel notes.md', '- Busy check.\n');
  const mine = await area(page, 'travel notes.md').inputValue();
  await fault(page, '__previewMemoryWrite', 'busy-live');
  await button(page, 'Save').click();
  await line(page, LINES.outcomes.busyLive);
  assert.equal(await area(page, 'travel notes.md').inputValue(), mine);
  await fault(page, '__previewMemoryWrite', 'busy-file');
  await button(page, 'Save').click();
  await line(page, LINES.outcomes.busyFile);
  assert.equal(await area(page, 'travel notes.md').inputValue(), mine);
  await page.waitForTimeout(3000);
  assert.equal(await puts(page), 2, 'one PUT per Save, none repeated');
  await fault(page, '__previewMemoryWrite', null);
  await finish(ctx, errors, 'busy');
  console.log('7 busy: read-only busy file, busyLive, busyFile, no repeat in 3 s');
}

// 8. Every read-only reason.
if (wanted(8)) {
  const { ctx, page, errors } = await fixture();
  await expand(page);
  await open(page, SHARED, 'big.md');
  await line(page, LINES.reasons.cut);
  await line(page, LINES.shownPart);
  assert.equal(await area(page, 'big.md').getAttribute('readonly'), '');
  await back(page);
  for (const [name, reason, text] of [
    ['crlf.md', 'cr', true],
    ['bom.md', 'bom', true],
    ['latin1.md', 'not_utf8', false],
  ]) {
    await open(page, ACCOUNT, name);
    await line(page, LINES.reasons[reason]);
    assert.equal(await area(page, name).count(), text ? 1 : 0, name);
    assert.equal(await button(page, 'Save').count(), 0, name);
    await back(page);
  }
  await finish(ctx, errors, 'read-only');
  console.log('8 read-only: cut with the shown part, cr, bom, not UTF-8 with no text area');
}

// 9. Every save outcome.
if (wanted(9)) {
  const { ctx, page, errors } = await fixture();
  await expand(page);
  await open(page, SHARED, 'travel notes.md');
  await typeAtEnd(page, 'travel notes.md', '- Outcomes.\n');
  const o = LINES.outcomes;
  const outcomes = [
    ['read-only', [o.readOnly, LINES.reasons.cut]],
    ['gone', [o.gone]],
    ['gone-cut', [o.goneCut]],
    ['no-room', [o.noRoom]],
    ['refused', [o.refused]],
    ['unavailable', [o.uncertain]],
    ['gateway', [o.uncertainUnreachable]],
    ['offline', [o.uncertainUnreachable]],
  ];
  let sent = 0;
  for (const [kind, lines] of outcomes) {
    await fault(page, '__previewMemoryWrite', kind);
    await button(page, 'Save').click();
    sent++;
    await page.waitForFunction(
      (n) => window.__previewMemoryLog.filter((e) => e.startsWith('PUT ')).length === n,
      sent,
    );
    for (const text of lines) await line(page, text);
    assert.match(await area(page, 'travel notes.md').inputValue(), /- Outcomes\./, kind);
  }
  await page.waitForTimeout(3000);
  assert.equal(await puts(page), outcomes.length, 'one PUT per Save, none repeated');
  await fault(page, '__previewMemoryWrite', 'saved-offline');
  await button(page, 'Save').click();
  await page.waitForFunction(
    (n) => window.__previewMemoryLog.filter((e) => e.startsWith('PUT ')).length === n,
    outcomes.length + 1,
  );
  await line(page, o.uncertainUnreachable);
  await fault(page, '__previewMemoryWrite', null);
  const path = `GET ${filePath(CHAT, SHARED, 'travel notes.md')}`;
  const reads = await count(page, path);
  await button(page, 'Read the file again').click();
  await line(page, LINES.matches);
  assert.equal(await count(page, path), reads + 1);
  await finish(ctx, errors, 'outcomes');
  console.log('9 outcomes: each line once per PUT, none repeated, saved-offline then matches');
}

// 10. Every read failure.
if (wanted(10)) {
  const { ctx, page, errors } = await fixture();
  await expand(page);
  const path = `GET ${filePath(CHAT, SHARED, 'MEMORY.md')}`;
  for (const [kind, text] of [
    ['unavailable', LINES.fileUnavailable],
    ['gateway', LINES.fileUnreachable],
    ['offline', LINES.fileUnreachable],
    ['gone', LINES.fileMissing],
    ['gone-cut', LINES.fileMissingCut],
    ['broken', LINES.fileFailed],
  ]) {
    await fault(page, '__previewMemoryRead', kind);
    await open(page, SHARED, 'MEMORY.md');
    await line(page, text);
    const reads = await count(page, path);
    await button(page, 'Read the file again').click();
    await page.waitForFunction(
      ([entry, n]) => window.__previewMemoryLog.filter((e) => e === entry).length === n,
      [path, reads + 1],
    );
    await line(page, text);
    await settle(page);
    assert.equal(await count(page, path), reads + 1, kind);
    await back(page);
  }
  await fault(page, '__previewMemoryRead', null);
  await finish(ctx, errors, 'read failures');
  console.log('10 read failures: each line, Read the file again sends one GET');
}

// 11. Draft problems.
if (wanted(11)) {
  const { ctx, page, errors } = await fixture();
  await expand(page);
  await open(page, SHARED, 'MEMORY.md');
  await area(page, 'MEMORY.md').fill('﻿# Notes\n');
  await view(page).getByText(LINES.problems.bom, { exact: true }).waitFor();
  assert.ok(await button(page, 'Save').isDisabled());
  await back(page);
  await open(page, SHARED, 'long.md');
  await area(page, 'long.md').fill('a'.repeat(262_145));
  await view(page).getByText(LINES.problems.too_long, { exact: true }).waitFor();
  assert.ok(await button(page, 'Save').isDisabled());
  assert.equal(await puts(page), 0);
  await finish(ctx, errors, 'problems');
  console.log('11 problems: byte order mark and too long, Save disabled, no PUT');
}

// 12. Kept text across going back, collapsing and a reload.
if (wanted(12)) {
  const { ctx, page, errors } = await fixture();
  const marked = () =>
    row(page, SHARED, 'MEMORY.md').getByText(LINES.kept, { exact: true }).count();
  const stored = () => page.evaluate(() => sessionStorage.getItem('puddle-memory-drafts-1'));
  await expand(page);
  await open(page, SHARED, 'MEMORY.md');
  await typeAtEnd(page, 'MEMORY.md', '- Kept across a reload.\n');
  const typed = await area(page, 'MEMORY.md').inputValue();
  await back(page);
  assert.equal(await marked(), 1);
  // Collapsing sends nothing.
  await summary(page).click();
  await settle(page, 1000);
  assert.equal(await count(page, `GET ${listPath(CHAT)}`), 1, 'no read on collapse');
  await summary(page).click();
  await page.waitForFunction(
    (entry) => window.__previewMemoryLog.filter((e) => e === entry).length === 2,
    `GET ${listPath(CHAT)}`,
  );
  assert.equal(await marked(), 1);
  await reload(page);
  await home(page);
  await expand(page);
  assert.equal(await marked(), 1);
  await open(page, SHARED, 'MEMORY.md');
  await line(page, LINES.keptLine);
  assert.equal(await area(page, 'MEMORY.md').inputValue(), typed);
  await button(page, 'Discard changes').click();
  assert.ok(!((await stored()) ?? '').includes('Kept across a reload.'), 'dropped at once');
  await back(page);
  assert.equal(await marked(), 0);
  // A saved text does not come back.
  await open(page, SHARED, 'MEMORY.md');
  await typeAtEnd(page, 'MEMORY.md', '- Saved before the reload.\n');
  await button(page, 'Save').click();
  await line(page, LINES.saved);
  await reload(page);
  await home(page);
  await expand(page);
  await open(page, SHARED, 'MEMORY.md');
  assert.equal(await status(page).getByText(LINES.keptLine, { exact: true }).count(), 0);
  // A kept text over a file changed after the reload.
  await typeAtEnd(page, 'MEMORY.md', '- Kept over a change.\n');
  const kept = await area(page, 'MEMORY.md').inputValue();
  await reload(page);
  await home(page);
  await expand(page);
  await page.evaluate(
    ([place]) => window.__previewMemoryChange(place, 'MEMORY.md', 'Claude changed it.\n'),
    [SHARED],
  );
  await open(page, SHARED, 'MEMORY.md');
  await line(page, LINES.outcomes.keptChanged);
  assert.equal(await area(page, 'MEMORY.md').inputValue(), kept);
  assert.equal(await theirs(page).inputValue(), 'Claude changed it.\n');
  await finish(ctx, errors, 'kept');
  console.log(
    '12 kept: marked, kept over collapse and reload, dropped at once, kept over a change',
  );
}

// 13. Every list scenario.
if (wanted(13)) {
  const { ctx, page, errors } = await fixture();
  const L = LINES;
  const scenarios = [
    ['', L.namedByPuddle],
    ['empty', L.noPlaces],
    ['empty-place', L.emptyPlace],
    ['no-agents', L.noAgents],
    ...Object.entries(UNAVAILABLE).map(([reason, text]) => [`unavailable-${reason}`, text]),
    ['list-unavailable', L.listUnavailable],
    ['list-gateway', L.listUnreachable],
    ['list-offline', L.listUnreachable],
    ['list-missing', L.listMissing],
    ['list-refused', L.listRefused],
    ['list-broken', L.listFailed],
    ['cut', L.placeCut],
    ['shared-off', L.notNamed],
    ['two-agents', 'fake-agent'],
  ];
  const entry = `GET ${listPath(CHAT)}`;
  for (const [name, text] of scenarios) {
    await scenario(page, name);
    await home(page);
    await summary(page).click();
    await view(page).getByText(text, { exact: true }).first().waitFor();
    assert.equal(await count(page, entry), 1, name);
    await button(page, 'Read again').click();
    await page.waitForFunction(
      (e) => window.__previewMemoryLog.filter((x) => x === e).length === 2,
      entry,
    );
    await view(page).getByText(text, { exact: true }).first().waitFor();
    await page.waitForTimeout(3000);
    assert.equal(await count(page, entry), 2, `${name}: none follows`);
  }
  await scenario(page, '');
  await finish(ctx, errors, 'scenarios');
  console.log(
    `13 scenarios: ${scenarios.length} lists each with its line, Read again sends one GET`,
  );
}

// 14. Older host (a guard).
if (wanted(14)) {
  const { ctx, page, errors } = await fixture();
  await scenario(page, 'old-host');
  await home(page);
  await page.waitForTimeout(2000);
  assert.equal(await page.locator('[data-memory-disclosure]').count(), 0);
  assert.equal(await page.getByText('Memory', { exact: true }).count(), 0);
  assert.deepEqual(await memoryLog(page), []);
  await finish(ctx, errors, 'old host');
  console.log('14 older host: no Memory and no memory request');
}

// 15. Typing in a 200 KiB file.
if (wanted(15)) {
  const { ctx, page, errors } = await fixture();
  await expand(page);
  await open(page, SHARED, 'long.md');
  const box = area(page, 'long.md');
  await box.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.evaluate(() => {
    window.__longTasks = [];
    window.__keyFrames = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__longTasks.push(entry.duration);
    }).observe({ type: 'longtask', buffered: false });
    document.activeElement.addEventListener('keydown', () => {
      const start = performance.now();
      requestAnimationFrame(() => window.__keyFrames.push(performance.now() - start));
    });
  });
  const before = await box.inputValue();
  const typed = 'twenty characters ok';
  await page.keyboard.type(typed);
  await settle(page, 500);
  assert.equal(await box.inputValue(), before + typed);
  const { longTasks, frames } = await page.evaluate(() => ({
    longTasks: window.__longTasks,
    frames: window.__keyFrames,
  }));
  assert.ok(
    longTasks.every((duration) => duration <= 50),
    `long tasks ${longTasks.join(', ')}`,
  );
  const sorted = [...frames].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  await finish(ctx, errors, 'typing');
  console.log(
    `15 typing: ${typed.length} characters in a 200 KiB file, long tasks ${longTasks.length ? longTasks.map(Math.round).join(', ') : 'none'}, median keydown to frame ${median.toFixed(1)} ms`,
  );
}

// 16. Screenshots of the chat home.
if (wanted(16) && shots) {
  for (const [width, viewport] of [
    ['1440', WIDE],
    ['390', NARROW],
  ]) {
    const { ctx, page, errors } = await fixture(viewport);
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => window.chatProjects.theme(t), theme);
      const shot = async (name) => {
        await settle(page, 400);
        await page.screenshot({
          path: screenshotPath(`memory-${name}-${theme}-${width}.png`),
          fullPage: false,
        });
      };
      if (!(await page.locator(`[data-memory-disclosure="${CHAT}"][open]`).count()))
        await expand(page);
      await summary(page).scrollIntoViewIfNeeded();
      await shot('list');
      await open(page, SHARED, 'travel notes.md');
      await typeAtEnd(page, 'travel notes.md', `- Edited in ${theme}.\n`);
      await shot('edited');
      await page.evaluate(
        ([place, t]) =>
          window.__previewMemoryChange(place, 'travel notes.md', `Claude wrote this in ${t}.\n`),
        [SHARED, theme],
      );
      await button(page, 'Save').click();
      await line(page, LINES.outcomes.changed);
      await shot('changed');
      await button(page, "Take the file's version").click();
      await back(page);
      await open(page, SHARED, 'big.md');
      await shot('read-only');
      await back(page);
    }
    await scenario(page, 'empty-place');
    await home(page);
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => window.chatProjects.theme(t), theme);
      if (!(await page.locator(`[data-memory-disclosure="${CHAT}"][open]`).count()))
        await summary(page).click();
      await view(page).getByText(LINES.emptyPlace, { exact: true }).waitFor();
      await settle(page, 400);
      await page.screenshot({ path: screenshotPath(`memory-empty-place-${theme}-${width}.png`) });
    }
    await scenario(page, '');
    await finish(ctx, errors, `screenshots ${width}`);
  }
  console.log(
    '16 screenshots: list, edited, changed, read-only and empty place, light and dark, 1440 and 390',
  );
}

// 17. The code project's menu opens the dialogue.
if (wanted(17)) {
  const { ctx, page, errors } = await shell();
  // On a host that offers memory, the shell and its menu send no memory request.
  await page.waitForTimeout(1000);
  await header(page).click({ button: 'right' });
  await memoryItem(page).waitFor();
  await page.keyboard.press('Escape');
  await memoryItem(page).waitFor({ state: 'detached' });
  await settle(page, 1000);
  assert.deepEqual(await memoryLog(page), [], 'no memory request with the dialogue closed');
  await header(page).click({ button: 'right' });
  await memoryItem(page).waitFor();
  await hold(page, listPath(CODE));
  const mount = await page.evaluate((project) => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(
      (node) => node.textContent === 'Memory',
    );
    const start = performance.now();
    item.click();
    return new Promise((resolve) => {
      const look = () => {
        if (document.querySelector(`[data-project-memory="${project}"]`))
          resolve(performance.now() - start);
        else requestAnimationFrame(look);
      };
      look();
    });
  }, CODE);
  assert.ok(mount <= 100, `the dialogue's view mounted in ${mount} ms`);
  // The shell's request layer holds the read before the fixture logs it, so its own log shows
  // the read is out.
  await page.waitForFunction(
    (e) => (window.__previewRequestLog ?? []).includes(e),
    `GET ${listPath(CODE)}`,
  );
  assert.equal(await view(page, CODE).locator('button[data-memory-place]').count(), 0);
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getByRole('heading').first().innerText(), LINES.summary);
  assert.equal(await dialog.getByText('puddle', { exact: true }).count(), 1);
  await release(page, listPath(CODE));
  await view(page, CODE).locator('button[data-memory-place]').first().waitFor();
  assert.equal(await count(page, `GET ${listPath(CODE)}`), 1);
  assert.ok((await view(page, CODE).innerText()).includes(LINES.places.unknownAccount));
  await finish(ctx, errors, 'menu');
  console.log(
    `17 menu: Memory in the code project's menu, view mounted ${mount.toFixed(1)} ms with the list held, title and description, unknown account label`,
  );
}

// 18. Closing the dialogue keeps the text.
if (wanted(18)) {
  const { ctx, page, errors } = await shell();
  await openDialog(page);
  await view(page, CODE).locator('button[data-memory-place]').first().waitFor();
  await open(page, SHARED, 'MEMORY.md', CODE);
  await typeAtEnd(page, 'MEMORY.md', '- Kept over a close.\n', CODE);
  const typed = await area(page, 'MEMORY.md', CODE).inputValue();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(
    await page.evaluate(
      (project) =>
        document.activeElement ===
        (document.querySelector(`[data-sidebar-motion="sessions-project-${project}"]`) ??
          document.querySelector('button.shell-project')),
      CODE,
    ),
    true,
    'focus on the project header',
  );
  assert.equal(await puts(page), 0);
  // The closed dialogue sends nothing more: one list read and one file read so far.
  await settle(page, 1000);
  assert.equal((await memoryLog(page)).length, 2, 'no request after the dialogue closed');
  await openDialog(page);
  await view(page, CODE).locator('button[data-memory-place]').first().waitFor();
  await open(page, SHARED, 'MEMORY.md', CODE);
  await line(page, LINES.keptLine, CODE);
  assert.equal(await area(page, 'MEMORY.md', CODE).inputValue(), typed);
  assert.equal(await puts(page), 0);
  await finish(ctx, errors, 'close keeps');
  console.log('18 close: Escape kept the text, focus on the header, no PUT, kept line on reopen');
}

// 19. Older host (a guard).
if (wanted(19)) {
  const { ctx, page, errors } = await shell();
  await scenario(page, 'old-host', shellUrl);
  await header(page).waitFor();
  await page.waitForTimeout(1000);
  await header(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New agent', exact: true }).waitFor();
  assert.equal(await memoryItem(page).count(), 0);
  assert.deepEqual(await memoryLog(page), []);
  await page.keyboard.press('Escape');
  await scenario(page, '', shellUrl);
  await finish(ctx, errors, 'old host menu');
  console.log("19 older host: no Memory in the code project's menu, no memory request");
}

// 20. Screenshots of the dialogue.
if (wanted(20) && shots) {
  for (const [width, viewport] of [
    ['1440', WIDE],
    ['390', NARROW],
  ]) {
    for (const theme of ['light', 'dark']) {
      const { ctx, page, errors } = await shell(viewport, theme);
      if (!(await header(page).isVisible())) {
        await finish(ctx, errors, `dialogue ${width}`);
        continue;
      }
      await openDialog(page);
      await view(page, CODE).locator('button[data-memory-place]').first().waitFor();
      await settle(page, 400);
      await page.screenshot({ path: screenshotPath(`memory-dialog-${theme}-${width}.png`) });
      await finish(ctx, errors, `dialogue ${theme} ${width}`);
    }
  }
  console.log('20 screenshots: the dialogue in light and dark, 1440 and 390');
}

// 21. Another chat project starts closed (review fix). The fixture's `Home` keeps the same
// element across projects, as the workspace pane does, so this fails if the view carries over.
if (wanted(21)) {
  const { ctx, page, errors } = await fixture();
  const OTHER = '00000000c4';
  await expand(page);
  await open(page, SHARED, 'MEMORY.md');
  await page.evaluate((id) => window.chatProjects.go(`/project/${id}`), OTHER);
  await page.locator(`[data-chat-project-home="${OTHER}"]`).waitFor();
  await page.waitForTimeout(1000);
  assert.equal(await page.locator(`[data-memory-disclosure="${OTHER}"]`).count(), 1);
  assert.equal(await page.locator(`[data-memory-disclosure="${OTHER}"][open]`).count(), 0);
  assert.equal(await page.locator(`[data-project-memory="${OTHER}"] h3`).count(), 0);
  const named = (await memoryLog(page)).filter((e) => e.includes(`/projects/${OTHER}/`));
  assert.deepEqual(named, [], 'no memory request names the second project');
  await page.evaluate((id) => window.chatProjects.go(`/project/${id}`), CHAT);
  await home(page);
  assert.equal(await page.locator(`[data-memory-disclosure="${CHAT}"][open]`).count(), 0);
  await finish(ctx, errors, 'another project');
  console.log('21 another chat project: the disclosure starts closed, no memory request for it');
}

await browser.close();
console.log('Project memory: every case passed.');
