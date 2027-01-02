/* global window, document */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The chat's prompt card (chat-mode C25, roadmap 3.10) against a fixture answer route: a win32-style
// session with no prompt state shows only the waiting banner with Send disabled, a known prompt shows
// the card attached to its call by digest and else by name, Approve and Deny send the shown prompt's id
// once, a 409 turns the card into Answer in terminal (which opens the terminal), a 502 into Check the
// terminal, nothing is ever sent again, and a fork 60 host offers only the terminal. Synthetic data
// only. Set SCREENSHOT_DIR to keep pictures in light and dark at desktop and phone widths.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = (query = '') => new URL(`/test/dev/chat-prompt-fixture.html${query}`, base).href;

const DIGEST_OPEN = 'b'.repeat(64);
const DIGEST_RAN = 'a'.repeat(64);
const prompt = (id, fields = {}) => ({
  id,
  opened_at: '2026-12-07T10:00:00.000Z',
  kind: 'permission',
  tool_name: 'Bash',
  input_sha256: DIGEST_OPEN,
  input_bytes: 48,
  preview: { tool: 'Bash', command: 'npm test -- --coverage' },
  ...fields,
});
const ids = [1, 2, 3, 4, 5, 6].map(
  (n) => `${n}${n}${n}${n}${n}${n}${n}${n}-0000-4000-8000-00000000000${n}`,
);

async function open(options, query = '') {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture(query));
  await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
  const call = (name, ...args) =>
    page.evaluate(([method, rest]) => window.chatPrompt[method](...rest), [name, args]);
  return { context, page, errors, call };
}

const shot = async (page, name) => {
  if (!process.env.SCREENSHOT_DIR) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `${name}.png`) });
};

try {
  const { context, page, errors, call } = await open({ viewport: { width: 1440, height: 900 } });
  const card = page.locator('[data-chat-prompt]');
  const attention = page.locator('[data-chat-attention]');
  const send = page.locator('[data-chat-composer] [data-chat-send]');
  const approve = card.locator('[data-chat-prompt-answer="approve"]');
  const deny = card.locator('[data-chat-prompt-answer="deny"]');
  const terminal = card.locator('[data-chat-prompt-terminal]');

  // win32-style: the host reports no prompt state at all (absent is unknown). Only the waiting
  // banner shows, and Send stays disabled.
  await call('update', { pending_prompt: undefined });
  await page.locator('[data-chat-attention="permission"]').waitFor();
  assert.equal(await card.count(), 0, 'No card without a known prompt');
  assert.equal(await send.isDisabled(), true, 'Send is disabled while Claude probably waits');
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-prompt-unknown-desktop-${theme}`);
  }

  // A known prompt: the card replaces the banner, attached to its call by digest.
  await call('update', { pending_prompt: prompt(ids[0]) });
  await card.waitFor();
  assert.equal(await attention.count(), 0, 'The card stands in for the banner');
  assert.equal(await card.getAttribute('data-chat-prompt-call'), 'tool-open');
  assert.match(await card.textContent(), /Claude asks to use Bash/);
  assert.match(await card.textContent(), /npm test -- --coverage/);
  assert.equal(await card.getAttribute('role'), 'group');
  assert.equal(await send.isDisabled(), true, 'Send stays blocked while the prompt is open');
  assert.equal(await approve.isEnabled(), true);
  assert.equal(await deny.isEnabled(), true);
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-prompt-card-desktop-${theme}`);
  }

  // Without a digest it falls back to the newest open call of that tool.
  await call('update', { pending_prompt: prompt(ids[0], { input_sha256: undefined }) });
  await page.locator('[data-chat-prompt-call="tool-open"]').waitFor();
  await call('update', {
    pending_prompt: prompt(ids[0], {
      tool_name: 'Read',
      input_sha256: undefined,
      preview: { tool: 'Read', paths: 'README.md', bytes: '2048' },
    }),
  });
  await page.locator('[data-chat-prompt-call="tool-read"]').waitFor();
  assert.match(await card.textContent(), /README\.md/);
  // Claude repeats a call that already ran (C25 review): the digest of the finished one never wins
  // over the open call of that tool, and the card still offers the answer.
  await call('update', { pending_prompt: prompt(ids[0], { input_sha256: DIGEST_RAN }) });
  await page
    .locator('[data-chat-prompt-call="tool-open"][data-chat-prompt-view="answer"]')
    .waitFor();
  assert.equal(await approve.count(), 1);
  await call('update', { pending_prompt: prompt(ids[0]) });
  await page.locator('[data-chat-prompt-view="answer"]').waitFor();
  const approveBox = await approve.boundingBox();

  // Approve sends the shown id once. The owner then keeps a notice for the same call.
  await call('reply', 'sent');
  await approve.click();
  await page.locator('[data-chat-prompt-view="answered"]').waitFor();
  assert.deepEqual(await call('answers'), [
    {
      path: '/api/sessions/00000000-0000-4000-8000-0000000000c1/prompt/answer',
      body: { prompt_id: ids[0], choice: 'approve' },
    },
  ]);
  assert.match(await card.textContent(), /Waiting for Claude/);
  await call('update', {
    pending_prompt: prompt(ids[1], { kind: 'notice', input_bytes: undefined, preview: {} }),
  });
  await page.waitForTimeout(300);
  assert.equal(await card.getAttribute('data-chat-prompt-view'), 'answered');
  assert.equal(await approve.count(), 0, 'The notice offers no answer');
  assert.equal(await send.isDisabled(), true, 'Send stays blocked until the dialog closes');
  // The close: the prompt ends and the card goes.
  await call('update', { pending_prompt: null });
  await card.waitFor({ state: 'detached' });

  // Answered in the terminal (C25 review): once Claude waited on the prompt and runs again, the
  // owner still reports it until the call's close, but the running line shows instead of the card.
  // A new prompt while running shows the card at once.
  const waitedId = '77777777-0000-4000-8000-000000000007';
  await call('update', { pending_prompt: prompt(waitedId) });
  await page.locator(`[data-chat-prompt="${waitedId}"]`).waitFor();
  await call('update', { status: 'running' });
  await card.waitFor({ state: 'detached' });
  await page.locator('[data-chat-status-line="tool"]').waitFor();
  assert.match(await page.locator('[data-chat-status-line]').textContent(), /Running/);
  assert.equal(await send.isDisabled(), true, 'Send stays blocked while the prompt is reported');
  // Batch 8 re-check: a spell of unknown prompts (a lost connection) keeps that history, so the
  // same prompt back afterwards still shows the running line, not the card.
  await call('update', { pending_prompt: undefined });
  await page.waitForTimeout(200);
  await call('update', { pending_prompt: prompt(waitedId) });
  await page.waitForTimeout(300);
  assert.equal(await card.count(), 0, 'An unknown spell does not bring the card back');
  await page.locator('[data-chat-status-line="tool"]').waitFor();
  await call('update', { pending_prompt: prompt(ids[2]) });
  await page.locator(`[data-chat-prompt="${ids[2]}"]`).waitFor();
  assert.equal(await page.locator('[data-chat-status-line]').count(), 0);
  await call('update', { status: 'waiting_input' });

  // A 409: Answer in terminal, which opens the terminal. Never sent again.
  await call('update', { pending_prompt: prompt(ids[2]) });
  await page.locator('[data-chat-prompt-view="answer"]').waitFor();
  await call('reply', { status: 409, code: 'prompt_unchecked' });
  await deny.click();
  await page.locator('[data-chat-prompt-view="terminal"]').waitFor();
  assert.equal(await approve.count(), 0);
  assert.equal(await deny.count(), 0);
  assert.equal((await terminal.textContent()).trim(), 'Answer in terminal');
  // The terminal action never stands where Approve was, so a click aimed at it cannot land on an
  // Approve that a new prompt puts there.
  const terminalBox = await terminal.boundingBox();
  assert.ok(
    terminalBox.x >= approveBox.x + approveBox.width,
    'Answer in terminal keeps clear of where Approve stands',
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.hasAttribute('data-chat-prompt-terminal')),
    true,
    'Focus moves to the action left',
  );
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-prompt-refused-desktop-${theme}`);
  }
  await terminal.click();
  assert.equal(await call('terminalShown'), 1, 'Answer in terminal opens the terminal');
  await page.waitForTimeout(1000);
  let sent = await call('answers');
  assert.equal(sent.length, 2, 'A refusal is not retried');
  assert.deepEqual(sent[1].body, { prompt_id: ids[2], choice: 'deny' });

  // A lost reply (502): Check the terminal, never sent again.
  await call('update', { pending_prompt: prompt(ids[3]) });
  await page.locator('[data-chat-prompt-view="answer"]').waitFor();
  await call('reply', { status: 502, code: 'prompt_uncertain' });
  await approve.click();
  await page.locator('[data-chat-prompt-view="uncertain"]').waitFor();
  assert.match(await card.textContent(), /Check the terminal/);
  assert.equal(await approve.count(), 0);
  await page.waitForTimeout(1000);
  assert.equal((await call('answers')).length, 3, 'An uncertain answer is not retried');

  // A double click while the answer is on its way sends once.
  await call('update', { pending_prompt: prompt(ids[4]) });
  await page.locator('[data-chat-prompt-view="answer"]').waitFor();
  await call('reply', 'hang');
  await approve.dblclick();
  await page.locator('[data-chat-prompt-view="sending"]').waitFor();
  await page.waitForTimeout(500);
  assert.equal((await call('answers')).length, 4, 'One request for a double click');

  // A question is answered in the terminal (R11).
  await call('update', {
    pending_prompt: prompt(ids[5], { tool_name: 'AskUserQuestion', input_sha256: undefined }),
  });
  await page.locator('[data-chat-prompt-view="terminal"]').waitFor();
  assert.match(await card.textContent(), /asking a question/);
  assert.equal(await approve.count(), 0);
  assert.deepEqual(errors, []);
  await context.close();

  // A fork 60 host reports prompts but has no answer route: the terminal only.
  {
    const old = await open({ viewport: { width: 1440, height: 900 } }, '?old');
    await old.call('update', { pending_prompt: prompt(ids[0]) });
    const oldCard = old.page.locator('[data-chat-prompt]');
    await oldCard.waitFor();
    assert.equal(await oldCard.getAttribute('data-chat-prompt-view'), 'terminal');
    assert.equal(await oldCard.locator('[data-chat-prompt-answer]').count(), 0);
    assert.equal(await oldCard.locator('[data-chat-prompt-terminal]').count(), 1);
    assert.deepEqual(old.errors, []);
    await old.context.close();
  }

  // Batch 8 re-check: an answer sent from the chat while still running, before the status reached
  // waiting_input. Once the owner's notice replaces the prompt, the running line shows again.
  {
    const early = await open({ viewport: { width: 1440, height: 900 } });
    const earlyCard = early.page.locator('[data-chat-prompt]');
    await early.call('update', { status: 'running', pending_prompt: prompt(ids[0]) });
    await early.page.locator('[data-chat-prompt-view="answer"]').waitFor();
    assert.equal(await early.page.locator('[data-chat-status-line]').count(), 0);
    await early.call('reply', 'sent');
    await earlyCard.locator('[data-chat-prompt-answer="approve"]').click();
    await early.page.locator('[data-chat-prompt-view="answered"]').waitFor();
    await early.call('update', {
      pending_prompt: prompt(ids[1], { kind: 'notice', input_bytes: undefined, preview: {} }),
    });
    await earlyCard.waitFor({ state: 'detached' });
    await early.page.locator('[data-chat-status-line="tool"]').waitFor();
    assert.match(await early.page.locator('[data-chat-status-line]').textContent(), /Running/);
    assert.equal(
      await early.page.locator('[data-chat-composer] [data-chat-send]').isDisabled(),
      true,
      'Send stays blocked while the notice is reported',
    );
    assert.equal((await early.call('answers')).length, 1, 'Sent once');
    assert.deepEqual(early.errors, []);
    await early.context.close();
  }

  // Phone width, with touch: the card fits and its targets grow.
  {
    const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await phone.call('update', { pending_prompt: prompt(ids[0]) });
    const phoneCard = phone.page.locator('[data-chat-prompt]');
    await phoneCard.waitFor();
    const box = await phoneCard.boundingBox();
    assert.ok(box && box.width <= 390, 'The card fits the phone');
    for (const button of ['approve', 'deny']) {
      const target = await phoneCard.locator(`[data-chat-prompt-answer="${button}"]`).boundingBox();
      assert.ok(target && target.height >= 32, `${button} grows on a coarse pointer`);
    }
    for (const theme of ['light', 'dark']) {
      await phone.call('theme', theme);
      await shot(phone.page, `chat-prompt-card-phone-${theme}`);
    }
    await phone.call('update', { pending_prompt: undefined });
    await phone.page.locator('[data-chat-attention="permission"]').waitFor();
    for (const theme of ['light', 'dark']) {
      await phone.call('theme', theme);
      await shot(phone.page, `chat-prompt-unknown-phone-${theme}`);
    }
    assert.deepEqual(phone.errors, []);
    await phone.context.close();
  }
  console.log('chat-prompt: ok');
} finally {
  await browser.close();
}
