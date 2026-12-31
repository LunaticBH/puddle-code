/* global document, getComputedStyle, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { contrastRatio } from '../../scripts/contrast.mjs';

// The profile parity panel in Settings → Accounts (SPEC §5, "Profile parity"; 28.54): read
// only on open and on Refresh, one island per account, the owner actions with the digests
// the owner saw, only adopt for an MCP server, a changed item refreshed rather than retried,
// Apply, the connectors check, both themes, phone width, and a host from before the route.
// Set SCREENSHOT_DIR to keep one picture per theme.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/profile-parity-fixture.html', base).href;
const digest = (digit) => digit.repeat(64);
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture);
  const requests = () => page.evaluate(() => [...window.profileParityFixture.requests]);
  const reads = () => page.evaluate(() => window.profileParityFixture.parityReads.length);
  const profile = await page.evaluate(() => window.profileParityFixture.profile);
  const sharedConfig = `/api/profiles/${profile}/shared-config`;

  // Nothing is read until the owner opens the comparison: each read starts the agent.
  const summary = page.getByText('Compare accounts', { exact: true });
  await summary.waitFor();
  await page.waitForTimeout(300);
  assert.equal(await reads(), 0, 'Closed, the panel reads nothing');
  await summary.click();
  const panel = page.locator('[data-parity-panel]');
  const islands = panel.locator('[data-parity-account]');
  await islands.nth(1).waitFor();
  assert.equal(await islands.count(), 2);
  assert.equal(await reads(), 1);

  const work = islands.filter({ hasText: 'work' });
  const personal = islands.filter({ hasText: 'personal' });
  assert.equal((await work.locator('[data-parity-login]').innerText()).trim(), 'Logged in');
  assert.equal((await work.locator('[data-parity-capacity]').innerText()).trim(), '62% left');
  assert.match(await work.locator('[data-parity-retention]').innerText(), /3650 days/);
  assert.match(await work.locator('[data-parity-in-sync]').innerText(), /5 items in sync/);
  assert.equal(await work.locator('[data-parity-item]').count(), 0, 'Nothing to review in work');
  assert.equal(await work.getByRole('button').count(), 0, 'No item actions in sync');
  assert.equal((await personal.locator('[data-parity-login]').innerText()).trim(), 'Not logged in');
  assert.equal(
    (await personal.locator('[data-parity-capacity]').innerText()).trim(),
    'Capacity unknown',
  );
  assert.match(await personal.innerText(), /Memory is not compared yet/);
  assert.equal(await personal.locator('[data-parity-in-sync]').count(), 0, 'No "0 in sync" line');

  // Each item that needs a look, with only the actions the daemon accepts for it.
  const row = (name) => personal.locator('[data-parity-item]').filter({ hasText: name });
  assert.equal(await personal.locator('[data-parity-item]').count(), 7);
  const actions = async (name) =>
    (await row(name).getByRole('button').allInnerTexts()).map((text) => text.trim());
  assert.match(await row('CLAUDE.md').innerText(), /Changed in this account/);
  assert.deepEqual(await actions('CLAUDE.md'), ['Use shared', 'Make this the shared version']);
  assert.match(await row('agents/review.md').innerText(), /Not applied yet/);
  assert.deepEqual(await actions('agents/review.md'), ['Use shared']);
  assert.match(await row('agents/notes.md').innerText(), /Only in this account/);
  assert.deepEqual(await actions('agents/notes.md'), ['Make this the shared version']);
  assert.match(await row('deploy').innerText(), /Blocked/);
  assert.deepEqual(await actions('deploy'), [], 'Skills are information only');
  assert.match(await row('model').innerText(), /Changed in this account/);
  assert.deepEqual(await actions('model'), [], 'Settings keys have no owner action');
  // An MCP server is only ever added to the shared file: Use shared would write the
  // account's .claude.json while a session may run there, so it is never offered.
  assert.match(await row('github').innerText(), /Not applied yet/);
  assert.deepEqual(await actions('github'), [], 'A server not applied yet has no action');
  assert.match(await row('local-db').innerText(), /Only in this account/);
  assert.deepEqual(await actions('local-db'), ['Make this the shared version']);

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await page.waitForTimeout(150);
    const look = await personal.evaluate((island) => {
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
      const login = island.querySelector('[data-parity-login]');
      let behind = island;
      while (behind && getComputedStyle(behind).backgroundColor === 'rgba(0, 0, 0, 0)')
        behind = behind.parentElement;
      const style = getComputedStyle(island);
      return {
        outline: style.outlineStyle,
        border: style.borderTopWidth,
        ink: hex(getComputedStyle(login).color),
        warning: hex(getComputedStyle(document.documentElement).getPropertyValue('--warning')),
        background: hex(getComputedStyle(behind ?? document.body).backgroundColor),
      };
    });
    // Since 0.6.2 surfaces are borderless and told apart by fill and spacing: the
    // island-outline utility is gone, so an account's island has neither outline nor border.
    assert.equal(look.outline, 'none', `${theme}: the island has no outline`);
    assert.equal(look.border, '0px', `${theme}: the island has no border`);
    assert.equal(look.ink, look.warning, `${theme}: a logged-out account reads as a warning`);
    assert.ok(
      contrastRatio(look.ink, look.background) >= 3,
      `${theme}: the warning is legible (${look.ink} on ${look.background})`,
    );
    // An action responds to hover with a fill, never a border.
    const action = row('CLAUDE.md').getByRole('button', { name: 'Use shared' });
    const idle = await action.evaluate((el) => getComputedStyle(el).borderTopWidth);
    await action.hover();
    await page.waitForTimeout(200);
    const hovered = await action.evaluate((el) => ({
      border: getComputedStyle(el).borderTopWidth,
      cursor: getComputedStyle(el).cursor,
    }));
    assert.equal(hovered.border, idle, `${theme}: hover keeps the border`);
    assert.equal(hovered.cursor, 'pointer', `${theme}: actions show a pointer`);
    await page.mouse.move(5, 5);
    if (process.env.SCREENSHOT_DIR) {
      await page.screenshot({
        path: join(process.env.SCREENSHOT_DIR, `parity-${theme}.png`),
        fullPage: true,
      });
    }
  }

  // At phone width the islands and their actions stay inside the window.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(150);
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: join(process.env.SCREENSHOT_DIR, 'parity-phone.png'),
      fullPage: true,
    });
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(overflow <= 375, `no sideways scroll at phone width (${overflow})`);
  for (const target of [
    personal,
    row('CLAUDE.md').getByRole('button', { name: 'Make this the shared version' }),
  ]) {
    const box = await target.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 375, `fits: ${JSON.stringify(box)}`);
  }
  await page.setViewportSize({ width: 900, height: 900 });

  // A server's dialogue says when each account receives it, never "applied to every account".
  await row('local-db').getByRole('button', { name: 'Make this the shared version' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /added to the shared MCP servers/);
  assert.match(await dialog.innerText(), /once no session runs on that account/);
  assert.doesNotMatch(await dialog.innerText(), /applied to every account/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });

  // Use shared: confirmed in a dialogue, sent once with the digests the owner saw.
  await row('CLAUDE.md').getByRole('button', { name: 'Use shared' }).click();
  dialog = page.getByRole('dialog');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /personal/);
  assert.match(await dialog.innerText(), /what was changed there is lost/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(await requests(), [], 'Cancel sends nothing');
  // An account with no copy only gains the shared one: no warning of a loss.
  await row('agents/review.md').getByRole('button', { name: 'Use shared' }).click();
  dialog = page.getByRole('dialog');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /The shared version is added to personal\./);
  assert.doesNotMatch(await dialog.innerText(), /lost/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });
  await row('CLAUDE.md').getByRole('button', { name: 'Use shared' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Use shared' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(await requests(), [
    {
      method: 'POST',
      path: `${sharedConfig}/reset`,
      body: {
        account_id: 2,
        category: 'claude_md',
        name: 'CLAUDE.md',
        expected_account_sha256: digest('b'),
        expected_shared_sha256: digest('a'),
      },
    },
  ]);
  // The reply is folded into the report (L3): the item is in sync, and nothing is read.
  await page.waitForFunction(
    () =>
      ![...document.querySelectorAll('[data-parity-item]')].some((row) =>
        row.textContent?.includes('CLAUDE.md'),
      ),
  );
  assert.equal(await personal.locator('[data-parity-item]').count(), 6);
  await page.waitForTimeout(300);
  assert.equal(await reads(), 1, 'Use shared folds its reply without a read');

  // A side that changed since the owner looked: refused, read again, never sent again.
  await page.evaluate(() => {
    window.profileParityFixture.state.adoptChanged = true;
  });
  await row('agents/notes.md')
    .getByRole('button', { name: 'Make this the shared version' })
    .click();
  dialog = page.getByRole('dialog');
  // There is no shared file yet, so nothing is replaced.
  assert.match(await dialog.innerText(), /added to the shared folder/);
  assert.doesNotMatch(await dialog.innerText(), /replaces/);
  await dialog.getByRole('button', { name: 'Make this the shared version' }).click();
  await page.getByText(/changed since you looked/).waitFor();
  await page.waitForFunction(() => window.profileParityFixture.parityReads.length === 2);
  const adopts = (await requests()).filter((request) => request.path.endsWith('/adopt'));
  assert.deepEqual(adopts, [
    {
      method: 'POST',
      path: `${sharedConfig}/adopt`,
      body: {
        account_id: 2,
        category: 'agents',
        name: 'agents/notes.md',
        expected_account_sha256: digest('c'),
        expected_shared_sha256: null,
      },
    },
  ]);
  await page.waitForTimeout(500);
  assert.equal((await requests()).filter((r) => r.path.endsWith('/adopt')).length, 1);

  // The panel tray: Refresh reads again. Apply applies and folds its reply in, with no read.
  const tray = panel.getByRole('group', { name: 'Profile accounts actions' });
  await tray.getByRole('button', { name: 'Refresh' }).click();
  await page.waitForFunction(() => window.profileParityFixture.parityReads.length === 3);
  // The read brought the changed CLAUDE.md back.
  await row('CLAUDE.md').waitFor();
  assert.equal(await personal.locator('[data-parity-item]').count(), 7);
  await tray.getByRole('button', { name: 'Apply shared config' }).click();
  await row('agents/review.md').waitFor({ state: 'detached' });
  assert.equal(await personal.locator('[data-parity-item]').count(), 6);
  assert.deepEqual((await requests()).at(-1), {
    method: 'POST',
    path: `${sharedConfig}/apply`,
    body: undefined,
  });
  await page.waitForTimeout(300);
  assert.equal(await reads(), 3, 'Apply folds its reply without a read');

  // Connectors only on request, with the place to manage them.
  assert.equal(await panel.locator('[data-parity-connectors]').count(), 0);
  // While the check runs, a read would replace its answer: every action waits.
  await page.evaluate(() => {
    window.profileParityFixture.state.holdConnectors = true;
  });
  await tray.getByRole('button', { name: 'Check connectors' }).click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[aria-label="Profile accounts actions"] button')].every(
      (button) => button.disabled,
    ),
  );
  for (const name of ['Refresh', 'Apply shared config', 'Check connectors']) {
    assert.equal(await tray.getByRole('button', { name }).isDisabled(), true, `${name} waits`);
  }
  await page.evaluate(() => window.profileParityFixture.releaseConnectors());
  await work.locator('[data-parity-connectors]').waitFor();
  assert.deepEqual((await requests()).at(-1), {
    method: 'POST',
    path: `/api/profiles/${profile}/parity/connectors?agent=claude-code`,
    body: undefined,
  });
  assert.match(await work.locator('[data-parity-connectors]').innerText(), /2 connectors/);
  assert.match(await personal.locator('[data-parity-connectors]').innerText(), /not logged in/i);
  const manage = panel.getByRole('link', { name: 'Manage connectors' });
  assert.equal(await manage.getAttribute('href'), 'https://claude.ai/customize/connectors');

  // Make this the shared version for a server: sent once, with the digests the owner saw.
  await row('local-db').getByRole('button', { name: 'Make this the shared version' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Make this the shared version' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.waitForFunction(() =>
    window.profileParityFixture.requests.at(-1)?.path.endsWith('/adopt'),
  );
  // Its reply lists every account and is folded in: still no read.
  await page.waitForTimeout(300);
  assert.equal(await reads(), 3, 'Make this the shared version folds its reply without a read');
  assert.deepEqual((await requests()).at(-1), {
    method: 'POST',
    path: `${sharedConfig}/adopt`,
    body: {
      account_id: 2,
      category: 'mcp_servers',
      name: 'local-db',
      expected_account_sha256: digest('f'),
      expected_shared_sha256: null,
    },
  });

  // No polling: the reads counted above are all there are.
  const settled = await reads();
  await page.waitForTimeout(1500);
  assert.equal(await reads(), settled, 'The panel never polls');
  // Opening Settings → Accounts asks the host to re-check its accounts once (K21, 28.83).
  assert.deepEqual(
    await page.evaluate(() => window.profileParityFixture.verifies),
    [{ profile_id: profile }],
    'Accounts asks for one re-check',
  );
  assert.deepEqual(errors, []);

  // A host from before the parity route: no panel and no read.
  const old = await browser.newPage({ viewport: { width: 900, height: 900 } });
  old.on('pageerror', (error) => errors.push(error.message));
  old.setDefaultTimeout(10000);
  await old.goto(`${fixture}?protocol=28.53`);
  await old.getByRole('button', { name: 'Add account' }).waitFor();
  await old.waitForTimeout(300);
  assert.equal(await old.getByText('Compare accounts', { exact: true }).count(), 0);
  assert.equal(await old.evaluate(() => window.profileParityFixture.parityReads.length), 0);
  assert.equal(await old.evaluate(() => window.profileParityFixture.verifies.length), 0);
  assert.deepEqual(errors, []);
  console.log('Profile parity panel checks out in both themes.');
} finally {
  await browser.close();
}
