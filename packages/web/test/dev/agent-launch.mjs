/* global window, document, performance */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(
    new URL('/test/dev/workspace-fixture.html', process.env.PREVIEW_URL ?? 'http://localhost:5174/')
      .href,
  );
  await page.waitForSelector('.monaco-editor');
  await page.evaluate(() => window.workspaceFixture.releaseProjects());
  await page.waitForFunction(() => window.workspaceFixture.state().layout_mode === 'project');
  await page.evaluate(() => {
    window.workspaceFixture.hold('POST', '/api/sessions');
    window.workspaceFixture.action('session.newAgent');
    document.addEventListener('submit', () => performance.mark('launch-submit'), {
      once: true,
      capture: true,
    });
    document.addEventListener('focusin', function onFocus(event) {
      if (event.target.getAttribute('aria-label') !== 'Agent draft') return;
      performance.measure('launch-to-focus', 'launch-submit');
      document.removeEventListener('focusin', onFocus);
    });
  });
  await page.getByRole('button', { name: 'Start agent' }).click();
  const draft = page.getByRole('textbox', { name: 'Agent draft' });
  await draft.waitFor();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === 'Agent draft',
  );
  console.log(
    'Submit to draft focus (ms)',
    await page.evaluate(() => performance.getEntriesByName('launch-to-focus')[0].duration),
  );
  await page.getByRole('dialog', { includeHidden: true }).waitFor({ state: 'detached' });
  assert.equal(await draft.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.type('first line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second line');
  assert.equal(await draft.inputValue(), 'first line\nsecond line');
  await page.evaluate(() => window.workspaceFixture.release('POST', '/api/sessions'));
  await page.getByRole('button', { name: 'Insert', exact: true }).waitFor();
  assert.equal(await draft.inputValue(), 'first line\nsecond line');
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await page.getByText('Wait for the agent prompt', { exact: false }).waitFor();
  assert.equal(await draft.inputValue(), 'first line\nsecond line');
  await page.waitForFunction(() =>
    window.workspaceFixture.terminalMessages.some((m) => m.t === 'attach'),
  );
  const target = await page.evaluate(() => window.workspaceFixture.readyAgent());
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.xterm-rows')).some((el) =>
      el.textContent.includes('Ready'),
    ),
  );
  await page.getByRole('button', { name: 'Insert', exact: true }).click();
  await draft.waitFor({ state: 'hidden' });
  assert.equal(
    await page.evaluate(
      () =>
        window.workspaceFixture.requests.filter(
          (r) => r.method === 'POST' && r.path === '/api/sessions',
        ).length,
    ),
    1,
  );
  const writes = await page.evaluate(() =>
    window.workspaceFixture.terminalMessages.filter((m) => m.t === 'stdin'),
  );
  assert.deepEqual(
    writes.map((m) => [m.session, m.data]),
    [[target, '\x1b[200~first line\rsecond line\x1b[201~']],
  );
  await page.evaluate(() => {
    window.workspaceFixture.rejectLaunch();
    window.workspaceFixture.hold('POST', '/api/sessions');
    window.workspaceFixture.action('session.newAgent');
  });
  await page.getByRole('button', { name: 'Start agent' }).click();
  await draft.fill('retain through a rejected launch');
  await page.evaluate(() => window.workspaceFixture.release('POST', '/api/sessions'));
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByRole('button', { name: 'Discard', exact: true }).waitFor();
  assert.equal(await draft.inputValue(), 'retain through a rejected launch');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
