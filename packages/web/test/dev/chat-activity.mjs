/* global document, getComputedStyle, window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// Tool activity, thinking and records the chat cannot show (chat-mode C13) on a short synthetic
// conversation. Every disclosure starts closed and holds nothing in the page until opened, opens
// with Enter on its line, and shows what the daemon kept: a tool's input and result, "Shown in
// part" where the daemon cut them, thinking as prose with KaTeX, a command's output, an error's
// details, a compaction summary. Unknown records collapse into one row whose Show in terminal asks
// the pane once. A task's notice reads in plain words, and a long one wraps so its end can be read
// at phone width (K17 review). Claude Code's per-turn bookkeeping is counted in the hidden records
// note, never a row (K17). The version notice and the hidden records note appear once each. Set
// SCREENSHOT_DIR to keep one picture per theme and width.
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
    await page.goto(new URL('/test/dev/chat-fixture.html?activity', base).href);
    await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
    const fixture = (name, ...args) =>
      page.evaluate(([call, values]) => window.chatFixture[call](...values), [name, args]);
    const pane = page.locator('[data-chat-pane]');
    const disclosures = page.locator('details[data-chat-disclosure]');
    // Focuses a disclosure's own line, presses Enter and waits for its details to render.
    const openWithEnter = async (details) => {
      await details.locator(':scope > summary').focus();
      await page.keyboard.press('Enter');
      await details.locator(':scope > div').waitFor();
    };

    // Every disclosure starts closed, and nothing behind one is in the page yet.
    await page.locator('[data-chat-item="ac3"]').waitFor();
    const closed = await disclosures.evaluateAll((nodes) => nodes.map((node) => node.open));
    assert.ok(closed.length >= 8, `disclosures: ${closed.length}`);
    assert.ok(
      closed.every((open) => open === false),
      'every disclosure starts closed',
    );
    for (const hiddenText of [
      'Synthetic exit status 1',
      'Synthetic review output',
      'Synthetic summary',
      'Compare the passes',
      'The colour is green.',
      'Synthetic review notes.',
    ])
      assert.equal(await page.getByText(hiddenText).count(), 0, `${hiddenText} waits`);

    // Parallel calls read as one group, and a single call reads as what it did.
    const group = page.locator('details[data-chat-item="ac3"]');
    assert.equal(await group.locator('summary').innerText(), 'Used Read, Bash, search. 1 failed');
    assert.equal(
      await page.locator('details[data-chat-item="ac10"] > summary').innerText(),
      'Wrote out.txt',
    );

    // Enter opens the group to one closed line per tool, named by what it did.
    await openWithEnter(group);
    assert.equal(await group.evaluate((node) => node.open), true);
    const tools = group.locator('details[data-chat-tool]');
    assert.deepEqual(await tools.locator('summary').allInnerTexts(), [
      'Read build.mjs',
      'Ran pnpm build. Failed',
      'search on docs',
    ]);
    assert.equal(
      await tools.first().locator('summary span[title]').getAttribute('title'),
      'C:\\Users\\dev\\project\\scripts\\build.mjs',
    );
    assert.ok(
      (await tools.evaluateAll((nodes) => nodes.map((node) => node.open))).every((open) => !open),
      'tool lines start closed',
    );

    // A failed call opens to its input and the head and tail of its result, shown in part.
    const bash = tools.nth(1);
    await openWithEnter(bash);
    assert.match(await bash.innerText(), /"command": "pnpm build"/);
    assert.match(await bash.innerText(), /Synthetic build output head\n…\nSynthetic exit status 1/);
    assert.equal(await bash.locator('[data-chat-cut]').count(), 1);
    assert.match(await bash.innerText(), /Failed/);

    // A lone call is its own line, with no group around it, and an input the daemon cut says so.
    const write = page.locator('details[data-chat-item="ac10"][data-chat-tool]');
    await openWithEnter(write);
    assert.match(await write.innerText(), /Shown in part\. The terminal holds all of it\./);

    // Thinking opens to Claude's prose, with maths in KaTeX's own fonts.
    const thinking = page.locator('details[data-chat-segment="thinking"]');
    assert.equal(await thinking.locator('summary').innerText(), 'Thought for 2.4 s');
    await openWithEnter(thinking);
    await thinking.locator('[data-chat-prose] .katex').first().waitFor();
    assert.match(
      await thinking
        .locator('.katex')
        .first()
        .evaluate((node) => getComputedStyle(node).fontFamily),
      /KaTeX_Main/,
    );

    // Two unknown records of one type collapse into one row, with Show in terminal inside.
    const unknown = page.locator('details[data-chat-item="au12"]');
    assert.equal(
      await unknown.locator('summary').innerText(),
      '2 mystery-record records not shown. The terminal holds them.',
    );
    assert.equal(await page.locator('[data-chat-item="au14"]').count(), 0);
    await openWithEnter(unknown);
    assert.match(await unknown.innerText(), /2 records of type mystery-record, 1\.4 KiB in all\./);
    await unknown.locator('[data-chat-show-terminal]').click();
    assert.equal(await fixture('terminalShown'), 1, 'Show in terminal asks the pane once');

    // A command opens to its output, an error to its details, a notice to its whole text.
    const command = page.locator('details[data-chat-item="acm16"]');
    await openWithEnter(command);
    assert.match(await command.innerText(), /Synthetic review output/);
    // Its output was cut by the daemon (fork 58), so it says the terminal holds the rest.
    assert.equal(await command.locator('[data-chat-cut]').count(), 1);
    const error = page.locator('details[data-chat-item="ae17"]');
    assert.equal(await error.locator('summary').innerText(), 'Usage limit reached');
    await openWithEnter(error);
    assert.match(await error.innerText(), /Status 429/);
    assert.match(await error.innerText(), /Resets /);
    // A task's notice reads as its summary and opens to its result. One that says nothing
    // more is a plain line with nothing to open. No tag shows in either (K17).
    const notice = page.locator('details[data-chat-item="an18"]');
    assert.equal(await notice.locator('summary').innerText(), 'Agent "Check the colour" completed');
    await openWithEnter(notice);
    assert.match(await notice.innerText(), /The colour is green\./);
    assert.equal(
      (await notice.innerText()).split('Agent "Check the colour" completed').length,
      2,
      'the summary shows once, on its line',
    );
    const finished = page.locator('[data-chat-item="an18b"]');
    assert.equal(await finished.evaluate((node) => node.tagName), 'P');
    assert.equal(await finished.innerText(), 'Background task finished');
    for (const text of await page.locator('[data-chat-item-kind="notice"]').allInnerTexts())
      assert.doesNotMatch(text, /[<>]/, `a notice shows no tag: ${text}`);
    // K17 review: a long notice line wraps, so its end, which says how the task ended, can be
    // read at phone width without a tooltip, with or without a result to open.
    const longLines = [
      [
        page.locator('p[data-chat-item="an18c"]'),
        'Background command "pnpm --filter @puddle/daemon exec vitest run ' +
          'test/sessions/transcript/follower.test.ts" failed with exit code 1',
      ],
      [
        page.locator('details[data-chat-item="an18d"] > summary > span'),
        'Agent "Review the transcript follower against the projection" completed with two findings',
      ],
    ];
    for (const [node, text] of longLines) {
      assert.equal(await node.innerText(), text);
      const shown = await node.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = [...range.getClientRects()].filter((rect) => rect.width > 0);
        const box = element.getBoundingClientRect();
        return {
          nowrap: getComputedStyle(element).whiteSpace === 'nowrap',
          overflow: element.scrollWidth - element.clientWidth,
          lines: new Set(lines.map((rect) => Math.round(rect.top))).size,
          end: Math.max(...lines.map((rect) => rect.right)),
          right: Math.min(box.right, window.innerWidth),
        };
      });
      assert.equal(shown.nowrap, false, `${text} wraps`);
      assert.ok(shown.overflow <= 0, `${text} is not cut: ${JSON.stringify(shown)}`);
      assert.ok(shown.end <= shown.right + 0.5, `${text} ends inside its line`);
      if (label === 'phone') assert.ok(shown.lines > 1, `${text} wraps at phone width`);
    }
    const reviewed = page.locator('details[data-chat-item="an18d"]');
    await openWithEnter(reviewed);
    assert.match(await reviewed.innerText(), /Synthetic review notes\./);

    // Claude Code's per-turn bookkeeping (permission-mode, system:turn_duration) is no row of
    // its own, and the record Puddle does not know still is (K17).
    const rows = await page.locator('[data-chat-turn] [data-chat-item]').allInnerTexts();
    assert.ok(
      rows.every((text) => !/permission-mode|turn_duration/.test(text)),
      'no bookkeeping row',
    );
    assert.equal(
      rows.filter((text) => text.includes('mystery-record records not shown')).length,
      1,
    );

    // The compaction summary stays a marker line and opens to its text as prose.
    const summary = page.locator('details[data-chat-item="ak20"]');
    assert.equal(
      await summary.locator('[data-chat-marker="summary"]').innerText(),
      'Summary of the earlier conversation',
    );
    await openWithEnter(summary);
    await summary.locator('[data-chat-prose] strong').waitFor();
    assert.match(await summary.innerText(), /Synthetic summary of earlier turns\./);
    assert.equal(await summary.locator('[data-chat-cut]').count(), 1, 'a cut summary says so');

    // The version notice and the hidden records note appear once, and stay once after a pull.
    const once = async () => {
      assert.equal(await page.locator('[data-chat-version-notice]').count(), 1);
      assert.equal(await page.locator('[data-chat-hidden]').count(), 1);
    };
    await once();
    assert.match(
      await page.locator('[data-chat-version-notice]').innerText(),
      /^Puddle has not been checked against transcripts from Claude Code 2\.1\.303 yet\./,
    );
    const hidden = page.locator('details[data-chat-hidden]');
    assert.equal(
      await hidden.locator('summary').innerText(),
      '9 records are not shown in the chat',
    );
    await openWithEnter(hidden);
    assert.match(await hidden.innerText(), /meta 3/);
    // The bookkeeping is counted once here, by its label (K17).
    assert.match(await hidden.innerText(), /permission-mode 2/);
    assert.match(await hidden.innerText(), /system:turn_duration 2/);
    const pulls = (await fixture('requests')).length;
    await fixture('hint');
    await page.waitForFunction((count) => window.chatFixture.requests().length > count, pulls);
    await page.waitForTimeout(200);
    await once();

    // Disclosure lines have no border or fill and brighten on hover.
    const line = page.locator('details[data-chat-item="ac10"] > summary');
    await page.mouse.move(0, 0);
    await page.waitForTimeout(200);
    const style = await line.evaluate((node) => {
      const css = getComputedStyle(node);
      return { border: css.borderTopWidth, background: css.backgroundColor, colour: css.color };
    });
    assert.equal(style.border, '0px');
    assert.match(style.background, /rgba\(0, 0, 0, 0\)|transparent/);
    await line.hover();
    await page.waitForTimeout(250);
    assert.notEqual(
      await line.evaluate((node) => getComputedStyle(node).color),
      style.colour,
      'a disclosure line brightens on hover',
    );
    await page.mouse.move(0, 0);

    // Nothing scrolls sideways, even with long tool details open at phone width.
    const overflow = await page.evaluate(() => {
      const element = document.querySelector('[data-chat-pane]');
      return {
        page: document.scrollingElement.scrollWidth - window.innerWidth,
        pane: element.scrollWidth - element.clientWidth,
      };
    });
    assert.ok(overflow.page <= 0 && overflow.pane <= 0, `overflow ${JSON.stringify(overflow)}`);

    if (process.env.SCREENSHOT_DIR) {
      for (const theme of ['light', 'dark']) {
        await fixture('theme', theme);
        await page.waitForTimeout(300);
        await pane.evaluate((element) => (element.scrollTop = 0));
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-activity-top-${label}-${theme}.png`),
        });
        await page
          .locator('[data-chat-item="au12"]')
          .evaluate((element) => element.scrollIntoView({ block: 'center' }));
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-activity-end-${label}-${theme}.png`),
        });
        await page
          .locator('[data-chat-item="an18"]')
          .evaluate((element) => element.scrollIntoView({ block: 'center' }));
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-activity-notices-${label}-${theme}.png`),
        });
      }
    }

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Activity, thinking and unknown records start closed and open to what was kept.');
} finally {
  await browser.close();
}
