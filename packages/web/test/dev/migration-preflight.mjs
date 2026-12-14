/* global document, getComputedStyle, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { contrastRatio } from '../../scripts/contrast.mjs';

// The migration dialog's preflight (SPEC §5, 28.42): the busy warning, the process list,
// "Switch anyway" sending the reviewed fingerprint, "Wait" closing without a request, a
// changed review shown again rather than sent, a host from before the preflight, and a
// host whose version could not be read. Capacity shows only from a parity report already in
// the cache, and the dialog never reads one (roadmap responsiveness L5).
// Set SCREENSHOT_DIR to keep one picture per theme.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/migration-preflight-fixture.html', base).href;
const fingerprint = (digit) => digit.repeat(64);
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture);
  const rows = page.locator('[data-session-hover]');
  await rows.nth(3).waitFor();
  const requests = () => page.evaluate(() => [...window.migrationPreflightFixture.requests]);
  const reads = () => page.evaluate(() => [...window.migrationPreflightFixture.preflightReads]);
  const ids = await page.evaluate(() => window.migrationPreflightFixture.sessions);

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

  // A running turn with background processes: the warning, the list, Wait and Switch anyway.
  // Settings has read the parity report before, so the dialog shows capacity from the cache.
  await page.evaluate(() => window.migrationPreflightFixture.warmParity());
  let dialog = await openDialog(rows.nth(0));
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  // Every session's dialog reads "Continue on", whether or not it is at its usage limit.
  assert.equal((await dialog.getByRole('heading').innerText()).trim(), 'Continue on personal?');
  // The last turn is a Bash call with no result: Switch anyway stops the running turn and
  // continues it on the other account with the continue message (28.69, K15).
  const line = dialog.locator('[data-migration-continue="continues"]');
  assert.equal(
    (await line.innerText()).trim(),
    'The running turn is stopped, then continued on personal by sending “Continue.”',
  );
  const busy = dialog.locator('[data-preflight-busy]');
  assert.match(await busy.innerText(), /A turn is in progress\. Switching interrupts it/);
  const stopping = dialog.locator('[data-preflight-stopping] li');
  assert.equal(await stopping.count(), 2, 'Only processes that would stop are listed');
  assert.match(
    await stopping.nth(0).innerText(),
    /python train\.py --epochs 50 --api-key \[redacted\]/,
  );
  assert.match(await stopping.nth(0).innerText(), /Agent terminal · 12 min/);
  assert.match(await stopping.nth(1).innerText(), /npm run dev/);
  assert.match(await stopping.nth(1).innerText(), /Shell 2/);
  assert.match(
    await dialog.locator('[data-preflight-restarting]').innerText(),
    /MCP servers start again on personal: node/,
  );
  // The target's remaining capacity from the profile parity report (28.44), rounded down.
  assert.equal(
    (await dialog.locator('[data-migration-capacity]').innerText()).trim(),
    'personal has 62% left in its tightest usage window.',
  );
  const wait = dialog.getByRole('button', { name: 'Wait' });
  const anyway = dialog.getByRole('button', { name: 'Switch anyway' });
  assert.ok(await anyway.isEnabled());
  assert.equal(await dialog.getByRole('button', { name: 'Move session' }).count(), 0);

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await page.waitForTimeout(150);
    // Resolve the warning's ink and the colour behind it to sRGB through a canvas.
    const colours = await busy.evaluate((element) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      const hex = (css) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = '#000';
        context.fillStyle = css;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
        return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
      };
      let behind = element.parentElement;
      while (behind && getComputedStyle(behind).backgroundColor === 'rgba(0, 0, 0, 0)')
        behind = behind.parentElement;
      return {
        ink: hex(getComputedStyle(element).color),
        background: hex(getComputedStyle(behind ?? document.body).backgroundColor),
        warning: hex(getComputedStyle(document.documentElement).getPropertyValue('--warning')),
      };
    });
    assert.equal(colours.ink, colours.warning, `${theme}: the warning uses the warning token`);
    assert.ok(
      contrastRatio(colours.ink, colours.background) >= 3,
      `${theme}: the warning is legible (${colours.ink} on ${colours.background})`,
    );
    const box = await dialog.boundingBox();
    assert.ok(box && box.width <= 900 && box.x >= 0, `${theme}: the dialog fits the window`);
    if (process.env.SCREENSHOT_DIR) {
      await page.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `migrate-busy-${theme}.png`),
      });
    }
  }

  // At phone width the dialog and its buttons stay inside the window.
  await page.setViewportSize({ width: 375, height: 700 });
  await page.waitForTimeout(150);
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, 'migrate-busy-phone.png') });
  }
  for (const target of [dialog, wait, anyway]) {
    const box = await target.boundingBox();
    assert.ok(
      box && box.x >= 0 && box.x + box.width <= 375,
      `fits at phone width: ${JSON.stringify(box)}`,
    );
  }
  // What the switch does to the running turn is read whole on a touch screen, which has no
  // tooltip: the line wraps rather than truncates (K15).
  assert.ok(
    await line.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1,
    ),
    'the whole continue line is shown at phone width',
  );
  await page.setViewportSize({ width: 900, height: 700 });

  await wait.click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(await requests(), [], 'Wait sends nothing');

  // A login or an account change marks the report stale. It is still held, but it may say
  // the target is not logged in when it now is, so the dialog shows no capacity from it.
  await page.evaluate(() => window.migrationPreflightFixture.staleParity());
  dialog = await openDialog(rows.nth(0));
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.equal(
    await dialog.locator('[data-migration-capacity]').count(),
    0,
    'The dialog showed capacity from a report marked stale',
  );
  await dialog.getByRole('button', { name: 'Switch anyway' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(await requests(), [
    {
      method: 'POST',
      path: `/api/sessions/${ids[0]}/migrate`,
      body: { account_id: 2, expected_preflight: fingerprint('a') },
    },
  ]);

  // Nothing to interrupt: a plain confirm that still sends the fingerprint.
  dialog = await openDialog(rows.nth(1));
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.match(await dialog.innerText(), /Nothing else is running in this session/);
  await dialog
    .locator('[data-migration-continue="waits"]')
    .filter({ hasText: 'The last turn finished, so nothing is sent.' })
    .waitFor();
  assert.equal(await dialog.locator('[data-preflight-busy]').count(), 0);
  assert.equal(await dialog.getByRole('button', { name: 'Switch anyway' }).count(), 0);
  await dialog.getByRole('button', { name: 'Cancel' }).waitFor();
  await dialog.getByRole('button', { name: 'Move session' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual((await requests()).at(-1)?.body, {
    account_id: 2,
    expected_preflight: fingerprint('b'),
  });

  // Processes that could not be listed: the reason, and the choice stays the owner's.
  dialog = await openDialog(rows.nth(2));
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.match(await dialog.innerText(), /Background processes could not be listed/);
  assert.equal(await dialog.getByRole('button', { name: 'Switch anyway' }).count(), 1);
  const before = (await requests()).length;
  await dialog.getByRole('button', { name: 'Wait' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal((await requests()).length, before, 'Wait sends nothing');

  // A command that starts after the review: the daemon refuses, the dialog reviews again.
  dialog = await openDialog(rows.nth(3));
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  await dialog.getByRole('button', { name: 'Move session' }).click();
  await dialog
    .getByRole('alert')
    .filter({ hasText: /changed since this check/ })
    .waitFor();
  await dialog.locator('[data-preflight-stopping] li').filter({ hasText: 'sleep 600' }).waitFor();
  assert.equal((await requests()).length, before + 1, 'The refused switch is not sent again');
  await dialog.getByRole('button', { name: 'Switch anyway' }).click();
  await dialog.waitFor({ state: 'detached' });
  const sent = (await requests()).slice(before).map((request) => request.body);
  assert.deepEqual(sent, [
    { account_id: 2, expected_preflight: fingerprint('d') },
    { account_id: 2, expected_preflight: fingerprint('e') },
  ]);
  assert.deepEqual(errors, []);

  // Stopped at its limit, the transcript ends on the limit's error row after the owner's
  // message: the switch continues the turn. A message the host would refuse warns instead.
  dialog = await openDialog(rows.nth(4));
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.equal(
    (await dialog.locator('[data-migration-continue="continues"]').innerText()).trim(),
    'Continues the interrupted turn by sending “Continue.”',
  );
  // Measured once the opening animation, which scales the dialog, has ended.
  await page.waitForTimeout(300);
  const limitHeight = (await dialog.boundingBox()).height;
  await page.evaluate(() => window.migrationPreflightFixture.setContinueMessage('-p go'));
  const refused = dialog.locator('[data-migration-continue="refused"]');
  assert.equal(
    (await refused.innerText()).trim(),
    'Switching is refused until the continue message is changed in Settings.',
  );
  const refusedHeight = (await dialog.boundingBox()).height;
  assert.equal(
    refusedHeight,
    limitHeight,
    `The warning changed the height: ${limitHeight} then ${refusedHeight} px`,
  );
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.waitForTimeout(150);
    if (process.env.SCREENSHOT_DIR)
      await page.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `migrate-continue-refused-${theme}.png`),
      });
  }
  await page.evaluate(() => window.migrationPreflightFixture.setContinueMessage('Continue.'));
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });

  // K12: a session that runs without permission prompts, moving to an account that did not opt
  // in, is told before any read answers that prompts return. Sessions with prompts get no line.
  assert.equal(
    await page.locator('[data-migration-permissions]').count(),
    0,
    'No permission line outside the dialog',
  );
  await page.evaluate(() => {
    window.releaseK12 = window.migrationPreflightFixture.hold();
  });
  dialog = await openDialog(rows.nth(5));
  const prompts = dialog.locator('[data-migration-permissions="prompts"]');
  assert.equal(
    (await prompts.innerText()).trim(),
    'Permission prompts return on personal, which does not skip them.',
  );
  assert.equal(
    await dialog.locator('[data-migration-preflight="fresh"]').count(),
    0,
    'The line is there while the check is still held',
  );
  // Measured once the opening animation, which scales the dialog, has ended.
  await page.waitForTimeout(300);
  const heldHeight = (await dialog.boundingBox()).height;
  await page.evaluate(() => window.releaseK12());
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  await dialog
    .locator('[data-migration-continue="waits"]')
    .filter({ hasText: 'The last turn finished, so nothing is sent.' })
    .waitFor();
  assert.equal(await prompts.count(), 1, 'The line stays once the check answers');
  const freshHeight = (await dialog.boundingBox()).height;
  assert.equal(
    freshHeight,
    heldHeight,
    `The answers changed the height: ${heldHeight} then ${freshHeight} px`,
  );
  console.log(`K12 permission line: height ${heldHeight} then ${freshHeight} px`);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.waitForTimeout(150);
    const colours = await prompts.evaluate((element) => ({
      ink: getComputedStyle(element).color,
      warning: (() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--warning)';
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      })(),
    }));
    assert.equal(colours.ink, colours.warning, `${theme}: the line uses the warning token`);
    if (process.env.SCREENSHOT_DIR)
      await page.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `migrate-permissions-${theme}.png`),
      });
  }
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });
  // A session with prompts moving to the same account: no line at all.
  dialog = await openDialog(rows.nth(1));
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.equal(await dialog.locator('[data-migration-permissions]').count(), 0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });
  // `personal` opts in but the profile gate is closed: prompts return, and the line names the
  // gate rather than the account.
  await page.evaluate(() => window.migrationPreflightFixture.allowSkip(false));
  dialog = await openDialog(rows.nth(5));
  assert.equal(
    (await dialog.locator('[data-migration-permissions="prompts"]').innerText()).trim(),
    'Permission prompts return on personal, since this profile no longer allows skipping them.',
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });
  // Once `personal` opts in under an open gate, the line says the session stays without prompts.
  await page.evaluate(() => window.migrationPreflightFixture.allowSkip());
  dialog = await openDialog(rows.nth(5));
  assert.equal(
    (await dialog.locator('[data-migration-permissions="kept"]').innerText()).trim(),
    'Continues without permission prompts.',
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });
  // K12 review: when the profile gate cannot be read, the line says so, muted, rather than
  // staying an empty row.
  await page.evaluate(() => window.migrationPreflightFixture.failSettings());
  dialog = await openDialog(rows.nth(5));
  const unchecked = dialog.locator('[data-migration-permissions="unchecked"]');
  assert.equal(
    (await unchecked.innerText()).trim(),
    'Could not check whether permission prompts return on personal.',
  );
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.waitForTimeout(150);
    const colours = await unchecked.evaluate((element) => ({
      ink: getComputedStyle(element).color,
      muted: (() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--text-muted)';
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      })(),
    }));
    assert.equal(colours.ink, colours.muted, `${theme}: the unchecked line is muted`);
    if (process.env.SCREENSHOT_DIR)
      await page.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `migrate-permissions-unchecked-${theme}.png`),
      });
  }
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });

  // K25 review (28.76): Codex keeps running a conversation with the permissions it saved, so a
  // switch of the Codex session without prompts to `codex-personal`, which does not skip them,
  // is refused. The line waits for the review rather than promise prompts, then says so at the
  // same height, and the move is not offered.
  await page.evaluate(() => {
    window.releaseK25 = window.migrationPreflightFixture.hold();
  });
  await page.mouse.move(890, 690);
  await rows.nth(7).hover();
  await rows.nth(7).getByRole('button', { name: 'Session actions' }).click();
  await page.getByRole('menuitem', { name: /Continue on/ }).click();
  await page.getByRole('menuitem', { name: 'codex-personal' }).click();
  dialog = page.getByRole('dialog');
  await dialog.waitFor();
  const codexLine = dialog.locator('[data-migration-permissions]');
  assert.equal(await codexLine.getAttribute('data-migration-permissions'), 'unknown');
  assert.equal(
    await dialog.getByRole('button', { name: 'Move session' }).isDisabled(),
    true,
    'Nothing is offered before the review answers',
  );
  await page.waitForTimeout(300);
  const codexHeld = (await dialog.boundingBox()).height;
  await page.evaluate(() => window.releaseK25());
  const refusedLine = dialog.locator('[data-migration-permissions="refused"]');
  assert.equal(
    (await refusedLine.innerText()).trim(),
    'Switching is refused, since codex-personal does not skip permission prompts and this agent would keep running the conversation without them.',
  );
  await dialog.locator('[data-migration-preflight="fresh"]').waitFor();
  const codexFresh = (await dialog.boundingBox()).height;
  assert.equal(
    codexFresh,
    codexHeld,
    `The refusal changed the height: ${codexHeld} then ${codexFresh} px`,
  );
  console.log(`K25 refused switch: height ${codexHeld} then ${codexFresh} px`);
  assert.equal(
    await dialog.getByRole('button', { name: 'Move session' }).isDisabled(),
    true,
    'A switch the host would refuse is not offered',
  );
  assert.equal(
    (await page.evaluate(() => window.migrationPreflightFixture.preflightPermissions)).at(-1),
    true,
    'The review asked whether the switch is refused',
  );
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.waitForTimeout(150);
    const colours = await refusedLine.evaluate((element) => ({
      ink: getComputedStyle(element).color,
      warning: (() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--warning)';
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      })(),
    }));
    assert.equal(colours.ink, colours.warning, `${theme}: the refusal uses the warning token`);
    if (process.env.SCREENSHOT_DIR)
      await page.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `migrate-permissions-refused-${theme}.png`),
      });
  }
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });

  // A host from before the preflight: no preflight read and no fingerprint.
  const old = await browser.newPage({ viewport: { width: 900, height: 700 } });
  old.on('pageerror', (error) => errors.push(error.message));
  old.setDefaultTimeout(10000);
  await old.goto(`${fixture}?protocol=28.41`);
  const oldRow = old.locator('[data-session-hover]').nth(1);
  await oldRow.hover();
  await oldRow.getByRole('button', { name: 'Session actions' }).click();
  await old.getByRole('menuitem', { name: /Continue on/ }).click();
  await old.getByRole('menuitem', { name: 'personal' }).click();
  const oldDialog = old.getByRole('dialog');
  await oldDialog.getByRole('button', { name: 'Move session' }).click();
  await oldDialog.waitFor({ state: 'detached' });
  const oldState = await old.evaluate(() => ({
    requests: window.migrationPreflightFixture.requests,
    reads: window.migrationPreflightFixture.preflightReads,
    parity: window.migrationPreflightFixture.parityReads,
  }));
  assert.deepEqual(oldState.reads, []);
  assert.equal(
    await old.evaluate(() => window.migrationPreflightFixture.transcriptReads.length),
    0,
    'An older host is not asked for the last turn',
  );
  assert.deepEqual(oldState.parity, [], 'An older host is not asked for capacity');
  assert.deepEqual(
    oldState.requests.map((request) => request.body),
    [{ account_id: 2 }],
  );

  // A host from before 28.69 sends nothing for a running turn, and the line says so (K15).
  const prior = await browser.newPage({ viewport: { width: 900, height: 700 } });
  prior.on('pageerror', (error) => errors.push(error.message));
  prior.setDefaultTimeout(10000);
  await prior.goto(`${fixture}?protocol=28.68`);
  const priorRow = prior.locator('[data-session-hover]').nth(0);
  await priorRow.hover();
  await priorRow.getByRole('button', { name: 'Session actions' }).click();
  await prior.getByRole('menuitem', { name: /Continue on/ }).click();
  await prior.getByRole('menuitem', { name: 'personal' }).click();
  const priorDialog = prior.getByRole('dialog');
  await priorDialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.equal(
    (await priorDialog.locator('[data-migration-continue="waits"]').innerText()).trim(),
    'The running turn is stopped, so nothing is sent.',
  );
  await priorDialog.getByRole('button', { name: 'Wait' }).click();
  await priorDialog.waitFor({ state: 'detached' });

  // A failed version read is not an older host: no confirm until Refresh reads the version.
  const failed = await browser.newPage({ viewport: { width: 900, height: 700 } });
  failed.on('pageerror', (error) => errors.push(error.message));
  failed.setDefaultTimeout(10000);
  await failed.goto(`${fixture}?version=fail`);
  const failedRow = failed.locator('[data-session-hover]').nth(1);
  await failedRow.hover();
  await failedRow.getByRole('button', { name: 'Session actions' }).click();
  await failed.getByRole('menuitem', { name: /Continue on/ }).click();
  await failed.getByRole('menuitem', { name: 'personal' }).click();
  const failedDialog = failed.getByRole('dialog');
  await failedDialog.locator('[data-migration-version-failed]').waitFor();
  // Nothing in this page has read the parity report, so the dialog shows no capacity.
  assert.equal(await failedDialog.locator('[data-migration-capacity]').count(), 0);
  assert.equal(await failedDialog.getByRole('button', { name: 'Move session' }).count(), 0);
  assert.equal(await failedDialog.getByRole('button', { name: 'Switch anyway' }).count(), 0);
  await failed.evaluate(() => {
    window.migrationPreflightFixture.state.versionFails = false;
  });
  await failedDialog.getByRole('button', { name: 'Refresh' }).click();
  await failedDialog.locator('[data-migration-preflight="fresh"]').waitFor();
  assert.equal(await failedDialog.locator('[data-migration-version-failed]').count(), 0);
  await failedDialog.getByRole('button', { name: 'Move session' }).click();
  await failedDialog.waitFor({ state: 'detached' });
  const failedState = await failed.evaluate(() => ({
    requests: window.migrationPreflightFixture.requests,
    reads: window.migrationPreflightFixture.preflightReads,
    parity: window.migrationPreflightFixture.parityReads,
  }));
  assert.deepEqual(failedState.parity, [], 'The dialog never reads capacity');
  assert.equal(failedState.reads.length, 1, 'The preflight is read once the version is known');
  assert.deepEqual(
    failedState.requests.map((request) => request.body),
    [{ account_id: 2, expected_preflight: fingerprint('b') }],
  );

  assert.ok((await reads()).length >= 5, 'Each opening reads a fresh preflight');
  // A capacity read starts the agent for every account, so the dialog never starts one: it
  // shows what the cache already holds (roadmap responsiveness L5).
  assert.deepEqual(
    await page.evaluate(() => window.migrationPreflightFixture.parityReads),
    [],
    'The dialog never reads capacity',
  );
  assert.deepEqual(errors, []);
  console.log('Migration preflight dialog checks out in both themes.');
} finally {
  await browser.close();
}
