/* global document, getComputedStyle, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The Continue on dialog's folder trust line (28.70, SPEC §5, "Folder trust"): whether Claude
// Code on the target asks to trust the session's folder. The words come with the preflight the
// dialog already reads, which names the target, so the line holds its room from the first frame
// and the dialog keeps its height when the review answers. A host before 28.70 shows no line.
// Set SCREENSHOT_DIR to keep one picture per theme.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = (search = '') =>
  new URL(`/test/dev/migration-preflight-fixture.html${search}`, base).href;
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture());
  const rows = page.locator('[data-session-hover]');
  await rows.nth(3).waitFor();

  const openDialog = async (row) => {
    await page.mouse.move(890, 690);
    await row.hover();
    await row.getByRole('button', { name: 'Session actions' }).click();
    await page.getByRole('menuitem', { name: /Continue on/ }).click();
    await page.getByRole('menuitem', { name: 'personal' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    return dialog;
  };
  const close = async (dialog) => {
    await dialog.getByRole('button', { name: /Cancel|Wait/ }).click();
    await dialog.waitFor({ state: 'detached' });
  };

  // The question would be asked: a warning, opened with the review held, so the room is
  // reserved empty first and the dialog does not grow when the answer arrives.
  const release = await page.evaluateHandle(() => {
    const free = window.migrationPreflightFixture.hold();
    return { free };
  });
  let dialog = await openDialog(rows.nth(1));
  const pending = dialog.locator('[data-migration-folder-trust="unknown"]');
  await pending.waitFor();
  assert.equal(await pending.getAttribute('aria-hidden'), 'true');
  // The layout height, which the dialog's opening zoom (a transform) does not change.
  const height = () => dialog.evaluate((element) => element.offsetHeight);
  const before = await height();
  await release.evaluate((held) => held.free());
  const asks = dialog.locator('[data-migration-folder-trust="asks"]');
  await asks.waitFor();
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.equal(
    (await asks.innerText()).trim(),
    'Claude Code will ask on personal whether to trust this folder, and the chat waits in the terminal until it is answered.',
  );
  const after = await height();
  assert.ok(Math.abs(after - before) < 1, `the dialog kept its height (${before} then ${after})`);
  console.log(`folder trust line: dialog height ${before} then ${after} px`);
  // The read named the target.
  const targets = await page.evaluate(() => [...window.migrationPreflightFixture.preflightTargets]);
  assert.ok(targets.length > 0 && targets.every((target) => target === '2'), String(targets));
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await page.waitForTimeout(150);
    // A warning: the theme's warning ink, not the muted ink of the lines around it.
    const [ink, muted] = await asks.evaluate((element) => [
      getComputedStyle(element).color,
      getComputedStyle(element.parentElement.querySelector('p')).color,
    ]);
    assert.notEqual(ink, muted, `${theme}: the asks line is drawn as a warning`);
    console.log(`folder trust line ${theme}: ink ${ink}`);
    if (process.env.SCREENSHOT_DIR)
      await page.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `migration-folder-trust-asks-${theme}.png`),
      });
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
  await close(dialog);

  // The answer goes with the chat.
  dialog = await openDialog(rows.nth(0));
  const carried = dialog.locator('[data-migration-folder-trust="carried"]');
  await carried.waitFor();
  assert.equal(
    (await carried.innerText()).trim(),
    'Your answer on work that this folder is trusted goes with the chat, so Claude Code does not ask on personal.',
  );
  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: join(process.env.SCREENSHOT_DIR, 'migration-folder-trust-carried-light.png'),
    });
  await close(dialog);

  // The target already trusts the folder.
  dialog = await openDialog(rows.nth(2));
  const trusted = dialog.locator('[data-migration-folder-trust="trusted"]');
  await trusted.waitFor();
  assert.equal(
    (await trusted.innerText()).trim(),
    'Claude Code on personal already trusts this folder.',
  );
  await close(dialog);

  // K16 review: a Claude session whose review comes back without an outlook keeps the room
  // it reserved, empty, so the dialog does not shrink.
  await page.evaluate(() => {
    window.migrationPreflightFixture.state.noFolderTrust = true;
  });
  const releaseBare = await page.evaluateHandle(() => {
    const free = window.migrationPreflightFixture.hold();
    return { free };
  });
  dialog = await openDialog(rows.nth(3));
  await dialog.locator('[data-migration-folder-trust="unknown"]').waitFor();
  const bareBefore = await height();
  await releaseBare.evaluate((held) => held.free());
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.equal(await dialog.locator('[data-migration-folder-trust="unknown"]').count(), 1);
  const bareAfter = await height();
  assert.ok(
    Math.abs(bareAfter - bareBefore) < 1,
    `a review without an outlook kept the height (${bareBefore} then ${bareAfter})`,
  );
  console.log(`no outlook: dialog height ${bareBefore} then ${bareAfter} px`);
  await close(dialog);
  await page.evaluate(() => {
    window.migrationPreflightFixture.state.noFolderTrust = false;
  });

  // K16 review: an agent without the question reserves no room, before or after its review,
  // so the dialog keeps its height when the review answers.
  const releaseCodex = await page.evaluateHandle(() => {
    const free = window.migrationPreflightFixture.hold();
    return { free };
  });
  await page.mouse.move(890, 690);
  await rows.nth(6).hover();
  await rows.nth(6).getByRole('button', { name: 'Session actions' }).click();
  await page.getByRole('menuitem', { name: /Continue on/ }).click();
  await page.getByRole('menuitem', { name: 'codex-personal' }).click();
  dialog = page.getByRole('dialog');
  await dialog.waitFor();
  assert.equal(await dialog.locator('[data-migration-folder-trust]').count(), 0);
  const codexBefore = await height();
  await releaseCodex.evaluate((held) => held.free());
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.equal(await dialog.locator('[data-migration-folder-trust]').count(), 0);
  const codexAfter = await height();
  assert.ok(
    Math.abs(codexAfter - codexBefore) < 1,
    `a Codex session's dialog kept its height (${codexBefore} then ${codexAfter})`,
  );
  console.log(`codex session: dialog height ${codexBefore} then ${codexAfter} px`);
  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: join(process.env.SCREENSHOT_DIR, 'migration-folder-trust-codex-light.png'),
    });
  await close(dialog);

  // A host before 28.70: no line at all.
  await page.goto(fixture('?protocol=28.69'));
  await rows.nth(3).waitFor();
  dialog = await openDialog(rows.nth(1));
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.equal(await dialog.locator('[data-migration-folder-trust]').count(), 0);
  await close(dialog);

  assert.deepEqual(errors, []);
  console.log('migration folder trust: ok');
} finally {
  await browser.close();
}
