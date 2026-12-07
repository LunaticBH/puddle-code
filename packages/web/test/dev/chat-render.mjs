/* global document, getComputedStyle, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { contrastRatio } from '../../scripts/contrast.mjs';

// The read-only chat (chat-mode C9, SPEC §8) against the preview's synthetic transcript: turns
// labelled You and Claude, a long reply with a table, maths, a Mermaid diagram and code, markup
// shown as text, only http(s) links, secondary lines for everything that is not prose, in both
// themes at desktop and phone widths. Set SCREENSHOT_DIR to keep one picture per theme and width.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
try {
  for (const [width, height, label] of [
    [1280, 800, 'desktop'],
    [390, 844, 'phone'],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(new URL('/test/dev/chat-fixture.html', base).href);

    const pane = page.locator('[data-chat-pane]');
    await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
    const reply = page.locator('[data-chat-item="long-think"]');
    await reply.waitFor();
    // Claude's prose renderer loads in its own chunk. Until then the source shows as plain text.
    await reply.locator('[data-chat-prose]').waitFor();
    assert.equal(await pane.locator('[data-chat-prose-loading]').count(), 0);

    // Turns are articles named for who speaks, and the owner's text keeps its line breaks.
    assert.ok((await page.getByRole('article', { name: 'You' }).count()) >= 40);
    assert.ok((await page.getByRole('article', { name: 'Claude' }).count()) >= 40);
    const question = page.locator('[data-chat-item="u-long"]');
    assert.match(await question.innerText(), /diagram\nand explain it\./);

    // The long reply: a table, maths, code, and the diagram rendered as SVG.
    assert.equal(await reply.locator('table tbody tr').count(), 3);
    assert.ok((await reply.locator('.katex').count()) >= 2, 'inline and display maths typeset');
    // KaTeX's stylesheet is loaded, so the glyphs are laid out in KaTeX's own fonts.
    assert.match(
      await reply
        .locator('.katex')
        .first()
        .evaluate((element) => getComputedStyle(element).fontFamily),
      /KaTeX_Main/,
    );
    // A code block renders through the chat's own block (C14), with its language and Copy.
    assert.equal(
      await reply.locator('[data-chat-code][data-chat-code-language="ts"] pre').count(),
      1,
    );
    await reply.locator('.mermaid-diagram svg').waitFor();

    // Markup is shown as text, nothing loads, and only http(s) targets are links.
    assert.equal(await pane.locator('script, img, iframe, b').count(), 0);
    assert.match(await reply.innerText(), /<script>alert\(1\)<\/script>/);
    assert.match(await reply.innerText(), /<b>bold tags<\/b>/);
    const hrefs = await pane
      .locator('a[href]')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    assert.ok(hrefs.length > 0);
    for (const href of hrefs) assert.match(href, /^(https?:|#)/, `link ${href}`);
    const guide = reply.locator('a[href="https://example.com/layout"]');
    assert.equal(await guide.getAttribute('target'), '_blank');
    assert.equal(await guide.getAttribute('rel'), 'noopener noreferrer');

    // Everything that is not prose is one secondary line, never dropped. Text content, not
    // innerText: turns off screen skip rendering (C15), and innerText leaves skipped text out.
    const lineOf = async (id) =>
      (await page.locator(`[data-chat-item="${id}"]`).textContent()).trim();
    assert.equal(await lineOf('a1-read'), 'Used Read, Glob');
    assert.equal(await lineOf('k1'), 'Conversation compacted');
    assert.equal(await lineOf('c1'), '/cost');
    assert.ok((await page.getByText('Thought for 1.2 s').count()) >= 1);

    // It opened at the newest messages and stayed there after the diagram and maths changed the
    // layout: the bottom of the conversation is in view.
    await page.waitForFunction(
      () => {
        const element = document.querySelector('[data-chat-pane]');
        return (
          element.scrollTop > 0 &&
          element.scrollTop + element.clientHeight >= element.scrollHeight - 2
        );
      },
      undefined,
      { timeout: 2000 },
    );

    // The column stays narrow and nothing scrolls sideways.
    const log = page.getByRole('log', { name: 'Conversation' });
    const logBox = await log.boundingBox();
    const rem = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    assert.ok(logBox && logBox.width <= 46 * rem, `column ${logBox?.width}px at ${rem}px`);
    const overflow = await page.evaluate(() => ({
      page: document.scrollingElement.scrollWidth - window.innerWidth,
      pane: (() => {
        const element = document.querySelector('[data-chat-pane]');
        return element.scrollWidth - element.clientWidth;
      })(),
    }));
    assert.ok(overflow.page <= 0 && overflow.pane <= 0, `overflow ${JSON.stringify(overflow)}`);

    for (const theme of ['light', 'dark']) {
      // The diagram renders again in the new theme's colours: a new drawing replaces the one
      // marked here, and its nodes are filled with the new theme's elevated colour.
      await reply
        .locator('.mermaid-diagram svg')
        .evaluate((element) => element.setAttribute('data-stale-drawing', ''));
      await page.evaluate((value) => window.chatFixture.theme(value), theme);
      await reply.locator('.mermaid-diagram svg:not([data-stale-drawing])').waitFor();
      assert.equal(await reply.locator('[data-stale-drawing]').count(), 0);
      // Let the secondary lines' colour transition finish. The line read below is brought into
      // view first: a turn off screen skips rendering (C15), and its transition waits until shown.
      await page
        .locator('[data-chat-item="k1"]')
        .evaluate((element) => element.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(300);
      const colours = await page.evaluate(() => {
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
        const token = (name) =>
          hex(getComputedStyle(document.documentElement).getPropertyValue(name));
        const user = document.querySelector('[data-chat-item="u-long"]');
        const prose = document.querySelector('[data-chat-item="long-think"] [data-chat-prose] p');
        const secondary = document.querySelector('[data-chat-item="k1"]');
        const ground = document.querySelector('main');
        const node = document.querySelector(
          '[data-chat-item="long-think"] .mermaid-diagram svg .node rect, [data-chat-item="long-think"] .mermaid-diagram svg .node path',
        );
        return {
          diagramFill: node ? hex(getComputedStyle(node).fill) : null,
          userFill: hex(getComputedStyle(user).backgroundColor),
          userInk: hex(getComputedStyle(user).color),
          proseInk: hex(getComputedStyle(prose).color),
          secondaryInk: hex(getComputedStyle(secondary).color),
          ground: hex(getComputedStyle(ground).backgroundColor),
          elevated: token('--bg-elevated'),
          primary: token('--text-primary'),
          muted: token('--text-muted'),
          base: token('--bg-base'),
          border: getComputedStyle(user).borderTopWidth,
        };
      });
      assert.equal(colours.diagramFill, colours.elevated, `${theme}: diagram nodes in the theme`);
      assert.equal(colours.userFill, colours.elevated, `${theme}: the owner's block is elevated`);
      assert.equal(colours.border, '0px', `${theme}: no border around the owner's block`);
      assert.equal(colours.proseInk, colours.primary, `${theme}: prose uses primary text`);
      assert.equal(colours.secondaryInk, colours.muted, `${theme}: secondary lines are muted`);
      assert.equal(colours.ground, colours.base, `${theme}: the chat sits on the ground`);
      assert.ok(
        contrastRatio(colours.userInk, colours.userFill) >= 4.5,
        `${theme}: the owner's text is legible`,
      );
      assert.ok(
        contrastRatio(colours.proseInk, colours.ground) >= 4.5,
        `${theme}: the prose is legible`,
      );

      if (process.env.SCREENSHOT_DIR) {
        const shot = async (name) => {
          await page.waitForTimeout(200);
          await page.screenshot({
            path: join(process.env.SCREENSHOT_DIR, `chat-render-${label}-${theme}-${name}.png`),
          });
        };
        // The start of the conversation: the owner's message, activity, a command, a divider.
        await pane.evaluate((element) => (element.scrollTop = 0));
        await shot('start');
        // The owner's long question and the top of the long reply.
        await question.evaluate((element) => element.scrollIntoView({ block: 'start' }));
        await shot('reply');
      }
    }

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('The read-only chat renders turns, prose, maths and diagrams in both themes.');
} finally {
  await browser.close();
}
