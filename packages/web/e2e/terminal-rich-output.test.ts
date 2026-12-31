import { test, expect } from '@playwright/test';
import { build, preview, type PreviewServer } from 'vite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {} from './fixtures/terminal-rich-output';

test.use({ viewport: { width: 1100, height: 750 } });
test.setTimeout(30_000);
let directory: string;
let server: PreviewServer;
let origin: string;
test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'puddle-terminal-rich-'));
  const root = fileURLToPath(new URL('../', import.meta.url));
  // Vite's build and preview set NODE_ENV. Restore it before another fixture
  // starts a dev server in this worker, or React Refresh loses its preamble.
  const previousNodeEnv = process.env.NODE_ENV;
  try {
    await build({
      root,
      configFile: join(root, 'vite.build.config.ts'),
      logLevel: 'error',
      build: {
        outDir: directory,
        emptyOutDir: true,
        rollupOptions: { input: join(root, 'e2e/fixtures/terminal-rich-output.html') },
      },
    });
    server = await preview({
      root,
      configFile: false,
      build: { outDir: directory },
      preview: { host: '127.0.0.1', port: 0 },
    });
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture port');
    origin = `http://127.0.0.1:${address.port}`;
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
test.afterAll(async () => {
  await server?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
test.beforeEach(async ({ page }) => {
  await page.goto(`${origin}/e2e/fixtures/terminal-rich-output.html`);
  await page.waitForFunction(() => !!window.richTerminal);
});

const diagram =
  'flowchart TB\r\n  U[User]\r\n\r\n  subgraph APP[Application]\r\n    A[Chat and history]\r\n    H[Model and observations]\r\n    A <--> H\r\n  end\r\n\r\n  U <--> A\r\n\r\n';
const equation = '$$\r\nJ\\dddot e+(b+K_D)\\ddot e+K_P\\dot e+K_Ie=0.\r\n$$\r\n';

test('renders diagrams and equations directly in their source rows, with theme changes', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(
    (text) => window.richTerminal.write(text),
    diagram + equation + '\r\nReady > ',
  );
  const blocks = page.locator('[data-terminal-rich-block][data-rendered="true"]');
  await expect(blocks).toHaveCount(2);
  await expect(page.locator('[data-terminal-rich-block="mermaid"] svg.flowchart')).toBeVisible();
  const title = await page.locator('svg.flowchart .cluster-label').boundingBox();
  const node = await page
    .locator('svg.flowchart g.node')
    .filter({ hasText: 'Chat and history' })
    .boundingBox();
  expect(title!.y + title!.height).toBeLessThanOrEqual(node!.y);
  const user = await page.locator('svg.flowchart g.node').filter({ hasText: 'User' }).boundingBox();
  const cluster = await page.locator('svg.flowchart g.cluster > rect').boundingBox();
  expect(user!.y + user!.height).toBeLessThanOrEqual(cluster!.y);
  await expect(page.getByRole('math')).toBeVisible();
  const before = await page.evaluate(() => window.richTerminal.text());
  const contentFits = await blocks.evaluateAll((blocks) =>
    blocks.every((block) => {
      const frame = block.getBoundingClientRect();
      const content = block.firstElementChild!.getBoundingClientRect();
      return content.width <= frame.width + 1 && content.height <= frame.height + 1;
    }),
  );
  expect(contentFits).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('terminal-rich-light.png') });
  await page.evaluate(() => window.richTerminal.theme('dark'));
  await expect(blocks).toHaveCount(2);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => window.richTerminal.text())).toBe(before);
  await page.screenshot({ path: testInfo.outputPath('terminal-rich-dark.png') });
  expect(errors).toEqual([]);
});

for (const mobile of [false, true]) {
  test.describe(mobile ? 'phone terminal' : 'desktop terminal', () => {
    if (mobile) test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    test('translucent maths hides just its source cells over the wallpaper', async ({
      page,
    }, testInfo) => {
      await page.evaluate((mobile) => {
        if (mobile) window.richTerminal.resize(36);
        document.documentElement.dataset.translucentPanels = 'true';
        document.body.style.backgroundImage = 'linear-gradient(90deg, #486578, #b5be94)';
        return window.richTerminal.write('Before $x^2$ after');
      }, mobile);
      const block = page.locator('[data-terminal-rich-block="math"]');
      await expect(block).toHaveAttribute('data-rendered', 'true');
      await expect(block).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      const rows = page.locator('.xterm-rows');
      // Screenshots wait for fonts themselves, but their clip rectangle must
      // also be measured after font loading and source masking have settled.
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await expect(rows).not.toHaveCSS('clip-path', 'none');
      const box = (await block.boundingBox())!;
      // A fractional CSS edge straddles a device pixel. Compare only whole
      // pixels inside each region so antialiasing outside it is not included.
      const pixelsInside = (rect: typeof box) => ({
        x: Math.ceil(rect.x),
        y: Math.ceil(rect.y),
        width: Math.floor(rect.x + rect.width) - Math.ceil(rect.x),
        height: Math.floor(rect.y + rect.height) - Math.ceil(rect.y),
      });
      // Compare the paper behind the typeset glyphs with the bare pane at the
      // same pixels. Neighbouring prose must keep its normal native rendering.
      const style = '[data-terminal-rich-block] { opacity: 0 !important }';
      const paper = await page.screenshot({ clip: pixelsInside(box), style });
      const bare = await page.screenshot({
        clip: pixelsInside(box),
        style: style + '.xterm-rows { visibility: hidden }',
      });
      if (!paper.equals(bare)) {
        await testInfo.attach('masked-source', { body: paper, contentType: 'image/png' });
        await testInfo.attach('bare-pane', { body: bare, contentType: 'image/png' });
      }
      expect(paper.equals(bare)).toBe(true);
      const prefix = { ...box, x: box.x - box.width, width: box.width };
      const prose = await page.screenshot({ clip: pixelsInside(prefix) });
      expect(
        prose.equals(
          await page.screenshot({
            clip: pixelsInside(prefix),
            style: '.xterm-rows { clip-path: none !important }',
          }),
        ),
      ).toBe(true);
      if (mobile) await block.tap();
      else await block.click();
      await expect(block).toHaveAttribute('data-rendered', 'false');
      await expect(block).toHaveText(/\$x\^2\$/);
      await page.evaluate(() => window.richTerminal.select(7, 0, 5));
      await expect(rows).toHaveCSS('clip-path', 'none');
      expect(await page.evaluate(() => window.richTerminal.selection())).toBe('$x^2$');
    });
  });
}

test('source toggles and local selection expose the original terminal text', async ({ page }) => {
  await page.evaluate((text) => window.richTerminal.write(text), equation);
  const block = page.locator('[data-terminal-rich-block="math"]');
  await expect(block).toHaveAttribute('data-rendered', 'true');
  await page.locator('.xterm-screen').hover();
  await page.getByRole('button', { name: 'Show terminal source' }).click();
  await expect(block).toHaveAttribute('data-rendered', 'false');
  await page.getByRole('button', { name: 'Render LaTeX' }).click();
  await expect(block).toHaveAttribute('data-rendered', 'true');
  await page.evaluate(() => window.richTerminal.select(0, 1, 12));
  await expect(page.getByRole('math')).toBeHidden();
  expect(await page.evaluate(() => window.richTerminal.selection())).toBe('J\\dddot e+(b');
  await page.evaluate(() => window.richTerminal.clearSelection());
  await expect(page.getByRole('math')).toBeVisible();
});

test('inline maths fits the cells at a readable size next to terminal prose', async ({ page }) => {
  await page.evaluate(() => window.richTerminal.write('Fix xᵢ in the programme.'));
  const block = page.locator('[data-terminal-rich-block="math"]');
  await expect(block).toHaveAttribute('data-rendered', 'true');
  await page.evaluate(() => document.fonts.ready);
  const metrics = await block.evaluate((frame) => {
    const body = frame.firstElementChild!;
    const katex = body.querySelector('.katex')!;
    return {
      mathFont:
        parseFloat(getComputedStyle(katex).fontSize) *
        new DOMMatrix(getComputedStyle(body).transform).a,
      terminalFont: parseFloat(getComputedStyle(frame).fontSize),
      frameHeight: frame.getBoundingClientRect().height,
      bodyHeight: body.getBoundingClientRect().height,
    };
  });
  expect(metrics.mathFont).toBeGreaterThan(metrics.terminalFont * 1.05);
  expect(metrics.bodyHeight).toBeLessThanOrEqual(metrics.frameHeight + 1);
});

test('maths retains ANSI backgrounds and their ink through attribute-only redraws', async ({
  page,
}) => {
  const block = page.locator('[data-terminal-rich-block="math"]');
  const fill = page.locator('.xterm-rows span').filter({ hasText: '$' }).first();
  await page.evaluate(() => window.richTerminal.write('Before \x1b[30;42m$x^2$\x1b[0m after'));
  await expect(block).toHaveAttribute('data-rendered', 'true');
  const green = await fill.evaluate((span) => getComputedStyle(span).backgroundColor);
  await expect(block).toHaveCSS('background-image', new RegExp(green.replace(/[()]/g, '\\$&')));
  await expect(block.getByRole('math')).toHaveCSS(
    'color',
    await fill.evaluate((span) => getComputedStyle(span).color),
  );

  await page.evaluate(() =>
    window.richTerminal.write('\rBefore \x1b[30;42m$x\x1b[97;44m^2$\x1b[0m after'),
  );
  await expect(block).toHaveCSS('background-image', /linear-gradient.*linear-gradient/);

  await page.evaluate(() =>
    window.richTerminal.write('\rBefore \x1b[97;48;2;40;50;60m$x^2$\x1b[0m after'),
  );
  await expect(block).toHaveCSS('background-image', /rgb\(40, 50, 60\)/);
  await expect(block).toHaveAttribute('data-rendered', 'true');
  await block.click();
  await expect(block).toHaveText(/\$x\^2\$/);
  await expect(block).toHaveCSS('background-image', /rgb\(40, 50, 60\)/);
});

test('incomplete output stays literal and overwritten output loses its overlay', async ({
  page,
}) => {
  await page.evaluate(() => window.richTerminal.write('$$\r\nx^2\r\n'));
  await expect(page.locator('[data-terminal-rich-block]')).toHaveCount(0);
  await page.evaluate(() => window.richTerminal.write('$$'));
  await expect(page.getByRole('math')).toBeVisible();
  await page.evaluate(() => window.richTerminal.write('\x1b[2J\x1b[HReady > '));
  await expect(page.locator('[data-terminal-rich-block]')).toHaveCount(0);
  await page.locator('.xterm-screen').click({ position: { x: 80, y: 10 } });
  await page.keyboard.type('hello');
  expect(await page.evaluate(() => window.richTerminal.input.join(''))).toContain('hello');
});

test('unrelated TUI redraws retain existing maths while new blocks appear', async ({ page }) => {
  await page.evaluate((text) => window.richTerminal.write(text), equation);
  await expect(page.getByRole('math')).toBeVisible();
  for (let index = 0; index < 8; index++) {
    await page.evaluate(async (index) => {
      await window.richTerminal.write(`\x1b[10;1HWorking ${index}`);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }, index);
    expect(await page.getByRole('math').isVisible()).toBe(true);
  }
  await page.evaluate(() => window.richTerminal.write('\x1b[5;1H$$y^2$$\r\n'));
  await expect(page.getByRole('math')).toHaveCount(2);
});

test('normal scrollback and alternate screens keep independent overlays', async ({ page }) => {
  await page.evaluate((text) => window.richTerminal.write(text), equation);
  await expect(page.getByRole('math')).toBeVisible();
  await page.evaluate(() => window.richTerminal.write('\x1b[?1049hAlternate application'));
  await expect(page.locator('[data-terminal-rich-block]')).toHaveCount(0);
  await page.evaluate(() => window.richTerminal.write('\x1b[?1049l'));
  await expect(page.getByRole('math')).toBeVisible();
  await page.evaluate(() => window.richTerminal.write('\r\n'.repeat(45)));
  await expect(page.locator('[data-terminal-rich-block]')).toHaveCount(0);
  await page.evaluate(() => window.richTerminal.scroll(1));
  await expect(page.getByRole('math')).toBeVisible();
});

test('wide glyphs and resize reflow retain the source cell coordinates', async ({ page }) => {
  await page.evaluate(() =>
    window.richTerminal.write('日本語 🌊 $x^2$\r\n$$abcdefghijklmno$$\r\n'),
  );
  await expect(page.getByRole('math')).toHaveCount(2);
  const first = page.locator('[data-terminal-rich-block]').first();
  const left = await first.evaluate((node) => (node as HTMLElement).offsetLeft);
  const screen = await page.locator('.xterm-screen').boundingBox();
  // xterm's default Unicode table gives the three CJK glyphs two cells each
  // and this emoji one; neither JavaScript UTF-16 length nor glyph count fits.
  expect(left).toBeCloseTo((screen!.width / 100) * 9, 0);
  await page.evaluate(() => window.richTerminal.resize(12));
  await expect(page.locator('[data-terminal-rich-block][data-rendered="true"]')).toHaveCount(1);
  await page.evaluate(() => window.richTerminal.resize(100));
  await expect(page.locator('[data-terminal-rich-block][data-rendered="true"]')).toHaveCount(2);
});

test('invalid and untrusted source remains inert', async ({ page }) => {
  await page.evaluate(() =>
    window.richTerminal.write(
      '```mermaid\r\nflowchart TB\r\n  A[broken\r\n```\r\n$$\\frac{$$\r\n$\\href{javascript:alert(1)}{x}$',
    ),
  );
  await expect(page.locator('[data-terminal-rich-block="mermaid"] button')).toHaveAttribute(
    'title',
    /Unable to render/,
  );
  await expect(page.locator('[data-terminal-rich-block="mermaid"]')).toHaveAttribute(
    'data-rendered',
    'false',
  );
  expect(await page.locator('[data-terminal-rich-block] a').count()).toBe(0);
  expect(await page.locator('[data-terminal-rich-block] img').count()).toBe(0);
});
