/* global document, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The add-account dialog's existing folder (K22, fork protocol 84), on the login fixture: Claude
// Code offers it with its own example, Gemini CLI offers none, and a host from before fork 84
// keeps the field without an example. Antigravity (K23, fork 85) offers no folder, says before the
// account is named that it keeps one sign-in for the computer user, shows the host's refusal of a
// second account, and rests its Add button once this profile holds its one. Each dialog opens at
// its final height. Both themes. Set SCREENSHOT_DIR to keep one picture per dialog and theme.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const SINGLE_NOTE =
  'Antigravity keeps one sign-in for this computer user, shared with the Antigravity app. Puddle can use only that one.';
const fixture = (query = '') => new URL(`/test/dev/login-fixture.html${query}`, base).href;

async function mount(context, query) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture(query));
  await page
    .waitForFunction(() => window.loginFixture !== undefined)
    .catch((error) => {
      throw new Error(`The fixture did not mount: ${errors.join(' | ') || error.message}`);
    });
  await page.getByRole('button', { name: 'Add account' }).nth(1).waitFor();
  await page.waitForTimeout(300);
  return { page, errors };
}

// Opens the dialog for the agent at `index`, checks its layout height does not change after it opens,
// and returns what it offers.
async function dialogFor(page, index, name, shot) {
  await page.getByRole('button', { name: 'Add account' }).nth(index).click();
  const article = /^[aeiou]/i.test(name) ? 'an' : 'a';
  const dialog = page.getByRole('dialog', { name: `Add ${article} ${name} account`, exact: true });
  await dialog.waitFor();
  // Layout height, not the box: the dialog scales in as it opens.
  const first = await dialog.evaluate((element) => element.offsetHeight);
  await page.waitForTimeout(400);
  const settled = await dialog.evaluate((element) => element.offsetHeight);
  assert.equal(settled, first, `${name}: ${first}px at open, ${settled}px after`);
  if (shots && shot) await page.screenshot({ path: join(shots, shot) });
  const folder = dialog.getByPlaceholder('(optional) existing config dir', { exact: false });
  const offered = await folder.count();
  const placeholder = offered ? await folder.getAttribute('placeholder') : null;
  const copiedIn = await dialog.getByText('it is copied in', { exact: false }).count();
  const note = await dialog.getByText(SINGLE_NOTE, { exact: false }).count();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 2000 });
  return { offered, placeholder, copiedIn, ...(note ? { note } : {}) };
}

// Names an Antigravity account and sends it: the host refuses, and the dialog stays with the note.
async function refusedSecond(page, shot) {
  await page.getByRole('button', { name: 'Add account' }).nth(2).click();
  const dialog = page.getByRole('dialog', { name: 'Add an Antigravity account', exact: true });
  await dialog.waitFor();
  await dialog.getByPlaceholder('label, e.g. personal').fill('second');
  await dialog.getByPlaceholder('label, e.g. personal').press('Enter');
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: SINGLE_NOTE });
  await toast.waitFor({ timeout: 5000 });
  await page.waitForTimeout(600); // the toast's entrance, for the picture
  if (shots && shot) await page.screenshot({ path: join(shots, shot) });
  assert.equal(await dialog.isVisible(), true, 'the dialog stays open after the refusal');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 2000 });
  const sent = await page.evaluate(() =>
    window.loginFixture.requests.filter((request) => request.path === '/api/accounts'),
  );
  assert.deepEqual(
    sent.map((request) => request.body),
    [{ profile_id: sent[0].body.profile_id, agent_type: 'antigravity', label: 'second' }],
  );
}

try {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({
      viewport: { width: 1100, height: 800 },
      colorScheme: theme,
    });
    const { page, errors } = await mount(context, '');
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    const claude = await dialogFor(page, 0, 'Claude Code', `account-import-claude-${theme}.png`);
    assert.deepEqual(claude, {
      offered: 1,
      placeholder: '(optional) existing config dir, e.g. ~/.claude',
      copiedIn: 1,
    });
    const gemini = await dialogFor(page, 1, 'Gemini CLI', `account-import-gemini-${theme}.png`);
    assert.deepEqual(gemini, { offered: 0, placeholder: null, copiedIn: 0 });
    const antigravity = await dialogFor(
      page,
      2,
      'Antigravity',
      `account-import-antigravity-${theme}.png`,
    );
    assert.deepEqual(antigravity, { offered: 0, placeholder: null, copiedIn: 0, note: 1 });
    await refusedSecond(page, `account-import-antigravity-refused-${theme}.png`);
    assert.deepEqual(errors, []);
    console.log(
      `${theme}: Claude Code offers ~/.claude, Gemini CLI offers no folder, Antigravity says it keeps one sign-in and shows the refusal`,
    );
    await context.close();
  }

  // This profile holds the one Antigravity account: its Add button rests, and its row says why.
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({
      viewport: { width: 1100, height: 800 },
      colorScheme: theme,
    });
    const { page, errors } = await mount(context, '?antigravity=held');
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.waitForTimeout(400); // the theme's colour transition, for the picture
    assert.equal(await page.getByRole('button', { name: 'Add account' }).nth(2).isDisabled(), true);
    assert.equal(
      await page.getByRole('button', { name: 'Add account' }).nth(0).isDisabled(),
      false,
    );
    assert.equal(await page.getByText(SINGLE_NOTE, { exact: true }).count(), 1);
    if (shots)
      await page.screenshot({ path: join(shots, `account-import-antigravity-held-${theme}.png`) });
    assert.deepEqual(errors, []);
    console.log(`${theme}: a held Antigravity account rests the Add button`);
    await context.close();
  }

  // A host from before fork 84 says neither: the field stays, without an example.
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const { page, errors } = await mount(context, '?fork=83');
  // A host from before fork 85 knows no Antigravity.
  assert.equal(await page.getByRole('button', { name: 'Add account' }).count(), 2);
  for (const [index, name] of [
    [0, 'Claude Code'],
    [1, 'Gemini CLI'],
  ])
    assert.deepEqual(await dialogFor(page, index, name), {
      offered: 1,
      placeholder: '(optional) existing config dir',
      copiedIn: 1,
    });
  assert.deepEqual(errors, []);
  console.log('fork 83: both agents keep the field without an example');
  await context.close();
} finally {
  await browser.close();
}
