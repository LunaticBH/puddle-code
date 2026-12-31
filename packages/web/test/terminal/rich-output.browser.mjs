/* global window, Blob */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

const require = createRequire(import.meta.url);
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
    contents: `
      import { createElement, Profiler } from 'react';
      import { createRoot } from 'react-dom/client';
      import { Terminal } from '@xterm/xterm';
      import { TerminalRichOutput } from './src/features/terminal/rich-output/TerminalRichOutput';
      import { applyTheme } from './src/lib/appearance/theme';
      import { downloadBlob } from './src/lib/download-blob';
      const terminal = new Terminal({ cols: 80, rows: 24, cursorBlink: false, allowProposedApi: true });
      terminal.open(document.getElementById('terminal'));
      window.commits = 0;
      createRoot(document.getElementById('react')).render(createElement(Profiler, {
        id: 'rich-output', onRender: () => window.commits++
      }, createElement(TerminalRichOutput, { terminal })));
      Object.assign(window, { terminal, applyTheme, downloadBlob });
    `,
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  // Measure the real projection component, independent of diagram rendering cost.
  plugins: [
    {
      name: 'block-observer',
      setup(builder) {
        builder.onResolve({ filter: /\/TerminalRichBlock$/ }, () => ({
          path: 'block',
          namespace: 'fixture',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
          contents:
            "import { createElement } from 'react'; export function TerminalRichBlock(props) { window.lastBlock = props; return createElement('div'); }",
        }));
      },
    },
  ],
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  await page.route('http://terminal.test/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div id="terminal"></div><div id="react"></div>',
    }),
  );
  await page.goto('http://terminal.test/');
  await page.clock.install();
  await page.addStyleTag({
    content: readFileSync(require.resolve('@xterm/xterm/css/xterm.css'), 'utf8'),
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const write = async (text) => {
    await page.evaluate((value) => {
      window.writeComplete = false;
      window.terminal.write(value, () => {
        window.writeComplete = true;
      });
    }, text);
    await expect
      .poll(async () => {
        assert.deepEqual(errors, [], 'rich-output fixture page errors');
        await page.clock.runFor(100);
        return page.evaluate(() => window.writeComplete);
      })
      .toBe(true);
    // Finish the debounce, animation frame and React update before measuring
    // commits; a fixed wall-clock sleep can sample the previous write's work.
    await page.clock.runFor(500);
  };
  await write('Synthetic text');
  await write('\x1b[10;1Hspinner |');
  const emptyBefore = await page.evaluate(() => window.commits);
  for (const spinner of ['/', '-', '\\']) await write('\x1b[10;9H' + spinner);
  assert.equal(
    await page.evaluate(() => window.commits),
    emptyBefore,
    'Empty projections do not commit on spinner output',
  );
  await write('\x1b[1;1H\x1b[2K$$x^2');
  assert.equal(await page.evaluate(() => window.lastBlock), undefined);
  await write('$$');
  await expect.poll(() => page.evaluate(() => window.lastBlock?.block.source)).toBe('x^2');
  await write('\x1b[10;9H|');
  const richBefore = await page.evaluate(() => window.commits);
  for (const spinner of ['/', '-']) await write('\x1b[10;9H' + spinner);
  assert.equal(
    await page.evaluate(() => window.commits),
    richBefore,
    'Equal rich projections do not commit on spinner output',
  );
  await write('\x1b[1;1H\x1b[2K$$y^2$$');
  await expect.poll(() => page.evaluate(() => window.lastBlock?.block.source)).toBe('y^2');
  await page.evaluate(() => window.terminal.select(0, 0, 2));
  await expect(page.locator('.xterm-screen > div').last()).toHaveCSS('visibility', 'hidden');
  await page.evaluate(() => {
    window.terminal.clearSelection();
    window.applyTheme('light');
  });
  await expect.poll(() => page.evaluate(() => window.lastBlock?.theme)).toBe('light');

  // Exercise the shared download lifecycle with a real browser download.
  await page.evaluate(() => {
    window.revoked = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => {
      window.revoked.push(url);
      revoke(url);
    };
  });
  const downloading = page.waitForEvent('download');
  await page.evaluate(() => window.downloadBlob(new Blob(['synthetic download']), 'synthetic.txt'));
  const download = await downloading;
  assert.equal(download.suggestedFilename(), 'synthetic.txt');
  assert.equal(await page.locator('a[download]').count(), 0);
  assert.equal(await page.evaluate(() => window.revoked.length), 0);
  await page.clock.fastForward(60_001);
  assert.equal(await page.evaluate(() => window.revoked.length), 1);
  assert.equal(await download.failure(), null);
  assert.deepEqual(errors, []);
  console.log(
    'Rich-output commit suppression, source updates, selection/theme and download cleanup pass.',
  );
} finally {
  await browser.close();
}
