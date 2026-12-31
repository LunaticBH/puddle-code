/* global window */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { ReplayHistory } from '../../../daemon/dist/ws/history.js';
import { RuntimeBufferBudget } from '../../../daemon/dist/runtime/resources/budget.js';

const require = createRequire(import.meta.url);
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
    contents: `
      import { Terminal } from '@xterm/xterm';
      import { SerializeAddon } from '@xterm/addon-serialize';
      import { ScrollPreview } from './src/features/terminal/scroll/preview';
      import { TerminalHistory } from './src/features/terminal/scroll/history';
      const write = (terminal, text) => new Promise(resolve => terminal.write(text, resolve));
      const create = () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const terminal = new Terminal({ cols: 80, rows: 24, scrollback: 20000, allowProposedApi: true });
        terminal.open(container);
        const codec = new SerializeAddon();
        terminal.loadAddon(codec);
        return { terminal, codec };
      };
      const full = create();
      const { terminal, codec } = create();
      const requests = [];
      const history = new TerminalHistory(terminal, id => requests.push(id), () => {});
      Object.assign(window, {
        async canonical() {
          await write(full.terminal, Array.from({length: 2000}, (_,i) =>
            '\\x1b[1;38;2;24;0;' + i % 255 + 'mrow ' + i + ' 界 ' + 'content '.repeat(1+i%20)
          ).join('\\r\\n') + '\\x1b[0m\\r\\n$ ');
          return full.codec.serialize();
        },
        async load({data, before}) {
          history.reset(before);
          await write(terminal, data);
          history.ready();
          await Promise.all([terminal, full.terminal].map(t => write(t, 'live output')));
          terminal.scrollToTop();
          await new Promise(r => setTimeout(r, 60));
          terminal.select(0, 0, 4);
          history.more();
          return requests.shift();
        },
        async older({id, data, before}) {
          const visible = () => {
            const b = terminal.buffer.active;
            return b.getLine(b.viewportY).translateToString(true);
          };
          const line = visible();
          const selected = terminal.getSelection();
          await history.receive(id, data, before);
          await new Promise(r => setTimeout(r, 20));
          if (line !== visible()) throw new Error('Viewport jumped: ' + line + ' -> ' + visible());
          if (!selected || selected !== terminal.getSelection()) throw new Error('Selection moved');
          history.search(true);
          return requests.shift();
        },
        async localScroll() {
          const {terminal:t}=create();
          t.element.scrollIntoView();
          const preview=new ScrollPreview(t);
          const paint = async start => {
            const screen = Array.from({length:12}, (_,i)=>'line '+(i+start)).join('\\r\\n');
            await write(t,'\\x1b[H\\x1b[2J'+screen);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          };
          await write(t,'\\x1b[?1049h\\x1b[?25l');
          await paint(10);
          preview.input('\\x1b[<64;10;8M',true);
          await paint(9);
          preview.input('\\x1b[<65;10;8M',true);
          const rows = () => t.element.querySelectorAll('.xterm-rows');
          const hint=rows()[1];
          if (!hint || hint.firstChild.textContent.trim() !== 'line 10' ||
              t.buffer.active.getLine(0).translateToString(true) !== 'line 9') throw new Error('Missing display-only scroll hint '+JSON.stringify({size:preview.known.size,rows:rows().length,text:hint?.firstChild?.textContent,line:t.buffer.active.getLine(0).translateToString(true),real:rows()[0]?.firstChild?.textContent}));
          await paint(11);
          if (rows().length!==1 || rows()[0].firstChild.textContent.trim() !== 'line 11') throw new Error('Stale scroll hint');
          preview.dispose();
          t.dispose();
        },
        async alternate() {
          await write(full.terminal, '\\x1b[?1049h\\x1b[Hfullscreen\\x1b[7;11Hcursor\\x1b[?1002h\\x1b[?1006h');
          return full.codec.serialize();
        },
        async checkAlternate({data, before}) {
          history.search(false);
          history.reset(before);
          terminal.reset();
          await write(terminal, data);
          history.ready();
          history.gesture();
          const screen = t => {
            const b = t.buffer.active;
            return [b.type, b.cursorX, b.cursorY, t.modes.mouseTrackingMode,
              ...Array.from({length: t.rows}, (_, i) => b.getLine(i).translateToString(true))];
          };
          if (requests.length || JSON.stringify(screen(terminal)) !== JSON.stringify(screen(full.terminal))) {
            throw new Error('Alternate screen, cursor or mouse state differs');
          }
          await write(terminal, '\\x1b[?1049l');
          terminal.scrollToTop();
          history.gesture();
          return requests.shift();
        },
        async clearWhileDetached() {
          history.reset('old-page');
          await write(terminal, 'a\\r\\nb\\r\\n'.repeat(80));
          history.markOrigin();
          await write(terminal, '\\x1b[3J');
          history.ready();
          history.search(true);
          if (!history.invalidated || requests.length) throw new Error('Cleared history was revived');
        },
        async detached({id, data, before}) {
          const pending = history.receive(id, data, before);
          history.reset();
          terminal.reset();
          await write(terminal, 'new session');
          await pending;
          return codec.serialize();
        },
        compare() {
          const expected = full.codec.serialize();
          const result = codec.serialize();
          const index = Array.from({length:expected.length}, (_, i) => i).find(i => expected[i] !== result[i]);
          return result === expected ? true : {index, expected: expected.slice(index-15,index+100), actual: result.slice(index-15,index+100)};
        }
      });
    `,
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent('<body></body>');
  await page.addStyleTag({
    content: readFileSync(require.resolve('@xterm/xterm/css/xterm.css'), 'utf8'),
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const canonical = await page.evaluate(() => window.canonical());
  const history = ReplayHistory.create(
    canonical,
    24,
    new RuntimeBufferBudget({ bytes: 4 * 1024 * 1024, count: 1 }),
  );
  const initial = history.initial();
  assert.ok(initial.data.length < canonical.length / 10);
  let request = await page.evaluate((replay) => window.load(replay), initial);
  let pages = 0;
  while (request) {
    const chunk = history.take(request);
    assert.ok(chunk);
    request = await page.evaluate((value) => window.older(value), chunk);
    pages++;
  }
  assert.ok(pages > 5);
  assert.equal(await page.evaluate(() => window.compare()), true);
  await page.evaluate(() => window.localScroll());
  const alternate = ReplayHistory.create(
    await page.evaluate(() => window.alternate()),
    24,
    new RuntimeBufferBudget({ bytes: 4 * 1024 * 1024, count: 1 }),
  );
  const altRequest = await page.evaluate(
    (replay) => window.checkAlternate(replay),
    alternate.initial(),
  );
  const stalePage = alternate.take(altRequest);
  assert.ok(stalePage);
  assert.equal(await page.evaluate((value) => window.detached(value), stalePage), 'new session');
  await page.evaluate(() => window.clearWhileDetached());
  console.log({ canonical: canonical.length, initial: initial.data.length, pages });
} finally {
  await browser.close();
}
