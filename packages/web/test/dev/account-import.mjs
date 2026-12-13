/* global document, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The add-account dialog's existing folder (K22, protocol 28.74), on the login fixture: Claude
// Code offers it with its own example, Gemini CLI offers none, and a host from before 28.74
// keeps the field without an example. Each dialog opens at its final height. Both themes. Set
// SCREENSHOT_DIR to keep one picture per dialog and theme.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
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
  const dialog = page.getByRole('dialog', { name: `Add a ${name} account`, exact: true });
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
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 2000 });
  return { offered, placeholder, copiedIn };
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
    assert.deepEqual(errors, []);
    console.log(`${theme}: Claude Code offers ~/.claude, Gemini CLI offers no folder`);
    await context.close();
  }

  // A host from before 28.74 says neither: the field stays, without an example.
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const { page, errors } = await mount(context, '?protocol=28.73');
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
  console.log('28.73: both agents keep the field without an example');
  await context.close();
} finally {
  await browser.close();
}
