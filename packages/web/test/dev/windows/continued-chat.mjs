/* global window, requestAnimationFrame */
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

// The line in an empty continued chat across desktop windows (memory and history M17b). Every
// page runs the continued chat scenario of src/dev/preview/continued-chat.ts. The host window
// opens the waiting chat of project 00000000d1 and shows its line from one read. Its tab then
// moves to a pane window through the real WindowTransfers and WindowCommands. That window
// mounts the chat again and shows the same line from one read of its own. The host then opens
// the stopped chat of the same project, so two windows show a line for one project at once,
// and the host asks nothing more. Headless Chromium against the UI-only preview. No Electron,
// no daemon.

const PROJECT = '00000000d1';
const WAITING = '00000000-0000-4000-8000-0000000d1a01';
const STOPPED = '00000000-0000-4000-8000-0000000d1a02';
const READ = `GET /api/projects/${PROJECT}/continued`;

const route = (session) => `/project/${PROJECT}/session/${session}`;
const line = (page, variant) => page.locator(`[data-continued-chat-line="${variant}"]`);
const reads = (page) =>
  page.evaluate((row) => (window.__previewRequestLog ?? []).filter((r) => r === row).length, READ);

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

/** The chat has read its transcript and shows the line, with every read of the page landed. */
async function shown(page, session, variant) {
  await page.locator(`[data-chat-pane="${session}"][data-chat-status="ready"]`).waitFor();
  await line(page, variant).waitFor();
  await quiet(page);
  assert.equal(await page.locator('[data-continued-chat-line]').count(), 1, 'one line');
}

export async function checkContinuedChatWindows({ source, records, pages, knownWindows }) {
  await source.waitForFunction(() => typeof window.__previewPush === 'function');
  await source.evaluate((path) => window.__previewPush(path), route(WAITING));
  await shown(source, WAITING, 'waiting');
  assert.equal(await reads(source), 1, 'the host window asked once');

  const tab = source.locator(`[data-pane-tab="term:${WAITING}"]`).first();
  await tab.dispatchEvent('contextmenu', { button: 2 });
  await source.getByRole('menuitem', { name: 'Open session in window', exact: true }).click();
  const added = () =>
    [...records.values()].find(
      (record) => record.window.kind === 'pane' && !knownWindows.has(record.window.id),
    );
  await expect.poll(() => added() !== undefined).toBe(true);
  const id = added().window.id;
  await expect.poll(() => pages.has(id)).toBe(true);
  const moved = pages.get(id);

  // The moved tab mounted again in its new window, with one read of that window's own.
  await shown(moved, WAITING, 'waiting');
  assert.equal(await reads(moved), 1, 'the pane window asked once');
  await expect(source.locator(`[data-chat-pane="${WAITING}"]`)).toHaveCount(0);

  // Two windows on the same project show a line at once. The host keeps its answer.
  await source.evaluate((path) => window.__previewPush(path), route(STOPPED));
  await shown(source, STOPPED, 'stopped');
  assert.equal(await reads(source), 1, 'the host window asked nothing more');
  await quiet(moved);
  assert.equal(await line(moved, 'waiting').count(), 1, 'the pane window keeps its line');
  assert.equal(await reads(moved), 1, 'the pane window asked nothing more');
}
