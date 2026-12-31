/* global window -- browser fixture */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
  await page.goto(
    new URL('/e2e/fixtures/ripple.html?live', process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174/')
      .href,
  );
  await page.waitForFunction(() => window.rippleFixture?.messages.some((m) => m.t === 'attach'));
  // A path-shaped label must open its embedded destination in both views.
  await page.evaluate(() => {
    window.rippleFixture.output(
      '\x1b[2J\x1b[H\x1b]8;;file:///outside/notes.md#L9C2\x1b\\src/example.ts\x1b]8;;\x1b\\',
    );
  });
  const screen = page.locator('.xterm-screen');
  const size = await page.evaluate(() =>
    window.rippleFixture.messages.findLast((m) => m.t === 'attach' || m.t === 'resize'),
  );
  const nativePoint = await screen.evaluate((element, size) => {
    const rect = element.getBoundingClientRect();
    return { x: (rect.width / size.cols) * 3, y: rect.height / size.rows / 2 };
  }, size);
  await screen.hover({ position: nativePoint });
  await page.locator('.xterm-cursor-pointer').waitFor();
  await screen.click({ position: nativePoint });
  assert.equal(await page.evaluate(() => window.rippleFixture.openedFiles.length), 0);
  await screen.click({ position: nativePoint, modifiers: ['Meta'] });
  await page.waitForFunction(() => window.rippleFixture.openedFiles.length === 1);
  const embedded = { kind: 'file', path: 'notes.md', root: '/outside', line: 9, column: 2 };
  assert.deepEqual(await page.evaluate(() => window.rippleFixture.openedFiles.at(-1)), embedded);

  await page.evaluate(() => window.rippleFixture.enable(true));
  const label = page
    .locator('.ripple-prose')
    .getByRole('link', { name: 'src/example.ts', exact: true });
  await label.click({ modifiers: ['ControlOrMeta'] });
  await page.waitForFunction(() => window.rippleFixture.openedFiles.length === 2);
  assert.deepEqual(await page.evaluate(() => window.rippleFixture.openedFiles.at(-1)), embedded);

  // Reply rows captured from codex-cli 0.172.0 resuming the same Markdown
  // through --remote, first with tui_workspace enabled and then disabled.
  const reader = page.locator('.ripple-prose');
  await page.evaluate(() =>
    window.rippleFixture.output(
      '\x1b[2J\x1b[17;1H\x1b[2m• \x1b[22m\x1b[4mFull PDF\x1b[17;12H\x1b[24m·\x1b[17;14H\x1b[4m\x1b]8;;https://example.org/puddle-control\x07Web control\x1b]8;;\x07\x1b[24m',
    ),
  );
  await reader.getByText('Full PDF', { exact: true }).waitFor();
  assert.equal(await reader.getByRole('link', { name: 'Full PDF' }).count(), 0);
  assert.equal(
    await reader.getByRole('link', { name: 'Web control' }).getAttribute('href'),
    'https://example.org/puddle-control',
  );
  await page.evaluate(() =>
    window.rippleFixture.output(
      '\x1b[2J\x1b[25;1H\x1b[2m• \x1b[22mFull\x1b[25;8HPDF\x1b[25;12H(report.pdf)\x1b[25;25H·\x1b[25;27H\x1b[4m\x1b]8;;https://example.org/puddle-control\x07Web control\x1b]8;;\x07\x1b[24m',
    ),
  );
  await reader
    .getByRole('link', { name: 'report.pdf', exact: true })
    .click({ modifiers: ['ControlOrMeta'] });
  await page.waitForFunction(() => window.rippleFixture.openedFiles.at(-1)?.path === 'report.pdf');

  const recording = '實驗紀錄!/Cafe\u0301 結果/第 108 次 📹.mp4';
  await page.evaluate((path) => {
    window.rippleFixture.enable(false);
    window.rippleFixture.output('\x1b[2J\x1b[HWatch (@ ' + path + ')');
  }, recording);
  await reader.waitFor({ state: 'hidden' });
  const recordingPoint = await screen.evaluate((element, size) => {
    const rect = element.getBoundingClientRect();
    return { x: (rect.width / size.cols) * 12, y: rect.height / size.rows / 2 };
  }, size);
  await screen.hover({ position: recordingPoint });
  await page.locator('.xterm-cursor-pointer').waitFor();
  await screen.click({ position: recordingPoint, modifiers: ['Meta'] });
  await page.waitForFunction(
    (path) => window.rippleFixture.openedFiles.at(-1)?.path === path,
    recording,
  );

  const previousOpens = await page.evaluate(() => window.rippleFixture.openedFiles.length);
  await page.evaluate(() => window.rippleFixture.enable(true));
  await reader.getByRole('link', { name: /^實驗紀錄!\// }).click({ modifiers: ['ControlOrMeta'] });
  await page.waitForFunction(
    (count) => window.rippleFixture.openedFiles.length === count + 1,
    previousOpens,
  );
  assert.equal(await page.evaluate(() => window.rippleFixture.openedFiles.at(-1)?.path), recording);
} finally {
  await browser.close();
}
