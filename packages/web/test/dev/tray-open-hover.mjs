/* global document, getComputedStyle, Element */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { contrast, flatten } from './computed-contrast.mjs';
import { closeReleaseNotes } from './release-notes.mjs';

// An open control under the pointer in an `actions` tray (memory and history M11c). Every
// trigger in such a tray that opens something is opened by a click, the pointer is put on it,
// and its label's computed colour is read against its computed fill, in light and dark: the
// shell header's "Workspace controls" (Layouts, Scratchpad and the profile) and a notebook's
// "Notebook actions" (Outline and More notebook actions). Open means aria-expanded: a tooltip
// around the header's triggers leaves its own data-state on them. Every trigger that is open
// and under the pointer must read at 4.5 to 1. Headless Chromium, UI preview, no daemon.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const browser = await chromium.launch({ headless: true });

const noAnimation = (page) =>
  page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));

/** The trigger's state, whether the pointer is on it, its label colour and its fills. */
const look = (button) =>
  button.evaluate((element) => {
    const stack = [];
    for (let at = element; at instanceof Element; at = at.parentElement)
      stack.push(getComputedStyle(at).backgroundColor);
    return {
      state: element.getAttribute('data-state'),
      expanded: element.getAttribute('aria-expanded'),
      hovered: element.matches(':hover'),
      ink: getComputedStyle(element).color,
      stack,
    };
  });

async function check(page, button, label, scheme, rows) {
  // A modal menu hides the rest of the page from the accessibility tree: hold the element.
  const handle = await button.elementHandle();
  await button.click();
  await page.waitForFunction((element) => element.getAttribute('aria-expanded') === 'true', handle);
  // The pointer is moved, not Playwright's hover: a modal menu turns off pointer events on the
  // page, and whether the trigger then still matches :hover is part of what is measured.
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await noAnimation(page);
  const read = await look(handle);
  const ratio = contrast(read.ink, flatten(read.stack));
  const open = read.expanded === 'true' || read.state === 'open';
  rows.push({ scheme, label, open, hovered: read.hovered, ratio });
  console.log(
    `${scheme} ${label}: aria-expanded ${read.expanded}, data-state ${read.state}, ` +
      `under the pointer ${read.hovered}, ` +
      `ink ${read.ink} on ${read.stack[0]}, ${ratio} to 1`,
  );
  await page.keyboard.press('Escape');
  await page.waitForFunction((element) => element.getAttribute('aria-expanded') !== 'true', handle);
  await page.mouse.move(0, 0);
  await noAnimation(page);
}

const rows = [];
try {
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: scheme,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(base);
    await closeReleaseNotes(page);
    const header = page.getByRole('group', { name: 'Workspace controls' });
    await header.waitFor();
    for (const name of ['Layouts', 'Scratchpad'])
      await check(page, header.getByRole('button', { name, exact: true }), name, scheme, rows);
    await check(page, page.locator('header .profile-trigger'), 'Profile', scheme, rows);

    // Since 0.6.2 Files is a tool rail button named "Show files".
    await page.getByRole('button', { name: 'Show files', exact: true }).click();
    await page.locator('[data-path="examples"]').click();
    await page.locator('[data-path="examples/preview.ipynb"]').dblclick();
    await page
      .locator('[aria-roledescription="draggable"]')
      .filter({ has: page.locator('img[src$="jupyter.svg"]') })
      .hover();
    await page.getByRole('button', { name: 'Show notebook', exact: true }).click();
    const actions = page.getByRole('group', { name: 'Notebook actions' });
    await actions.waitFor();
    // The single tab's strip opens over the pane's top edge and would sit over the tray: the
    // pointer leaves it and Escape closes it.
    await page.mouse.move(0, 0);
    await page.keyboard.press('Escape');
    await page.locator('[data-radix-popper-content-wrapper]').waitFor({ state: 'detached' });
    await check(
      page,
      actions.getByRole('button', { name: 'Outline', exact: true }),
      'Outline',
      scheme,
      rows,
    );
    await check(
      page,
      actions.getByRole('button', { name: 'More notebook actions', exact: true }),
      'More notebook actions',
      scheme,
      rows,
    );
    assert.deepEqual(errors, []);
    await context.close();
  }
  // Every trigger opened, and every one but More notebook actions was measured under the
  // pointer: its modal menu turns off pointer events on the page, so it is the one named
  // exception. A trigger that stops reporting open, or stops matching :hover, fails here
  // rather than being skipped.
  assert.equal(rows.length, 10, 'five triggers in each theme');
  for (const row of rows) {
    assert.ok(row.open, `${row.scheme} ${row.label}: the trigger did not report open`);
    if (row.label !== 'More notebook actions')
      assert.ok(row.hovered, `${row.scheme} ${row.label}: open but not under the pointer`);
    if (!row.hovered) continue;
    assert.ok(
      row.ratio >= 4.5,
      `${row.scheme} ${row.label}: open under the pointer at ${row.ratio} to 1, under 4.5`,
    );
  }
  console.log('tray-open-hover: passed');
} finally {
  await browser.close();
}
