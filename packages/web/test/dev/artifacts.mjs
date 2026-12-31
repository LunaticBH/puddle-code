/* global window, document, sessionStorage, getComputedStyle, requestAnimationFrame */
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
// cases. The row actions (A4) are checked too: the popover is in the DOM at the frame after the
// click and makes no request, the action is reachable by keyboard and from the context menu with
// the pointer away, the reasons show, Earlier links folds under a disclosure, Publish sends once
// and opens the new chat, and a lost reply says the chat may have started without sending again.
// A send outlives its popover: closed mid-send, the row still shows the send and then its outcome.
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

async function open({ at = `project/${CHAT}`, scheme = 'light', viewport = WIDE, before } = {}) {
  const context = await browser.newContext({ viewport, colorScheme: scheme });
  if (before) await context.addInitScript(before);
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

// The tool rail's button since 0.6.2, or the narrow layout's collapsed navigator rail.
const tool = (page, key) =>
  page
    .locator(`button[aria-label="Show ${key}"], [data-sidebar-motion="navigator-mode-${key}"]`)
    .first();
const icon = (page) => tool(page, 'artifacts');
const panel = (page) => page.locator('[data-artifacts-navigator]');
const reads = (page) => page.evaluate(() => window.__previewArtifactReads ?? 0);
const fileRequests = (page) =>
  page.evaluate(() => (window.__previewRequestLog ?? []).filter((row) => row.endsWith('/file')));
const row = (page, file) => panel(page).locator(`[data-artifact-row="${file}"]`);

async function openMode(page) {
  await icon(page).waitFor();
  await icon(page).click();
  await panel(page).locator('[data-artifact-row]').first().waitFor();
  const current = await icon(page).evaluate(
    (el) =>
      el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-current') === 'page',
  );
  assert.equal(current, true, 'the Artifacts tool is not shown as current');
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
  await tool(page, 'files').waitFor();
  // The tool rail may open on another tool. Show Files so its tree reads the root.
  if ((await tool(page, 'files').getAttribute('aria-pressed')) === 'false')
    await tool(page, 'files').click();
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

// Row actions (A4) from here on.
const requestCount = (page) => page.evaluate(() => (window.__previewRequestLog ?? []).length);
const requestsSince = (page, from) =>
  page.evaluate((at) => (window.__previewRequestLog ?? []).slice(at).join(', '), from);
/**
 * Waits until the page has made no request for 2.5 s, at most 12.5 s. The
 * window is longer than the 2 s debounce of the workspace's UI state write, so
 * a write that opening the mode scheduled has landed before counting starts.
 */
async function quiet(page) {
  let count = await requestCount(page);
  for (let waited = 0; waited < 12_500; waited += 2500) {
    await page.waitForTimeout(2500);
    const now = await requestCount(page);
    if (now === count) return;
    count = now;
  }
}
const chats = (page) => page.evaluate(() => window.__previewArtifactChats ?? []);
const popover = (page) => page.locator('[data-artifact-actions]');
const action = (page, file) => row(page, file).locator('[data-artifact-action]');
const closeButton = (page) => popover(page).getByRole('button', { name: /^(Cancel|Close)$/ });

/** Clicks the row's action and answers whether the popover was in the DOM at the next frame. */
const clickWithinFrame = (page, file) =>
  page.evaluate(
    (selector) =>
      new Promise((done) => {
        document.querySelector(selector).click();
        requestAnimationFrame(() =>
          done(document.querySelector('[data-artifact-actions]') !== null),
        );
      }),
    `[data-artifact-row="${file}"] [data-artifact-action]`,
  );

/** Selects a row by pressing on its status line, then moves the pointer away. */
async function selectRow(page, file) {
  await row(page, file).locator('[data-artifact-status]').click();
  await page.mouse.move(0, 0);
}

await run('popover-within-a-frame', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  await page.locator('[data-artifact-row="artifacts/summer-list.html"]').waitFor();
  // Let the accounts and sessions reads and any debounced UI state write settle: the popover must add none.
  await quiet(page);
  const before = await requestCount(page);
  await selectRow(page, 'artifacts/summer-list.html');
  assert.equal(
    await clickWithinFrame(page, 'artifacts/summer-list.html'),
    true,
    'not within a frame',
  );
  await popover(page).waitFor();
  await page.waitForTimeout(500);
  assert.equal(
    (await requestCount(page)) - before,
    0,
    `opening the popover made a request: ${await requestsSince(page, before)}`,
  );
  // The publisher is personal, so the popover opens on work and reads Republish.
  assert.match(await page.locator('[data-artifact-account]').innerText(), /work/);
  assert.equal(
    await page.locator('[data-artifact-send]').getAttribute('data-artifact-send'),
    'republish',
  );
  assert.match(await popover(page).innerText(), /Edits made to the old page in the browser/);
  assert.match(
    await page.locator('[data-artifact-save-live]').locator('..').innerText(),
    /on personal/,
  );
  await settle(page);
  await page.screenshot({ path: screenshotPath('artifacts-popover-light.png') });
  // The publisher's own account reads Update in place.
  await page.locator('[data-artifact-account]').click();
  await page.getByRole('option', { name: 'personal' }).click();
  assert.equal(
    await page.locator('[data-artifact-send]').getAttribute('data-artifact-send'),
    'update',
  );
  assert.equal(await page.locator('[data-artifact-save-live]').count(), 0);
  assert.equal((await chats(page)).length, 0, 'nothing was sent');
  assert.deepEqual(errors, []);
  await context.close();
});

await run('keyboard-and-context-menu', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  await page.mouse.move(0, 0);
  // Keyboard: from the file button, Tab reaches the action, which shows without hover.
  await row(page, 'artifacts/notes.md').locator('[data-artifact-file]').focus();
  for (let at = 0; at < 4; at += 1) {
    const here = await page.evaluate(() =>
      document.activeElement?.hasAttribute('data-artifact-action'),
    );
    if (here) break;
    await page.keyboard.press('Tab');
  }
  const focused = action(page, 'artifacts/notes.md');
  assert.equal(await focused.evaluate((el) => el === document.activeElement), true);
  const shown = await focused.evaluate((el) => getComputedStyle(el.parentElement).opacity);
  assert.equal(shown, '1', 'the focused row hides its action');
  await page.keyboard.press('Enter');
  await popover(page).waitFor();
  assert.equal(
    await page.locator('[data-artifact-send]').getAttribute('data-artifact-send'),
    'publish',
  );
  await page.keyboard.press('Escape');
  await popover(page).waitFor({ state: 'detached' });
  // The context menu holds the same action.
  await row(page, 'artifacts/hours.html')
    .locator('[data-artifact-status]')
    .click({ button: 'right' });
  await page.locator('[data-artifact-menu-action]').click();
  await popover(page).waitFor();
  assert.match(
    await page.locator('[data-artifact-blocked]').innerText(),
    /The link is not an artifact link/,
  );
  assert.equal(await page.locator('[data-artifact-send]').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

await run('reasons', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  await selectRow(page, 'artifacts/2-book-map.jsx');
  await action(page, 'artifacts/2-book-map.jsx').click();
  assert.equal(
    (await page.locator('[data-artifact-blocked]').innerText()).trim(),
    'Claude Code publishes only HTML and Markdown files',
  );
  await page.keyboard.press('Escape');
  await popover(page).waitFor({ state: 'detached' });
  await selectRow(page, '');
  await action(page, '').click();
  assert.equal(
    (await page.locator('[data-artifact-blocked]').innerText()).trim(),
    'No local copy to publish from',
  );
  assert.deepEqual(errors, []);
  await context.close();
});

await run('earlier-links', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  const earlier = row(page, 'artifacts/summer-list.html').locator('[data-artifact-earlier]');
  assert.equal(await earlier.evaluate((el) => el.open), false, 'Earlier links starts open');
  await earlier.locator('summary').click();
  const link = earlier.locator('[data-artifact-earlier-line]');
  assert.equal(await link.count(), 1);
  assert.match(await link.innerText(), /work/);
  await link.locator('button').click();
  assert.deepEqual(await page.evaluate(() => window.__opened), [
    'https://claude.ai/code/artifact/0b5c2a8e-1f2d-4c3b-9a8e-7d6c5b4a3f21',
  ]);
  // A row with one link has no disclosure.
  assert.equal(
    await row(page, 'artifacts/hours.html').locator('[data-artifact-earlier]').count(),
    0,
  );
  assert.deepEqual(errors, []);
  await context.close();
});

await run('publish-sends-once-and-opens-the-chat', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  await selectRow(page, 'artifacts/notes.md');
  await action(page, 'artifacts/notes.md').click();
  const send = page.locator('[data-artifact-send]');
  await send.click();
  await page.waitForURL(/\/session\/00000000-0000-4000-8000-0000000a1b01/);
  await popover(page).waitFor({ state: 'detached' });
  const sent = await chats(page);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].mode, 'publish');
  assert.equal(sent[0].file, 'artifacts/notes.md');
  assert.equal('link' in sent[0], false);
  assert.deepEqual(errors, []);
  await context.close();
});

await run('lost-reply', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  await page.evaluate(() => window.__previewArtifacts.loseNext());
  await selectRow(page, 'artifacts/notes.md');
  await action(page, 'artifacts/notes.md').click();
  const send = page.locator('[data-artifact-send]');
  await send.click();
  const said = page.locator('[data-artifact-outcome]');
  await said.waitFor();
  assert.equal(
    (await said.innerText()).trim(),
    'The request may have started a chat. Check the chat list.',
  );
  assert.equal(await send.isDisabled(), true);
  await page.waitForTimeout(500);
  assert.equal((await chats(page)).length, 1, 'the request was sent again');
  assert.deepEqual(errors, []);
  await context.close();
});

await run('closed-mid-send', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  const route = '/api/projects/00000000a1/artifacts/chats';
  // Hold the reply, and make it a lost one when it goes.
  await page.evaluate((path) => {
    window.__previewHold = {
      [path]: new Promise((done) => {
        window.__releaseChat = done;
      }),
    };
    window.__previewArtifacts.loseNext();
  }, route);
  const posts = () =>
    page.evaluate(
      (path) => (window.__previewRequestLog ?? []).filter((line) => line === `POST ${path}`).length,
      route,
    );
  await selectRow(page, 'artifacts/notes.md');
  await action(page, 'artifacts/notes.md').click();
  const send = page.locator('[data-artifact-send]');
  await send.click();
  assert.equal((await send.innerText()).trim(), 'Starting…');
  assert.equal(await closeButton(page).isDisabled(), true, 'Cancel mid-send');
  // Escape does not close the popover while the request is in flight.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assert.equal(await popover(page).count(), 1, 'Escape closed the popover mid-send');
  // Leaving the mode unmounts the row and its popover anyway.
  await tool(page, 'files').click();
  await popover(page).waitFor({ state: 'detached' });
  await icon(page).click();
  await panel(page).locator('[data-artifact-row]').first().waitFor();
  // Opened again while in flight: the send shows, and nothing new can be sent.
  await action(page, 'artifacts/notes.md').click();
  await popover(page).waitFor();
  assert.equal((await send.innerText()).trim(), 'Starting…');
  assert.equal(await send.isDisabled(), true, 'a second send was offered while in flight');
  // Close it again by leaving the mode, then let the reply be lost.
  await tool(page, 'files').click();
  await popover(page).waitFor({ state: 'detached' });
  await page.evaluate(() => window.__releaseChat());
  // The outcome reaches the owner as a toast with no popover open.
  await page
    .getByText('The request may have started a chat. Check the chat list.')
    .first()
    .waitFor();
  // And the row shows it when opened again, with no send offered.
  await icon(page).click();
  await panel(page).locator('[data-artifact-row]').first().waitFor();
  await action(page, 'artifacts/notes.md').click();
  const said = page.locator('[data-artifact-outcome]');
  await said.waitFor();
  assert.equal(
    (await said.innerText()).trim(),
    'The request may have started a chat. Check the chat list.',
  );
  assert.equal(await send.isDisabled(), true, 'a send was offered after a lost reply');
  await page.waitForTimeout(300);
  assert.equal(await posts(), 1, 'the request was sent more than once');
  assert.equal((await chats(page)).length, 1);
  // Closing the message makes the next send a fresh, explicit action.
  await closeButton(page).click();
  await popover(page).waitFor({ state: 'detached' });
  await selectRow(page, 'artifacts/notes.md');
  await action(page, 'artifacts/notes.md').click();
  assert.equal(await page.locator('[data-artifact-send]').isDisabled(), false);
  assert.equal(await posts(), 1);
  assert.deepEqual(errors, []);
  await context.close();
});

await run('refetch-keeps-the-popover', async () => {
  const { context, page, errors } = await open();
  await openMode(page);
  const summer = 'artifacts/summer-list.html';
  await selectRow(page, summer);
  await action(page, summer).click();
  await popover(page).waitFor();
  const header = (rows) =>
    [
      '| Title | Local file | Link | Publishing account |',
      '| --- | --- | --- | --- |',
      ...rows,
    ].join('\n');
  const rewrite = (text) =>
    page.evaluate((index) => {
      window.__previewArtifacts.write(index);
      window.__previewArtifacts.turnEnd('waiting_input');
    }, text);
  const readsBefore = await reads(page);
  // A row added above it moves its line but not the request: the popover stays as it was.
  await rewrite(
    header([
      '| New first | artifacts/new.html |  |  |',
      '| Summer list | artifacts/summer-list.html | https://claude.ai/code/artifact/7e1d2c3b-4a5f-4e6d-8c7b-9a0f1e2d3c4b | personal |',
    ]),
  );
  await row(page, 'artifacts/new.html').waitFor();
  assert.equal(await reads(page), readsBefore + 1);
  assert.equal(await popover(page).count(), 1, 'the refetch closed the popover');
  assert.match(await popover(page).innerText(), /Summer list/);
  assert.equal(await page.locator('[data-artifact-send]').isDisabled(), false);
  assert.equal(await row(page, summer).getAttribute('data-selected'), '');
  // A changed link would send another request: the popover says so and offers no send.
  await rewrite(
    header([
      '| New first | artifacts/new.html |  |  |',
      '| Summer list | artifacts/summer-list.html | https://claude.ai/code/artifact/0b5c2a8e-1f2d-4c3b-9a8e-7d6c5b4a3f21 | work |',
    ]),
  );
  await page.locator('[data-artifact-blocked]').waitFor();
  assert.match(await page.locator('[data-artifact-blocked]').innerText(), /This row changed/);
  assert.equal(await page.locator('[data-artifact-send]').count(), 0);
  assert.equal((await chats(page)).length, 0);
  assert.deepEqual(errors, []);
  await context.close();
});

await run('accounts-arrive-late', async () => {
  // The accounts read is held, so the popover opens before it answers.
  const { context, page, errors } = await open({
    before: () => {
      window.__previewHold = {
        '/api/accounts': new Promise((done) => {
          window.__releaseAccounts = done;
        }),
      };
    },
  });
  await openMode(page);
  await selectRow(page, 'artifacts/notes.md');
  await action(page, 'artifacts/notes.md').click();
  await popover(page).waitFor();
  assert.equal(
    (await page.locator('[data-artifact-blocked]').innerText()).trim(),
    'Reading the accounts…',
  );
  await page.evaluate(() => window.__releaseAccounts());
  // The same popover, with no reopening, now offers Publish on the default account.
  await page.locator('[data-artifact-send="publish"]').waitFor();
  assert.equal(await page.locator('[data-artifact-blocked]').count(), 0);
  assert.match(await page.locator('[data-artifact-account]').innerText(), /work/);
  assert.equal((await chats(page)).length, 0);
  assert.deepEqual(errors, []);
  await context.close();
});

await run('selection-is-not-hover', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page, errors } = await open({ scheme });
    await openMode(page);
    await selectRow(page, 'artifacts/summer-list.html');
    await row(page, 'artifacts/notes.md').hover();
    await page.waitForTimeout(300);
    const fill = (file) => row(page, file).evaluate((el) => getComputedStyle(el).backgroundColor);
    const token = await page.evaluate(() => {
      // The explorer's selection token, as the browser resolves it.
      const probe = document.createElement('div');
      probe.style.backgroundColor = 'var(--explorer-selection)';
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    });
    const selected = await fill('artifacts/summer-list.html');
    const hovered = await fill('artifacts/notes.md');
    assert.equal(selected, token, `${scheme}: the selected row does not use the selection token`);
    assert.notEqual(selected, hovered, `${scheme}: the selected row looks hovered`);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

await run('narrow', async () => {
  // 390 wide: the navigator opens over the content from the collapsed rail.
  for (const scheme of ['light', 'dark']) {
    const { context, page, errors } = await open({
      scheme,
      viewport: { width: 390, height: 844 },
    });
    await openMode(page);
    const panelBox = await panel(page).boundingBox();
    assert.ok(panelBox !== null && panelBox.x + panelBox.width <= 390, 'the panel leaves the view');
    await settle(page);
    await page.screenshot({ path: screenshotPath(`artifacts-narrow-${scheme}.png`) });
    await selectRow(page, 'artifacts/summer-list.html');
    const before = await requestCount(page);
    await action(page, 'artifacts/summer-list.html').click();
    await popover(page).waitFor();
    const box = await popover(page).boundingBox();
    assert.ok(
      box !== null && box.x >= 0 && box.x + box.width <= 390,
      'the popover leaves the view',
    );
    assert.equal(await page.locator('[data-artifact-send]').isVisible(), true);
    assert.equal(
      (await requestCount(page)) - before,
      0,
      `opening the popover made a request: ${await requestsSince(page, before)}`,
    );
    await settle(page);
    await page.screenshot({ path: screenshotPath(`artifacts-narrow-popover-${scheme}.png`) });
    assert.deepEqual(errors, []);
    await context.close();
  }
});

await run('dark', async () => {
  const { context, page, errors } = await open({ scheme: 'dark' });
  await openMode(page);
  await settle(page);
  await page.screenshot({ path: screenshotPath('artifacts-dark.png') });
  await selectRow(page, 'artifacts/summer-list.html');
  await action(page, 'artifacts/summer-list.html').click();
  await popover(page).waitFor();
  await settle(page);
  await page.screenshot({ path: screenshotPath('artifacts-popover-dark.png') });
  assert.deepEqual(errors, []);
  await context.close();
});

await browser.close();
if (failures.length > 0) {
  console.log(`artifacts: ${failures.length} failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('artifacts: all passed');
