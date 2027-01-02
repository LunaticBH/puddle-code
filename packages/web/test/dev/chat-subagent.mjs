/* global document, window, requestAnimationFrame */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// A subagent's own conversation inside its call (chat-mode C18) on a synthetic turn that ran a
// finished and a running subagent. Nothing is asked of the host until the subagent's own line
// opens. Its turns then render inside the call with earlier pages on request, the running call
// says it cannot be opened yet, and a call inside the subagent offers no further conversation. The
// line stays open when its call is closed and opened again. A host before fork 59 asks for nothing.
// Set SCREENSHOT_DIR to keep one picture per theme and width.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const AGENT = 'a1b2c3d4';
try {
  for (const [width, height, label] of [
    [1440, 900, 'desktop'],
    [390, 844, 'phone'],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(new URL('/test/dev/chat-fixture.html?subagent', base).href);
    await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
    const fixture = (name, ...args) =>
      page.evaluate(([call, values]) => window.chatFixture[call](...values), [name, args]);
    const pane = page.locator('[data-chat-pane]');
    const open = async (details) => {
      await details.locator(':scope > summary').click();
      await details.locator(':scope > div').waitFor();
    };

    // The two calls read as one group. Opening it and the finished call asks for nothing yet.
    const group = page.locator('details[data-chat-item="gc2"]');
    await group.waitFor();
    await open(group);
    const finished = group.locator('details[data-chat-tool="gc2"]');
    await open(finished);
    const line = finished.locator(`details[data-chat-subagent-line="${AGENT}"]`);
    await line.waitFor();
    assert.equal(await line.locator(':scope > summary').innerText(), 'Subagent conversation');
    assert.equal(await line.evaluate((node) => node.open), false);
    assert.deepEqual(await fixture('subagentRequests'), [], 'nothing asked before the line opens');
    assert.equal(await page.locator('[data-chat-subagent]').count(), 0);

    // The running call cannot be opened yet: its agent id comes with its result.
    const running = group.locator('details[data-chat-tool="gc3"]');
    await open(running);
    assert.equal(
      await running.locator('[data-chat-subagent-offer="pending"]').innerText(),
      'The subagent’s conversation can be opened once it finishes.',
    );
    assert.deepEqual(await fixture('subagentRequests'), []);

    // Opening the line asks for the subagent's newest page, once, and shows its turns.
    await open(line);
    const section = page.locator(`[data-chat-subagent="${AGENT}"]`);
    await page
      .locator(`[data-chat-subagent="${AGENT}"][data-chat-subagent-status="ready"]`)
      .waitFor();
    const first = await fixture('subagentRequests');
    assert.equal(first.length, 1, JSON.stringify(first));
    const asked = new URL(first[0], 'http://fixture');
    assert.equal(asked.pathname.endsWith('/transcript'), true);
    assert.equal(asked.searchParams.get('agent'), AGENT);
    assert.equal(asked.searchParams.has('before'), false);
    assert.equal(asked.searchParams.has('after'), false);
    await section.getByText('Helper note 60.').waitFor();
    await section.getByText('holds two files.').waitFor();
    assert.equal(await section.getByText('Survey the scripts folder and report back.').count(), 0);
    // Its text is a step larger than the call's details around it.
    const sizes = await section.evaluate((node) => ({
      own: parseFloat(window.getComputedStyle(node).fontSize),
      call: parseFloat(window.getComputedStyle(node.closest('details')).fontSize),
    }));
    assert.ok(sizes.own > sizes.call, JSON.stringify(sizes));

    // A call inside the subagent offers no conversation of its own.
    const nested = section.locator('details[data-chat-tool="sc-nested"]');
    await open(nested);
    assert.equal(await nested.locator('[data-chat-subagent-line]').count(), 0);
    assert.equal(await nested.locator('[data-chat-subagent-offer]').count(), 0);

    // Reading inside the subagent (C18 review): its own turns hold the reader's place. Its item
    // starts far above the reading line, so anchoring on it alone would let anything that grows
    // inside the subagent above the reader move the text being read.
    const READ_AT = 30;
    const readingTop = (text) =>
      pane.evaluate(
        (scroller, [wanted, agent]) => {
          const inside = scroller.querySelector(`[data-chat-subagent="${agent}"]`);
          const item = Array.from(inside.querySelectorAll('[data-chat-item]')).find((node) =>
            node.textContent.includes(wanted),
          );
          return item.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        },
        [text, AGENT],
      );
    const settle = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
    const readAt = async (text) => {
      const top = await readingTop(text);
      await pane.evaluate((scroller, by) => scroller.scrollBy(0, by), top - READ_AT);
      await page.waitForTimeout(150);
      await settle();
      const reached = await readingTop(text);
      assert.ok(Math.abs(reached - READ_AT) < 2, `reading inside the subagent at ${reached}`);
      const start = await pane.evaluate(
        (scroller, agent) =>
          scroller.querySelector(`[data-chat-subagent="${agent}"]`).getBoundingClientRect().top -
          scroller.getBoundingClientRect().top,
        AGENT,
      );
      assert.ok(start < 0, 'the subagent starts above the reading line');
    };
    const stays = async (text, what) => {
      await settle();
      const top = await readingTop(text);
      assert.ok(Math.abs(top - READ_AT) < 2, `${what}: the text read moved to ${top}`);
    };
    await readAt('Helper note 50.');
    // A turn above the reader grows, as one rendered for the first time does.
    await pane.evaluate((scroller, agent) => {
      const inside = scroller.querySelector(`[data-chat-subagent="${agent}"]`);
      const item = Array.from(inside.querySelectorAll('[data-chat-item]')).find((node) =>
        node.textContent.includes('Helper note 45.'),
      );
      item.style.marginTop = '240px';
    }, AGENT);
    await stays('Helper note 50.', 'growth above inside the subagent');
    // The session's own conversation moves on, so the open subagent pulls its newer turns.
    await fixture('growSubagent', 4);
    await fixture('append', 1);
    await section.getByText('Helper later note 4.').waitFor({ state: 'attached' });
    const pulled = await fixture('subagentRequests');
    assert.equal(pulled.length, 2, JSON.stringify(pulled));
    assert.ok(new URL(pulled[1], 'http://fixture').searchParams.has('after'));
    await stays('Helper note 50.', 'a pull of newer subagent turns');

    // Earlier messages come on request, from the cursor the first page gave, and the text being
    // read inside the subagent stays where it is while they arrive above it.
    const earlier = section.locator('[data-chat-subagent-earlier]');
    await readAt('Helper note 42.');
    await earlier.evaluate((button) => button.click());
    await section
      .getByText('Survey the scripts folder and report back.')
      .waitFor({ state: 'attached' });
    await stays('Helper note 42.', 'an earlier page inside the subagent');
    const second = await fixture('subagentRequests');
    assert.equal(second.length, 3);
    const older = new URL(second[2], 'http://fixture').searchParams;
    assert.equal(older.get('agent'), AGENT);
    assert.ok(older.has('before'), 'the earlier page carries its cursor');
    assert.equal(await section.locator('[data-chat-subagent-earlier]').count(), 0);

    // The subagent's items are inside its section, never the pane's own anchors.
    assert.ok((await section.locator('[data-chat-item]').count()) > 0);

    // No page grows sideways.
    const overflow = await pane.evaluate((element) => ({
      page: document.scrollingElement.scrollWidth - window.innerWidth,
      pane: element.scrollWidth - element.clientWidth,
    }));
    assert.ok(overflow.page <= 0 && overflow.pane <= 0, `overflow ${JSON.stringify(overflow)}`);

    if (process.env.SCREENSHOT_DIR) {
      for (const theme of ['light', 'dark']) {
        await fixture('theme', theme);
        await page.waitForTimeout(300);
        await line.evaluate((element) => element.scrollIntoView({ block: 'start' }));
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(process.env.SCREENSHOT_DIR, `chat-subagent-${label}-${theme}.png`),
        });
      }
    }

    // Closing the call drops the subagent's turns. Opening it again finds the line still open,
    // and the conversation is asked for again only because it is shown again.
    await finished.locator(':scope > summary').click();
    await page.locator('[data-chat-subagent]').waitFor({ state: 'detached' });
    await open(finished);
    await page
      .locator(`[data-chat-subagent="${AGENT}"][data-chat-subagent-status="ready"]`)
      .waitFor();
    assert.equal(await line.evaluate((node) => node.open), true);
    assert.equal((await fixture('subagentRequests')).length, 4);

    assert.deepEqual(errors, []);
    await page.close();
  }

  // A host before fork 59: the finished call says so and asks for nothing.
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL('/test/dev/chat-fixture.html?subagent&old', base).href);
  await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
  const group = page.locator('details[data-chat-item="gc2"]');
  await group.locator(':scope > summary').click();
  const finished = group.locator('details[data-chat-tool="gc2"]');
  await finished.locator(':scope > summary').click();
  assert.equal(
    await finished.locator('[data-chat-subagent-offer="unsupported"]').innerText(),
    'Update the host to read the subagent’s conversation here.',
  );
  assert.equal(await page.locator('[data-chat-subagent-line]').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.chatFixture.subagentRequests()), []);
  assert.deepEqual(errors, []);
  await page.close();

  console.log('A subagent opens inside its call, asked for only when its line opens.');
} finally {
  await browser.close();
}
