/* global window, document, MutationObserver, Node */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// A quiet automatic switch (K3, fork protocol 77), on the chat fixture's `?switch` conversation: a
// usage limit on "Work" with one message sent from the chat that Claude never received. While the
// switch runs the chat keeps its line, offers no Resume and no "Not running", Send waits with the
// draft kept, and the limit banner says the chat is moving with no button. After the switch the
// marker reads "Moved from Work to Home" in the same words and at the same size from its first
// paint, before Claude wrote the continue message, to after it (K17), and after a failed switch
// drops its digest (K17 review). The message is folded into it (no bubble), and the pending
// message is offered back at once. A refused switch's banner says why and offers Continue on. After a
// failed switch, the Resume that sent the kept "Continue." folds it into its own marker (K5,
// fork 78), and the owner's own "Continue." typed three minutes after a switch shows as his. A switch
// by hand that stopped a running command reads as one stopped call above the marker, with Claude
// Code's own result for it on that line and its continue message folded (K20). Synthetic data
// only. Runs in light and dark. Set SCREENSHOT_DIR to keep a picture of each state per theme.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const browser = await chromium.launch({ headless: true });
const LIMIT = '2026-12-07T10:00:00.000Z';

async function open(theme) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(new URL('/test/dev/chat-fixture.html?switch', base).href);
  await page
    .locator('[data-chat-pane][data-chat-status="ready"]')
    .waitFor()
    .catch((error) => {
      throw new Error(`The chat did not load: ${errors.join('; ') || error.message}`);
    });
  const call = (name, ...args) =>
    page.evaluate(([method, rest]) => window.chatFixture[method](...rest), [name, args]);
  await call('theme', theme);
  return { context, page, errors, call };
}

const shot = async (page, name) => {
  if (!shots) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

/** Records every text the account marker shows, on each change from its first paint (K17). */
const watchMarker = (page) =>
  page.evaluate(() => {
    const seen = [];
    window.markerTexts = seen;
    const record = () => {
      const node = document.querySelector('[data-chat-marker="account"]');
      const text = node?.textContent.trim();
      if (text && seen.at(-1) !== text) seen.push(text);
    };
    new MutationObserver(record).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });

try {
  for (const theme of ['light', 'dark']) {
    const { context, page, errors, call } = await open(theme);
    const limit = page.locator('[data-chat-limit]');
    const pending = page.locator('[data-chat-pending-item]');

    // The limit, while automatic continue decides: the ordinary banner.
    await call('update', { limit_reached_at: LIMIT });
    await limit.locator('[data-chat-limit-action]').waitFor();
    await pending.waitFor();

    // The switch runs: the old owner has stopped, the session keeps "waiting".
    await page.locator('[data-chat-composer-field]').fill('A draft typed during the move');
    await call('update', { status: 'exited', account_switching: 'waiting_input' });
    await limit.filter({ hasText: 'The chat is moving to another account.' }).waitFor();
    assert.equal(
      (await limit.locator('span').first().textContent()).trim(),
      'Usage limit reached. The chat is moving to another account.',
    );
    assert.equal(await limit.getAttribute('data-chat-limit-moving'), 'limit');
    assert.equal(await limit.locator('button').count(), 0, 'No button while it moves');
    assert.equal(await page.locator('[data-chat-resume]').count(), 0, 'No Resume while it moves');
    assert.equal(await page.getByText('Not running').count(), 0, 'No "Not running" while it moves');
    assert.equal(await page.locator('[data-chat-attention]').count(), 0);
    // Send waits, the draft stays, and the banner already says why.
    assert.equal(await page.locator('[data-chat-send]').isDisabled(), true);
    assert.equal(
      await page.locator('[data-chat-composer-field]').inputValue(),
      'A draft typed during the move',
    );
    assert.equal(await page.locator('[data-chat-send-reason]').count(), 0);
    await shot(page, `switch-during-${theme}`);

    // K17: every text the account marker shows, recorded on each change from its first paint.
    await watchMarker(page);

    // The switch worked. The daemon records its marker before the target starts, so the
    // marker shows before Claude writes the continue message, already in its final words: it
    // names the move, which no later event takes back (K17 review).
    await call('switched', 'marker');
    await call('update', {
      status: 'running',
      account_switching: undefined,
      limit_reached_at: null,
    });
    const marker = page.locator('[data-chat-marker="account"]');
    await marker.waitFor();
    assert.equal((await marker.textContent()).trim(), 'Moved from Work to Home');
    assert.doesNotMatch((await marker.getAttribute('title')) ?? '', /Puddle sent/);
    const firstBox = await marker.boundingBox();
    await shot(page, `switch-marker-first-${theme}`);

    // Then the message and the reply: one marker naming the account, no bubble for the message.
    await call('switched', 'message');
    await page.getByText('The shared parts now live in one module.').waitFor();
    assert.equal(await marker.count(), 1);
    assert.equal((await marker.textContent()).trim(), 'Moved from Work to Home');
    assert.match(await marker.getAttribute('title'), /Puddle sent “Continue\.”/);
    const lastBox = await marker.boundingBox();
    assert.deepEqual(
      [lastBox.width, lastBox.height],
      [firstBox.width, firstBox.height],
      'The marker keeps its size when the message folds in',
    );
    assert.deepEqual(await page.evaluate(() => window.markerTexts), ['Moved from Work to Home']);
    const users = await page
      .locator('[data-chat-turn-role="user"]')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()));
    assert.ok(
      users.every((text) => !text.includes('Continue.')),
      'The continue message is not shown as the owner',
    );
    await page.getByText('The shared parts now live in one module.').waitFor();
    assert.equal(await limit.count(), 0);
    // The message the switch overtook is offered back at once, and never sent by itself.
    await page.locator('[data-chat-pending-state="moved"]').waitFor();
    assert.equal(
      (await pending.locator('p span').first().textContent()).trim(),
      'Not delivered before the move. Send again?',
    );
    await shot(page, `switch-after-${theme}`);
    await page.locator('[data-chat-put-back]').click();
    await page.waitForFunction(() =>
      document
        .querySelector('[data-chat-composer-field]')
        ?.value.startsWith('And keep the old file names.'),
    );
    assert.equal(await pending.count(), 0);
    assert.deepEqual(errors, []);
    await context.close();

    // K17 review: the switch failed after its marker showed. The target wrote the continue
    // message, then ended before it was ready, and the page pulls the same marker again
    // without its digest (K4). The message shows as sent, and the marker's line stays.
    const failed = await open(theme);
    await watchMarker(failed.page);
    await failed.call('switched', 'marker');
    const failedMarker = failed.page.locator('[data-chat-marker="account"]');
    await failedMarker.waitFor();
    const failedBox = await failedMarker.boundingBox();
    await failed.call('switched', 'prompt');
    await failed.page.waitForFunction(() =>
      /Puddle sent/.test(
        document.querySelector('[data-chat-marker="account"]')?.getAttribute('title') ?? '',
      ),
    );
    const pulls = (await failed.call('requests')).length;
    await failed.call('switchFailed');
    await failed.page
      .locator('[data-chat-turn-role="user"]')
      .filter({ hasText: 'Continue.' })
      .waitFor();
    assert.ok((await failed.call('requests')).length > pulls, 'The page pulled the failed marker');
    assert.equal(await failedMarker.count(), 1);
    assert.equal((await failedMarker.textContent()).trim(), 'Moved from Work to Home');
    assert.doesNotMatch((await failedMarker.getAttribute('title')) ?? '', /Puddle sent/);
    const failedAfter = await failedMarker.boundingBox();
    assert.deepEqual(
      [failedAfter.width, failedAfter.height],
      [failedBox.width, failedBox.height],
      'The marker keeps its size when the switch fails',
    );
    assert.deepEqual(await failed.page.evaluate(() => window.markerTexts), [
      'Moved from Work to Home',
    ]);
    await shot(failed.page, `switch-failed-${theme}`);
    assert.deepEqual(failed.errors, []);
    await failed.context.close();

    // Refused: the session never moved. The banner says why and offers Continue on.
    const refused = await open(theme);
    await refused.call('update', { limit_reached_at: new Date(Date.now() - 60_000).toISOString() });
    const banner = refused.page.locator('[data-chat-limit]');
    await banner.locator('[data-chat-limit-action]').waitFor();
    assert.equal(
      (await banner.locator('span').first().textContent()).trim(),
      'Usage limit reached.',
    );
    const reason = 'No other account is signed in with capacity left.';
    await refused.call('refused', reason);
    await banner.filter({ hasText: reason }).waitFor();
    assert.equal(
      (await banner.locator('span').first().textContent()).trim(),
      `Usage limit reached. Puddle did not move the chat to another account. ${reason}`,
    );
    assert.equal(await banner.locator('[data-chat-limit-action]').count(), 1);
    assert.equal(await banner.getAttribute('data-chat-limit-moving'), null);
    await shot(refused.page, `switch-refused-${theme}`);
    assert.deepEqual(refused.errors, []);
    await refused.context.close();

    // K5: a failed switch kept "Continue.", and the Resume that sent it carries its digest. The
    // message folds into the Resume marker: the marker lines show, and no bubble.
    const resumed = await open(theme);
    await resumed.call('failedResume');
    const resumedMarker = resumed.page.locator('[data-chat-marker="resumed"]');
    await resumedMarker.waitFor();
    await resumed.page.getByText('Picking the module move up again.').waitFor();
    assert.equal(
      (await resumed.page.locator('[data-chat-marker="account"]').textContent()).trim(),
      'Moved from Work to Home',
    );
    assert.equal((await resumedMarker.textContent()).trim(), 'Resumed');
    assert.match(await resumedMarker.getAttribute('title'), /Puddle sent “Continue\.”/);
    const resumedUsers = await resumed.page
      .locator('[data-chat-turn-role="user"]')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()));
    assert.ok(
      resumedUsers.every((text) => !text.includes('Continue.')),
      'The kept message the Resume sent is not shown as the owner',
    );
    await shot(resumed.page, `switch-resumed-${theme}`);
    assert.deepEqual(resumed.errors, []);
    await resumed.context.close();

    // K5: the owner's own "Continue.", typed three minutes after a switch whose target wrote
    // nothing, shows as his bubble. The marker keeps the words it had from its first paint
    // (K17), with no quote in its tooltip.
    const typed = await open(theme);
    await typed.call('typedLater');
    await typed.page.getByText('Carrying on with the module move.').waitFor();
    const typedMarker = typed.page.locator('[data-chat-marker="account"]');
    assert.equal((await typedMarker.textContent()).trim(), 'Moved from Work to Home');
    assert.doesNotMatch((await typedMarker.getAttribute('title')) ?? '', /Puddle sent/);
    const typedUsers = await typed.page
      .locator('[data-chat-turn-role="user"]')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()));
    assert.equal(typedUsers.filter((text) => text.includes('Continue.')).length, 1);
    await shot(typed.page, `switch-typed-${theme}`);
    assert.deepEqual(typed.errors, []);
    await typed.context.close();

    // K20: a switch by hand stopped a running command. On "Home" Claude Code wrote its own
    // interrupted result for the call, then the switch's "Continue.", a rerun and the reply.
    // The call is one "Stopped" line above the marker, no line names a failed tool, and the
    // message folds into the marker as an automatic switch's does.
    const stopped = await open(theme);
    await stopped.call('stoppedTurn');
    await stopped.page.getByText('The timer ran and busy-check.txt is written.').waitFor();
    const stoppedMarker = stopped.page.locator('[data-chat-marker="account"]');
    assert.equal((await stoppedMarker.textContent()).trim(), 'Moved from Work to Home');
    assert.match(await stoppedMarker.getAttribute('title'), /Puddle sent “Continue\.”/);
    const stoppedUsers = await stopped.page
      .locator('[data-chat-turn-role="user"]')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()));
    assert.ok(
      stoppedUsers.every((text) => !text.includes('Continue.')),
      'The continue message after the stopped call is not shown as the owner',
    );
    const toolLines = await stopped.page
      .locator('[data-chat-tool-state]')
      .evaluateAll((nodes) =>
        nodes.map((node) => [node.getAttribute('data-chat-tool-state'), node.textContent.trim()]),
      );
    assert.deepEqual(
      toolLines.map(([state]) => state),
      ['stopped', 'done'],
      `One stopped call and its rerun: ${JSON.stringify(toolLines)}`,
    );
    assert.match(toolLines[0][1], /Stopped$/);
    const list = await stopped.page.locator('[data-chat-pane]').textContent();
    assert.doesNotMatch(list, /Failed|A tool|No response requested/);
    // The stopped line comes before the marker.
    assert.ok(
      await stopped.page.evaluate(() => {
        const call = document.querySelector('[data-chat-tool-state="stopped"]');
        const marker = document.querySelector('[data-chat-marker="account"]');
        return !!(call.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING);
      }),
      'The stopped call sits above the marker',
    );
    await shot(stopped.page, `switch-stopped-${theme}`);
    assert.deepEqual(stopped.errors, []);
    await stopped.context.close();
    console.log(
      `chat switch ${theme}: moving banner, a marker final at first paint, folded marker, ` +
        'message offered back, one line through a failed switch, reason, ' +
        'Resume folds its kept message, typed Continue shows, a stopped call reads as one',
    );
  }
} finally {
  await browser.close();
}
