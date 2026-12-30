/* global window, document, requestAnimationFrame, sessionStorage */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';

// Peer agents in the UI-only preview (peer agents X22), with synthetic chats from
// src/dev/preview/peers.ts. It checks the settings row ("this computer only", the ceiling,
// each limit empty and meaning no limit, a set limit saved and shown, then cleared), the
// account select and note prefilled with the real values and no suggested text, the caller's
// disclosure (open within one frame, read once on open and never on a timer), the takeover line
// and Hand back, the move marker with its note read on open and a Cancel answered "already
// cancelled" with no error, the sidebar glyph and the session menu items. An older host shows
// none of it. A done continue's scheduled marker names no source, and a continue whose account
// line is also in the transcript draws one moved line with its note (X54). The surfaces are seen dark
// at 1440 wide and light and dark at 390 wide, each inside the view with no page that scrolls
// sideways. Set SCREENSHOT_DIR to keep one picture of each surface.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const browser = await chromium.launch({ headless: true });
const PROJECT = '0000000002';
const ID = {
  caller: '00000000-0000-4000-8000-00000000e601',
  child: '00000000-0000-4000-8000-00000000e602',
  takenOver: '00000000-0000-4000-8000-00000000e603',
  mover: '00000000-0000-4000-8000-00000000e604',
  moved: '00000000-0000-4000-8000-00000000e605',
  paired: '00000000-0000-4000-8000-00000000e606',
};
const NOTE = 'Pick up the docs pass at the section on settings. The tests already pass.';
const PAIRED_NOTE = 'Answer with the one word: ready.';
const CEILING =
  "These rules bind only chats that use Puddle's peer tool. All chats run as you, so a chat that sets out to misuse this can read another chat's peer file and act as that chat, or open Puddle's host control and do anything you can in Puddle.";
const LIMITS_NOTE =
  "Puddle sets no limit. An empty field means no limit. With none set, one chat can start as many chats as it likes. Then only your Stop, each account's own plan limit and this computer's room for new chats hold them back. Your own new chats share that room.";

const WIDE = { width: 1440, height: 900 };

async function open(scenario, at = `project/${PROJECT}`, look = {}) {
  const context = await browser.newContext({
    viewport: look.viewport ?? WIDE,
    colorScheme: look.scheme ?? 'light',
  });
  await context.addInitScript(
    (name) => sessionStorage.setItem('puddle-preview-peers', name),
    scenario,
  );
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL(at, base).href);
  await closeReleaseNotes(page);
  return { context, page, errors };
}

const record = (page) =>
  page.evaluate(
    () => window.__previewPeers ?? { listReads: {}, noteReads: 0, writes: [], cancels: 0 },
  );
const requests = (page) => page.evaluate(() => [...(window.__previewRequestLog ?? [])]);
const peerRequests = async (page) =>
  (await requests(page)).filter((entry) => /\/peers|\/peer\/|peer-control/.test(entry));
const shot = async (page, name) => {
  if (shots) await page.screenshot({ path: join(shots, `peers-${name}.png`) });
};

/** The visible elements a selector matches that leave the view, and a page that scrolls sideways. */
const outside = (page, selector) =>
  page.evaluate((sel) => {
    const width = document.documentElement.clientWidth;
    const out = [];
    if (document.documentElement.scrollWidth > width + 1)
      out.push(`the page is ${document.documentElement.scrollWidth} wide in ${width}`);
    for (const element of document.querySelectorAll(sel)) {
      if (!element.checkVisibility()) continue;
      const box = element.getBoundingClientRect();
      if (box.left < -0.5 || box.right > width + 0.5)
        out.push(`${element.outerHTML.slice(0, 90)} spans ${box.left} to ${box.right}`);
    }
    return out;
  }, selector);

/** Clicks a summary and reports whether its content, hidden before, shows one frame later. */
const opensInOneFrame = (page, summary, content) =>
  page.evaluate(
    ([s, c]) =>
      new Promise((resolve) => {
        const shown = () => document.querySelector(c)?.checkVisibility() === true;
        // Hidden while closed, shown in the next frame after the click.
        if (shown()) return resolve(false);
        document.querySelector(s).click();
        requestAnimationFrame(() => resolve(shown()));
      }),
    [summary, content],
  );

const failures = [];
async function check(name, run) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`not ok - ${name}\n${error.stack}`);
  }
}

try {
  await check('settings row: copy, limits empty, a set limit saved and cleared', async () => {
    const { context, page, errors } = await open('on');
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: 'Sessions', exact: true }).click();
    const label = settings.getByText('Let chats use other accounts', { exact: true });
    await label.waitFor();
    await label.scrollIntoViewIfNeeded();
    const row = settings.locator('label[for="peer-control"]');
    const text = await row.textContent();
    assert.ok(text.includes('This setting applies to this computer only.'), text);
    assert.ok(text.includes(CEILING), text);
    assert.equal(await settings.locator('#peer-control').getAttribute('data-state'), 'checked');
    // Nothing read for peers while the row shows.
    assert.deepEqual(await peerRequests(page), []);
    // The limits open within one frame, every field empty with "No limit".
    assert.equal(
      await opensInOneFrame(page, '[data-peer-limits] > summary', '[data-peer-limit]'),
      true,
      'the limits are there one frame after the click',
    );
    // With no limit set, the note says what still bounds a tree (X24).
    assert.equal(await settings.getByText(LIMITS_NOTE, { exact: true }).count(), 1);
    const fields = settings.locator('[data-peer-limit]');
    assert.equal(await fields.count(), 9);
    for (const field of await fields.all()) {
      assert.equal(await field.inputValue(), '');
      assert.equal(await field.getAttribute('placeholder'), 'No limit');
    }
    assert.equal(
      await settings.getByText('Never skip permission questions in chats a peer started').count(),
      1,
    );
    assert.equal(
      await settings.locator('[data-peer-never-skip]').getAttribute('data-state'),
      'unchecked',
    );
    await shot(page, 'settings');
    // A set value is saved and shown.
    const depth = settings.locator('[data-peer-limit="maxDepth"]');
    await depth.fill('3');
    await depth.press('Enter');
    await page.waitForFunction(() =>
      (window.__previewPeers?.writes ?? []).includes('settings {"peerLimits":{"maxDepth":3}}'),
    );
    await page.waitForTimeout(200);
    assert.equal(await depth.inputValue(), '3');
    // Emptied, it is cleared: no limit again.
    await depth.fill('');
    await depth.press('Enter');
    await page.waitForFunction(() =>
      (window.__previewPeers?.writes ?? []).includes('settings {"peerLimits":{"maxDepth":null}}'),
    );
    assert.equal(await depth.inputValue(), '');
    // A refused value says why and saves nothing.
    const before = (await record(page)).writes.length;
    await depth.fill('0');
    await depth.press('Enter');
    await settings.getByText('A limit is a whole number of 1 or more.').waitFor();
    assert.equal((await record(page)).writes.length, before);
    await context.close();
    assert.deepEqual(errors, []);
  });

  await check('account select and note hold the real values, with no suggested text', async () => {
    const { context, page, errors } = await open('on');
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: 'Accounts', exact: true }).click();
    const work = settings.locator('[data-peer-account="1"]');
    const home = settings.locator('[data-peer-account="2"]');
    await work.waitFor();
    assert.equal(
      await work.locator('[data-peer-access-select]').textContent(),
      'Call and be started',
    );
    assert.equal(await home.locator('[data-peer-access-select]').textContent(), 'Only call');
    assert.equal(
      await work.locator('[data-peer-note]').inputValue(),
      'Long reviews and release planning',
    );
    assert.equal(await home.locator('[data-peer-note]').inputValue(), '');
    assert.equal(await home.locator('[data-peer-note]').getAttribute('placeholder'), '');
    await shot(page, 'accounts');
    // Choosing saves at once.
    await home.locator('[data-peer-access-select]').click();
    await page.locator('[data-peer-access="off"]').click();
    await page.waitForFunction(() =>
      (window.__previewPeers?.writes ?? []).includes('account 2 {"peer_access":"off"}'),
    );
    // A note saves on Enter, trimmed.
    await home.locator('[data-peer-note]').fill('  Quick fixes ');
    await home.locator('[data-peer-note]').press('Enter');
    await page.waitForFunction(() =>
      (window.__previewPeers?.writes ?? []).includes('account 2 {"peer_note":"Quick fixes"}'),
    );
    await context.close();
    assert.deepEqual(errors, []);
  });

  await check(
    'disclosure: opens within one frame, read once on open, never on a timer',
    async () => {
      const { context, page, errors } = await open('on', `project/${PROJECT}/session/${ID.caller}`);
      await page.locator(`[data-chat-pane="${ID.caller}"][data-chat-status="ready"]`).waitFor();
      const summary = page.locator(`[data-peer-chats="${ID.caller}"] > summary`);
      await summary.waitFor();
      assert.equal(await summary.textContent(), 'Chats this chat started (2)');
      await page.waitForTimeout(1500);
      assert.equal(
        (await record(page)).listReads[ID.caller],
        undefined,
        'nothing read before open',
      );
      assert.equal(
        await opensInOneFrame(
          page,
          `[data-peer-chats="${ID.caller}"] > summary`,
          '[data-peer-chats-list]',
        ),
        true,
        'the list is there one frame after the click',
      );
      await page.locator('[data-peer-chat]').nth(1).waitFor();
      assert.equal(await page.locator('[data-peer-chat]').count(), 2);
      assert.equal((await record(page)).listReads[ID.caller], 1);
      const first = await page.locator(`[data-peer-chat="${ID.child}"]`).textContent();
      assert.ok(first.includes('Peer of "Plan the release" on Home'), first);
      assert.ok(first.includes('claude-opus-5-5 · high'), first);
      assert.ok(first.includes('Stop'), first);
      await shot(page, 'disclosure');
      // No timer: still one read after five more seconds.
      await page.waitForTimeout(5000);
      assert.equal((await record(page)).listReads[ID.caller], 1);
      // Closed and opened again with nothing changed: no new read.
      await summary.click();
      await summary.click();
      await page.waitForTimeout(500);
      assert.equal((await record(page)).listReads[ID.caller], 1);
      await context.close();
      assert.deepEqual(errors, []);
    },
  );

  await check('takeover line, and Hand back', async () => {
    const { context, page, errors } = await open(
      'on',
      `project/${PROJECT}/session/${ID.takenOver}`,
    );
    const took = page.locator('[data-peer-takeover="took"]');
    await took.waitFor();
    assert.ok((await took.textContent()).includes('You took over this chat.'));
    const handBack = took.locator('[data-peer-hand-back]');
    assert.equal(await handBack.textContent(), 'Hand back to Plan the release');
    await shot(page, 'took-over');
    await handBack.click();
    const using = page.locator('[data-peer-takeover="using"]');
    await using.waitFor();
    const text = await using.textContent();
    assert.ok(
      text.includes(
        'Another chat is using this chat. Typing here takes it over. Answering its questions does not.',
      ),
      text,
    );
    assert.ok(
      text.includes(
        'The chat box keeps what you type until this chat is free. The terminal view sends keys at once.',
      ),
      text,
    );
    assert.ok((await record(page)).writes.includes(`hand-back ${ID.takenOver}`));
    // A chat no other chat started has no line.
    await page.goto(new URL(`project/${PROJECT}/session/${ID.mover}`, base).href);
    await page.locator(`[data-chat-pane="${ID.mover}"][data-chat-status="ready"]`).waitFor();
    assert.equal(await page.locator('[data-peer-takeover]').count(), 0);
    await context.close();
    assert.deepEqual(errors, []);
  });

  await check('move marker: both accounts, its note on open, Cancel already done', async () => {
    const { context, page, errors } = await open('on', `project/${PROJECT}/session/${ID.mover}`);
    const pending = page.locator('[data-peer-move="pending"]');
    await pending.waitFor();
    assert.equal(
      await pending.textContent(),
      'Moving from Work to Home after this turn. This chat stops here and goes on there',
    );
    assert.equal((await record(page)).noteReads, 0, 'the note is not read before it opens');
    await page.locator('[data-peer-move-note] > summary').click();
    await page.getByText(NOTE).waitFor();
    assert.equal((await record(page)).noteReads, 1);
    await shot(page, 'move');
    // Another window cancelled it first: this Cancel answers the same, with no error.
    await page.evaluate(() => {
      window.__previewPeers.cancels = 1;
    });
    await page.locator('[data-peer-move-cancel]').click();
    await page.locator('[data-peer-move="cancelled"]').waitFor();
    assert.equal(
      await page.locator('[data-peer-move="cancelled"]').textContent(),
      'The move from Work to Home was cancelled',
    );
    assert.equal(
      await page.locator('[data-peer-move="pending"]').textContent(),
      'Asked to move from Work to Home after its turn',
    );
    assert.equal(await page.locator('[data-peer-move-cancel]').count(), 0);
    assert.equal(await page.locator('[data-peer-move-answer]').count(), 0);
    assert.equal(await page.locator('[data-sonner-toast]').count(), 0, 'no error toast');
    await context.close();
    assert.deepEqual(errors, []);
  });

  await check('a done continue: its scheduled marker names no source', async () => {
    const { context, page, errors } = await open('on', `project/${PROJECT}/session/${ID.moved}`);
    const done = page.locator('[data-peer-move="done"]');
    await done.waitFor();
    assert.equal(await done.textContent(), 'Moved to Home');
    // The chat is on Home now, so its earlier marker must not read "from Home to Home".
    assert.equal(
      await page.locator('[data-peer-move="pending"]').textContent(),
      'Asked to move to Home after its turn',
    );
    await context.close();
    assert.deepEqual(errors, []);
  });

  await check('a continue with its account line draws one moved line (X54)', async () => {
    const { context, page, errors } = await open('on', `project/${PROJECT}/session/${ID.paired}`);
    const done = page.locator('[data-peer-move="done"]');
    await done.waitFor();
    assert.equal(await done.textContent(), 'Moved from Work to Home');
    // The account switch of the same move draws no line of its own.
    assert.equal(await page.locator('p[data-chat-marker="account"]').count(), 0);
    assert.equal(
      await page.locator('[data-chat-marker]', { hasText: /Moved/ }).count(),
      1,
      'one moved line',
    );
    // The asked line stays, and so does the moved chat's first message.
    assert.equal(
      await page.locator('[data-peer-move="pending"]').textContent(),
      'Asked to move to Home after its turn',
    );
    await page
      .locator('[data-chat-turn-role="user"]', { hasText: '[Puddle] This chat moved itself' })
      .waitFor();
    // The note stays closed and is read once, on the first open only.
    assert.equal((await record(page)).noteReads, 0, 'the note is not read before it opens');
    const summary = page.locator('[data-peer-move-note] > summary');
    await summary.click();
    await page.locator('[data-peer-move-note-text]', { hasText: PAIRED_NOTE }).waitFor();
    await summary.click();
    await summary.click();
    await page.locator('[data-peer-move-note-text]', { hasText: PAIRED_NOTE }).waitFor();
    assert.equal((await record(page)).noteReads, 1);
    await shot(page, 'paired');
    await context.close();
    assert.deepEqual(errors, []);
  });

  const LOOKS = [
    { name: 'dark-1440', scheme: 'dark', viewport: WIDE },
    { name: 'light-390', scheme: 'light', viewport: { width: 390, height: 844 } },
    { name: 'dark-390', scheme: 'dark', viewport: { width: 390, height: 844 } },
  ];
  const SETTINGS_PARTS =
    'label[for="peer-control"], [data-peer-limits], [data-peer-limit], [data-peer-never-skip]';
  const ACCOUNT_PARTS = '[data-peer-account], [data-peer-access-select], [data-peer-note]';
  const CHAT_PARTS =
    '[data-peer-chats], [data-peer-chat], [data-peer-move], [data-peer-move-cancel], [data-peer-move-note], [data-peer-takeover], [data-peer-hand-back]';
  for (const look of LOOKS) {
    await check(`${look.name}: settings, accounts and chat surfaces fit the view`, async () => {
      const { context, page, errors } = await open('on', `project/${PROJECT}`, look);
      await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
      const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
      await settings.getByRole('button', { name: 'Sessions', exact: true }).click();
      const label = settings.getByText('Let chats use other accounts', { exact: true });
      await label.waitFor();
      await label.scrollIntoViewIfNeeded();
      await settings.locator('[data-peer-limits] > summary').click();
      await settings.locator('[data-peer-limit="maxDepth"]').scrollIntoViewIfNeeded();
      await shot(page, `settings-${look.name}`);
      assert.deepEqual(await outside(page, SETTINGS_PARTS), []);
      await settings.getByRole('button', { name: 'Accounts', exact: true }).click();
      await settings.locator('[data-peer-account="2"]').waitFor();
      await settings.locator('[data-peer-account="2"]').scrollIntoViewIfNeeded();
      await shot(page, `accounts-${look.name}`);
      assert.deepEqual(await outside(page, ACCOUNT_PARTS), []);
      await page.keyboard.press('Escape');

      const chatAt = async (id) => {
        await page.goto(new URL(`project/${PROJECT}/session/${id}`, base).href);
        await page.locator(`[data-chat-pane="${id}"][data-chat-status="ready"]`).waitFor();
      };
      await chatAt(ID.caller);
      await page.locator(`[data-peer-chats="${ID.caller}"] > summary`).click();
      await page.locator('[data-peer-chat]').nth(1).waitFor();
      await shot(page, `disclosure-${look.name}`);
      assert.deepEqual(await outside(page, CHAT_PARTS), []);
      await chatAt(ID.mover);
      await page.locator('[data-peer-move-cancel]').waitFor();
      await page.locator('[data-peer-move-note] > summary').click();
      await page.getByText(NOTE).waitFor();
      await shot(page, `move-${look.name}`);
      assert.deepEqual(await outside(page, CHAT_PARTS), []);
      await chatAt(ID.paired);
      await page.locator('[data-peer-move="done"]').waitFor();
      await page.locator('[data-peer-move-note] > summary').click();
      await page.locator('[data-peer-move-note-text]', { hasText: PAIRED_NOTE }).waitFor();
      await shot(page, `paired-${look.name}`);
      assert.deepEqual(await outside(page, CHAT_PARTS), []);
      await chatAt(ID.takenOver);
      await page.locator('[data-peer-hand-back]').waitFor();
      await shot(page, `took-over-${look.name}`);
      assert.deepEqual(await outside(page, CHAT_PARTS), []);
      await context.close();
      assert.deepEqual(errors, []);
    });
  }

  await check('sidebar glyph and session menu items', async () => {
    const { context, page, errors } = await open('on');
    const glyph = page.locator('[data-session-peer]').first();
    await glyph.waitFor();
    assert.equal(
      await page
        .locator(`[aria-label="Started by Plan the release, consult, read (requested)"]`)
        .count(),
      1,
    );
    assert.equal(
      await page.locator(`[aria-label="Started by Plan the release, delegate, write"]`).count(),
      1,
    );
    const row = page.locator(`a[href$="/session/${ID.caller}"]`).first();
    await row.click({ button: 'right' });
    const menu = page.getByRole('menu');
    await menu.getByText('Turn peers off for this chat').waitFor();
    await menu.getByText('Stop chats this chat started (2)').waitFor();
    await shot(page, 'menu');
    assert.deepEqual(await peerRequests(page), [], 'the menu sends nothing on open');
    await context.close();
    assert.deepEqual(errors, []);
  });

  await check('an older host shows no peer control', async () => {
    const { context, page, errors } = await open(
      'old-host',
      `project/${PROJECT}/session/${ID.takenOver}`,
    );
    await page.locator(`[data-chat-pane="${ID.takenOver}"][data-chat-status="ready"]`).waitFor();
    await page.waitForTimeout(1000);
    assert.equal(await page.locator('[data-peer-takeover]').count(), 0);
    assert.equal(await page.locator('[data-peer-chats]').count(), 0);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: 'Sessions', exact: true }).click();
    await settings.getByText('Continue on another account at a usage limit').waitFor();
    assert.equal(await settings.getByText('Let chats use other accounts').count(), 0);
    assert.deepEqual(await peerRequests(page), []);
    await context.close();
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
}
if (failures.length > 0) {
  console.error(`${failures.length} failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('peers: all checks passed');
