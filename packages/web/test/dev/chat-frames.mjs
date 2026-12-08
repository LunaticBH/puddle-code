/* global document, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// Inline HTML and SVG previews and artifact cards in the chat (chat-mode C19) on a short synthetic
// conversation. On desktop the frames load by srcdoc, at phone width through /preview.html (the
// remote app's path, where the chat document's own meta policy must bind after document.write).
// In both, the probe document's fetch, external image and form post to the preview's own server
// are refused and never reach it, an SVG's script never runs and its image never loads, a frame's
// height follows its content up to 60% of the viewport, a document sized by its own viewport
// settles at the fill height (400px or 60% of the viewport), at most four frames are live and Preview
// takes a slot, Show code shows the source, and artifact links show as cards that open the
// canonical address. The editor's own document keeps its bridges. Set SCREENSHOT_DIR to keep one
// picture per theme and width.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const ARTIFACT = 'https://claude.ai/artifact/demo-artifact_01';
const CODE_ARTIFACT = 'https://claude.ai/code/artifact/0f8e2c3a-5b1d-4e7f-9a6b-2c4d8e0f1a3b';
try {
  for (const [width, height, label, shell] of [
    [1280, 800, 'desktop', false],
    [390, 844, 'phone', true],
  ]) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    const errors = [];
    const reached = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // Through /preview.html Chromium lists the refused image as a request that fails with "csp"
    // before anything is sent, so a probe counts as reaching the server only with a response.
    page.on('response', (response) => {
      if (response.url().includes('probe=')) reached.push(response.url());
    });
    page.setDefaultTimeout(15000);
    const mode = shell ? '?frames&shell' : '?frames';
    await page.goto(new URL(`/test/dev/chat-fixture.html${mode}`, base).href);
    await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
    const fixture = (name, ...args) =>
      page.evaluate(([call, values]) => window.chatFixture[call](...values), [name, args]);
    const sources = await fixture('frames');
    const inline = page.locator('[data-chat-inline]');
    await inline.first().waitFor();
    assert.equal(await inline.count(), 11, 'one SVG and ten HTML blocks render inline');
    const frames = page.locator('[data-chat-inline="html"] iframe');
    const into = (locator) =>
      locator.evaluate((element) => element.scrollIntoView({ block: 'center' }));

    // The probe document tries to reach the preview's own server three ways. Each is refused by
    // the chat policy (or the sandbox, for the form) and no request leaves the frame.
    const probe = inline.nth(1);
    await into(probe);
    await probe.locator('iframe').waitFor();
    const frame = probe.locator('iframe');
    if (shell) {
      assert.equal(await frame.getAttribute('src'), '/preview.html');
      assert.equal(await frame.getAttribute('srcdoc'), null);
    } else {
      assert.equal(await frame.getAttribute('src'), null);
      assert.ok((await frame.getAttribute('srcdoc'))?.includes('Content-Security-Policy'));
    }
    assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
    await page.waitForFunction(
      () => window.chatFixture.probes().some((report) => report.name === 'alive'),
      undefined,
      { timeout: 10000 },
    );
    await page.waitForTimeout(500);
    const probes = await fixture('probes');
    const value = (name) => probes.find((report) => report.name === name)?.value;
    assert.equal(value('fetch'), 'blocked', `${label}: fetch is refused`);
    assert.equal(value('image'), 'blocked', `${label}: the external image is refused`);
    const violations = probes
      .filter((report) => report.name === 'violation')
      .map((report) => report.value);
    assert.ok(violations.includes('connect-src'), `${label}: ${violations.join(',')}`);
    assert.ok(violations.includes('img-src'), `${label}: ${violations.join(',')}`);
    assert.deepEqual(reached, [], `${label}: nothing reached the server`);

    // The frame grew with its content (60 to 150 px of box, plus the body's margins).
    await page.waitForFunction(
      (element) => element.getBoundingClientRect().height >= 150,
      await frame.elementHandle(),
    );
    const grown = await frame.evaluate((element) => element.getBoundingClientRect().height);
    assert.ok(grown <= 200, `${label}: the frame follows its content (${grown})`);

    // A tall document stops at 60% of the viewport and scrolls inside. With more than four blocks
    // in view it may be waiting for a slot, and then Preview gives it one.
    const tall = inline.nth(2);
    await into(tall);
    await page.waitForTimeout(300);
    const tallFrame = tall.locator('iframe');
    if ((await tall.getAttribute('data-chat-inline-state')) === 'waiting') {
      await tall.locator('[data-chat-inline-preview]').click();
    }
    await tallFrame.waitFor();
    const cap = Math.floor(height * 0.6);
    await page.waitForFunction(
      ([element, limit]) => Math.round(element.getBoundingClientRect().height) === limit,
      [await tallFrame.elementHandle(), cap],
    );

    // Documents sized by their own viewport (all of it, half of it, all of it plus margins) neither
    // stay at the starting height, halve away nor creep up to the cap: each settles at the fill
    // height and stays there.
    const fill = Math.min(400, cap);
    for (let offset = 0; offset < sources.viewport.length; offset += 1) {
      const block = inline.nth(8 + offset);
      await into(block);
      await page.waitForTimeout(300);
      if ((await block.getAttribute('data-chat-inline-state')) === 'waiting') {
        await block.locator('[data-chat-inline-preview]').click();
      }
      const viewportFrame = block.locator('iframe');
      await viewportFrame.waitFor();
      const handle = await viewportFrame.elementHandle();
      await page
        .waitForFunction(
          ([element, limit]) => Math.round(element.getBoundingClientRect().height) === limit,
          [handle, fill],
        )
        .catch(async (error) => {
          const now = await handle.evaluate((element) => element.getBoundingClientRect().height);
          const reports = JSON.stringify((await fixture('heightReports')).slice(-12));
          throw new Error(
            `${label}: viewport document ${offset} is ${now}px, not ${fill}px. ${reports}`,
            { cause: error },
          );
        });
      await page.waitForTimeout(500);
      const held = await viewportFrame.evaluate(
        (element) => element.getBoundingClientRect().height,
      );
      assert.equal(
        Math.round(held),
        fill,
        `${label}: viewport document ${offset} holds its height`,
      );
    }

    // The SVG is an image: it loaded, its script never ran and its own image was never asked for.
    const svg = inline.nth(0);
    await into(svg);
    const image = svg.locator('img');
    await page.waitForFunction(
      (element) => element.naturalWidth === 120,
      await image.elementHandle(),
    );
    assert.ok(!(await fixture('probes')).some((report) => report.name === 'svg'), 'SVG script ran');
    assert.ok((await image.getAttribute('src')).startsWith('data:image/svg+xml'));
    assert.deepEqual(reached, [], `${label}: nothing reached the server`);

    // Never more than four live frames, and Preview on a waiting block takes a slot.
    const states = () =>
      page.$$eval('[data-chat-inline="html"]', (nodes) =>
        nodes.map((node) => node.getAttribute('data-chat-inline-state')),
      );
    // At every position at most four are live, and which ones stays put: no two blocks trade a
    // slot back and forth as their documents change the layout.
    const settled = async (where) => {
      await page.waitForTimeout(400);
      // A jump scroll hands slots over once, and under load that can take longer than the wait
      // above (it did once, 2026-12-07). So first wait for two equal samples, at most three
      // seconds, and only then require the set to stay put.
      let first = await states();
      for (let attempt = 0; attempt < 15; attempt += 1) {
        await page.waitForTimeout(200);
        const next = await states();
        const same = next.join() === first.join();
        first = next;
        if (same) break;
      }
      for (let sample = 0; sample < 5; sample += 1) {
        await page.waitForTimeout(100);
        assert.deepEqual(await states(), first, `${label} ${where}: the live frames stay put`);
      }
      assert.ok(first.filter((state) => state === 'preview').length <= 4, first.join(','));
      assert.ok((await frames.count()) <= 4);
      return first;
    };
    await into(inline.last());
    await settled('bottom');
    await page.evaluate(() => document.querySelector('.chat-scroller')?.scrollTo(0, 0));
    await settled('top');
    await into(inline.nth(4));
    const middle = await settled('middle');

    // A waiting block shows its code with Preview. (The HTML blocks follow the SVG block.)
    const waits = middle.indexOf('waiting');
    assert.ok(waits >= 0, `${label}: some block waits (${middle.join(',')})`);
    const waiter = inline.nth(waits + 1);
    assert.equal(await waiter.locator('iframe').count(), 0);
    assert.equal(await waiter.locator('[data-chat-inline-preview]').count(), 1);

    // Show code on a live block shows its exact source and frees its slot. Preview takes a slot
    // back at once, from another block if all four are taken.
    const index = middle.indexOf('preview');
    const chosen = inline.nth(index + 1);
    const source = [sources.probe, sources.tall, ...sources.small, ...sources.viewport][index];
    await chosen.locator('[data-chat-inline-code]').click();
    await page.waitForFunction(
      (element) => element.dataset.chatInlineState === 'code',
      await chosen.elementHandle(),
    );
    assert.equal(await chosen.locator('iframe').count(), 0);
    assert.equal(await chosen.locator('code').evaluate((node) => node.textContent), source);
    await settled('after Show code');
    await chosen.locator('[data-chat-inline-preview]').click();
    await chosen.locator('iframe').waitFor();
    assert.equal(await chosen.getAttribute('data-chat-inline-state'), 'preview');
    await settled('after Preview');

    // Artifact links become cards, the look-alike does not, and a card opens the canonical address.
    const cards = page.locator('[data-chat-artifact]');
    assert.equal(await cards.count(), 2);
    assert.equal(await cards.nth(0).getAttribute('title'), ARTIFACT);
    assert.equal(await cards.nth(1).getAttribute('title'), CODE_ARTIFACT);
    await page.evaluate(() => {
      window.openedLinks = [];
      window.open = (url, target, features) => {
        window.openedLinks.push([String(url), target, features]);
        return null;
      };
    });
    await into(cards.nth(1));
    await cards.nth(1).click();
    assert.deepEqual(await page.evaluate(() => window.openedLinks), [
      [CODE_ARTIFACT, '_blank', 'noopener,noreferrer'],
    ]);

    // The editor mode's document still carries its source locations and bridges, and no chat policy.
    const editor = await fixture('editorDocument');
    assert.ok(editor.includes('data-puddle-source-line'), 'editor source locations');
    assert.ok(editor.includes('puddle-preview-scroll-report'), 'editor scroll bridge');
    assert.ok(!editor.includes('Content-Security-Policy'), 'no chat policy in the editor');

    if (process.env.SCREENSHOT_DIR) {
      for (const theme of ['light', 'dark']) {
        await fixture('theme', theme);
        await into(probe);
        await page.waitForTimeout(400);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-frames-${label}-${theme}.png`),
        });
        await into(inline.nth(0));
        await page.waitForTimeout(400);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-frames-${label}-${theme}-top.png`),
        });
        // The block may take a slot on its own while it scrolls in, so Preview is pressed only if it
        // still waits once the slots have settled.
        await into(inline.nth(8));
        await page.waitForTimeout(500);
        await inline.nth(8).evaluate((element) => {
          if (element.getAttribute('data-chat-inline-state') !== 'waiting') return;
          element.querySelector('[data-chat-inline-preview]')?.click();
        });
        await page.waitForTimeout(600);
        await into(inline.nth(9));
        await page.waitForTimeout(400);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-frames-${label}-${theme}-viewport.png`),
        });
        await cards.nth(1).hover();
        await into(cards.nth(0));
        await page.waitForTimeout(400);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-frames-${label}-${theme}-cards.png`),
        });
      }
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`chat-frames ${label}: ok`);
  }
} finally {
  await browser.close();
}
