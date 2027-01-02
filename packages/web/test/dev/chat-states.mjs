/* global window, document, getComputedStyle */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// What the chat says Claude is doing (chat-mode C17, roadmap 3.9), on the chat fixture's `?states`
// conversation: the limit banner only with a usage limit, its action opening "Continue on" for the
// account the session menu offers first, the working line static (no animation, with or without
// reduced motion), the waiting banner after a launch that never settles, the permission banner,
// the prompt card from a known `pending_prompt` (C23, C25), and the approximate mark. Synthetic data only. Set SCREENSHOT_DIR to keep pictures in light and
// dark at desktop and phone widths. A limit on one model (fork 81, K19) says which and on which
// account, "Continue on" names only an account with capacity left for that model, and with none
// the same line says so, with no new row.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/chat-fixture.html?states', base).href;

// `time`, when given, fixes the page's clock (it still runs from there) and its zone to UTC, so a
// check of the reset's wording does not depend on the hour of the run.
async function open(options, time) {
  const context = await browser.newContext(time ? { ...options, timezoneId: 'UTC' } : options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  if (time) await page.clock.install({ time: new Date(time) });
  await page.goto(fixture);
  await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
  const call = (name, ...args) =>
    page.evaluate(([method, rest]) => window.chatFixture[method](...rest), [name, args]);
  return { context, page, errors, call };
}

const shot = async (page, name) => {
  if (!process.env.SCREENSHOT_DIR) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `${name}.png`) });
};

try {
  const { context, page, errors, call } = await open({ viewport: { width: 1440, height: 900 } });
  const limit = page.locator('[data-chat-limit]');
  const line = page.locator('[data-chat-status-line]');
  const attention = page.locator('[data-chat-attention]');
  const reason = page.locator('[data-chat-send-reason]');

  // Claude answered and waits: nothing to say.
  await page.waitForTimeout(300);
  assert.equal(await limit.count(), 0, 'No limit banner without a limit');
  assert.equal(await line.count(), 0, 'No working line while Claude waits for the owner');
  assert.equal(await attention.count(), 0);

  // The session's own limit: the banner, with the first signed-in other account.
  await call('update', { limit_reached_at: '2026-12-07T10:00:00.000Z' });
  await limit.waitFor();
  assert.equal((await limit.locator('span').first().textContent()).trim(), 'Usage limit reached.');
  const action = limit.locator('[data-chat-limit-action]');
  // "Spare" is listed before "Home" but is not signed in.
  assert.equal((await action.textContent()).trim(), 'Continue on Home');
  assert.equal(await action.getAttribute('data-chat-limit-action'), '4');
  // A reset time from the transcript's tail.
  await call('tail', { limit: { resetsInMinutes: 90 } });
  await limit.filter({ hasText: /It resets (at|on)/ }).waitFor();
  await action.click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  assert.match(await dialog.getByRole('heading').first().textContent(), /Continue on Home\?/);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  // Light and dark: the limit banner with the composer under it.
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-states-limit-desktop-${theme}`);
  }

  // A limit on one model (K19): the banner says which and on which account, and asks the host
  // about that model. While the host answers, an invisible action keeps the offer's place, so
  // the text does not move. "Home" has capacity left for Fable, so it is still offered.
  const text = limit.locator('span').first();
  const before = await limit.boundingBox();
  const offerWidth = (await text.boundingBox()).width;
  const reserve = limit.locator('[data-chat-limit-reserve]');
  await call('capacity', 'hold');
  await call('tail', { limit: { resetsInMinutes: 90, model: 'Fable' } });
  await limit.filter({ hasText: /^Fable limit reached on Work\. It resets (at|on)/ }).waitFor();
  await reserve.waitFor({ state: 'attached' });
  assert.equal(await action.count(), 0, 'No offer before the host answers');
  assert.equal(await reserve.isVisible(), false);
  assert.equal((await text.boundingBox()).width, offerWidth, 'The text does not move');
  assert.ok(
    (await call('capacityRequests')).some((path) => path.endsWith('?limit_model=Fable')),
    'The read names the limit the chat shows',
  );
  await call('capacity', null);
  await action.waitFor();
  assert.equal((await action.textContent()).trim(), 'Continue on Home');
  assert.equal(await reserve.count(), 0);
  assert.equal((await text.boundingBox()).width, offerWidth, 'The text does not move');
  assert.equal((await limit.boundingBox()).height, before.height, 'Still one line, no new row');
  // Every other signed-in account is spent on Fable: no offer, and the same line says so.
  await call('capacity', { 3: null, 4: 0 });
  await limit.filter({ hasText: /No other account has capacity left for Fable\.$/ }).waitFor();
  assert.match(
    (await text.textContent()).trim(),
    /^Fable limit reached on Work\. It resets (at|on) .+\. No other account has capacity left for Fable\.$/,
  );
  assert.equal(await action.count(), 0, 'No offer of an account spent on that model');
  assert.equal(await limit.locator('[data-chat-limit-reserve]').count(), 0);
  assert.equal((await limit.boundingBox()).height, before.height, 'One height without the action');
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-states-limit-model-desktop-${theme}`);
  }
  // An unknown capacity says nothing.
  await call('capacity', { 3: null, 4: null });
  await limit.filter({ hasNotText: 'No other account' }).waitFor();
  assert.equal(await action.count(), 0);
  // A failed read offers nothing: it withdraws the offer an earlier answer made, which the
  // host no longer stands behind (K19 review: the failure itself is awaited, not a fixed time).
  await call('capacity', null);
  await action.waitFor();
  const asked = (await call('capacityRequests')).length;
  await call('capacity', 'fail');
  await action.waitFor({ state: 'detached' });
  assert.ok((await call('capacityRequests')).length > asked, 'The failed read was sent');
  assert.equal(await limit.locator('[data-chat-limit-reserve]').count(), 0);
  assert.match((await text.textContent()).trim(), /^Fable limit reached on Work\. It resets/);
  assert.doesNotMatch((await text.textContent()).trim(), /No other account/);
  await call('capacity', null);
  await action.waitFor();
  await call('tail', { limit: { resetsInMinutes: 90 } });
  await limit.filter({ hasText: /^Usage limit reached\. It resets/ }).waitFor();

  // No limit, no banner, even with an old rate-limit error that has reset.
  await call('tail', { limit: { resetsInMinutes: -5 } });
  await call('update', { limit_reached_at: null });
  await limit.waitFor({ state: 'detached' });

  // Running a tool: a static line that counts its time.
  await call('tail', { openTool: { name: 'Bash', secondsAgo: 5 } });
  await call('update', { status: 'running' });
  await line.filter({ hasText: /^Running Bash, \d+ s/ }).waitFor();
  const first = await line.textContent();
  await page.waitForFunction(
    (before) => document.querySelector('[data-chat-status-line]')?.textContent !== before,
    first,
    { timeout: 3000 },
  );
  const motionless = async () =>
    line.evaluate((element) => {
      const nodes = [element, ...element.querySelectorAll('*')];
      return {
        animations: element.getAnimations({ subtree: true }).length,
        moving: nodes.filter((node) => {
          const style = getComputedStyle(node);
          return style.animationName !== 'none' || style.transitionDuration !== '0s';
        }).length,
      };
    });
  assert.deepEqual(await motionless(), { animations: 0, moving: 0 }, 'The line never moves');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await call('update', { status: 'running' });
  await page.waitForTimeout(1200);
  assert.deepEqual(await motionless(), { animations: 0, moving: 0 }, 'Still static, reduced');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // Approximate without Claude's hooks.
  await call('update', { native_sync: 'fallback' });
  await page.locator('[data-chat-status-approximate]').waitFor();
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-states-running-desktop-${theme}`);
  }
  await call('update', { native_sync: 'full' });

  // A probable permission: waiting with a call still open.
  await call('update', { status: 'waiting_input' });
  await page.locator('[data-chat-attention="permission"]').waitFor();
  assert.equal(await line.count(), 0, 'The banner stands in for the line');
  assert.equal(
    await reason.filter({ hasText: 'probably for a permission' }).count(),
    0,
    'The composer does not repeat the banner',
  );
  // A known prompt (C23): the session's pending_prompt replaces the guess, and
  // Send stays blocked. Unknown or none open falls back to the guess.
  const send = page.locator('[data-chat-composer] [data-chat-send]');
  await call('update', {
    pending_prompt: {
      id: '22222222-2222-4222-8222-222222222222',
      opened_at: '2026-12-07T10:00:00.000Z',
      kind: 'permission',
      tool_name: 'Bash',
      preview: { tool: 'Bash', command: 'npm test' },
    },
  });
  // Since C25 the prompt card stands in for the banner. This fixture's host
  // cannot answer from the chat, so the card offers the terminal only.
  const card = page.locator('[data-chat-prompt][data-chat-prompt-view="terminal"]');
  await card.waitFor();
  assert.equal(await attention.count(), 0, 'The card stands in for the banner');
  assert.match(await card.textContent(), /Claude asks to use Bash/);
  assert.equal(await card.locator('[data-chat-prompt-answer]').count(), 0);
  assert.equal(await send.isDisabled(), true, 'Send is blocked while a prompt is open');
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-states-prompt-desktop-${theme}`);
  }
  await call('update', { pending_prompt: null });
  await page.locator('[data-chat-attention="permission"]').waitFor();
  await call('update', { pending_prompt: undefined });
  await page.locator('[data-chat-attention="permission"]').waitFor();
  await call('tail', {});

  // A launch that never settles: Starting, then the waiting banner after 8 s.
  await call('update', { status: 'exited' });
  await line.filter({ hasText: 'Not running' }).waitFor();
  assert.equal(await reason.count(), 0, 'Resume is the composer’s only word while stopped');
  await call('update', { status: 'starting' });
  await line.filter({ hasText: 'Starting' }).waitFor();
  await page.locator('[data-chat-attention="waiting"]').waitFor({ timeout: 12000 });
  assert.equal(await line.count(), 0);
  assert.equal(await reason.count(), 0, 'The composer does not repeat the banner');
  assert.equal(
    await page.locator('[data-chat-composer] [data-chat-send]').isDisabled(),
    true,
    'Send stays blocked',
  );
  const shown = await call('terminalShown');
  await page.locator('[data-chat-attention-action]').click();
  assert.equal(await call('terminalShown'), shown + 1, 'Show terminal switches to the terminal');
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-states-waiting-desktop-${theme}`);
  }
  // Reaching waiting_input settles the launch.
  await call('update', { status: 'waiting_input' });
  await attention.waitFor({ state: 'detached' });

  // Latest stays above the band, whatever the band holds.
  await call('update', { limit_reached_at: '2026-12-07T10:00:00.000Z' });
  await limit.waitFor();
  const footer = await page.locator('[data-chat-footer]').boundingBox();
  const pane = page.locator('[data-chat-pane]');
  await pane.evaluate((element) => (element.scrollTop = 0));
  const latest = page.locator('[data-chat-latest]');
  if ((await latest.count()) > 0) {
    const box = await latest.boundingBox();
    assert.ok(box.y + box.height <= footer.y, 'Latest sits above the band');
  }

  assert.deepEqual(errors, []);
  await context.close();

  // Phone width, with a touch screen: the same banner, with larger targets. A reset 90 minutes
  // away is on the same day at noon ("It resets at 13:30.") and on the next day at 23:00, the
  // longer wording ("It resets on 19 Dec at 00:30."), so the page's clock is fixed at each (T2).
  let phone;
  let phoneAction;
  let phoneBanner;
  let phoneHeight;
  for (const time of ['2026-12-18T12:00:00Z', '2026-12-18T23:00:00Z']) {
    if (phone) await phone.context.close();
    phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true }, time);
    await phone.call('update', { limit_reached_at: '2026-12-07T10:00:00.000Z' });
    await phone.call('tail', { limit: { resetsInMinutes: 90 } });
    phoneAction = phone.page.locator('[data-chat-limit-action]');
    await phoneAction.waitFor();
    const target = await phoneAction.boundingBox();
    assert.ok(target.height >= 32, `Continue is ${target.height}px tall on a touch screen`);
    for (const theme of ['light', 'dark']) {
      await phone.call('theme', theme);
      await shot(phone.page, `chat-states-limit-phone-${time.slice(11, 13)}-${theme}`);
    }
    // With no account to offer, the banner keeps the height the larger target gave it (K19).
    phoneBanner = phone.page.locator('[data-chat-limit]');
    phoneHeight = (await phoneBanner.boundingBox()).height;
    await phone.call('capacity', { 3: null, 4: 0 });
    await phoneBanner.filter({ hasText: 'No other account has capacity left.' }).waitFor();
    assert.equal(await phoneAction.count(), 0);
    assert.equal(
      (await phoneBanner.boundingBox()).height,
      phoneHeight,
      `One height on a phone at ${time}`,
    );
  }
  // The kept height holds for one width only (T2 review): the phone turns, and the banner starts
  // again from its own height. At 23:00 its words took three rows beside the action at 390 px,
  // and need fewer in landscape, so a held 390 px height would leave an empty, taller island.
  // Two frames let the resize observer run. The natural height is read with min-height cleared
  // and put back in the same task, so nothing paints in between.
  const settled = () =>
    phoneBanner.evaluate(
      (element) =>
        new Promise((resolve) =>
          window.requestAnimationFrame(() =>
            window.requestAnimationFrame(() => {
              const held = element.getBoundingClientRect().height;
              const kept = element.style.minHeight;
              element.style.minHeight = '';
              const natural = element.getBoundingClientRect().height;
              element.style.minHeight = kept;
              resolve({ held, natural });
            }),
          ),
        ),
    );
  await phone.page.setViewportSize({ width: 844, height: 390 });
  const turned = await settled();
  console.log(
    `phone turned: held ${turned.held}, natural ${turned.natural}, upright ${phoneHeight}`,
  );
  assert.equal(
    turned.held,
    turned.natural,
    'A new width starts again from the banner’s own height',
  );
  assert.ok(turned.held < phoneHeight, `Lower in landscape: ${turned.held} against ${phoneHeight}`);
  // Turned back, the same: the words alone, without the action that made three rows.
  await phone.page.setViewportSize({ width: 390, height: 844 });
  const upright = await settled();
  assert.equal(upright.held, upright.natural, 'Turned back, it starts again too');
  // The same with a model's longer words (K19 review): while the host answers, with the offer,
  // and with none left for that model. A reset 30 hours away is always on another day, the
  // longer wording ("It resets on 14 Dec at 09:05."), whatever the time of the run.
  const phoneReserve = phone.page.locator('[data-chat-limit-reserve]');
  await phone.call('capacity', 'hold');
  await phone.call('tail', { limit: { resetsInMinutes: 30 * 60, model: 'Fable' } });
  await phoneBanner.filter({ hasText: /^Fable limit reached on Work\. It resets/ }).waitFor();
  await phoneReserve.waitFor({ state: 'attached' });
  const pending = (await phoneBanner.boundingBox()).height;
  await phone.call('capacity', null);
  await phoneAction.waitFor();
  const offered = (await phoneBanner.boundingBox()).height;
  for (const theme of ['light', 'dark']) {
    await phone.call('theme', theme);
    await shot(phone.page, `chat-states-limit-model-phone-${theme}`);
  }
  await phone.call('capacity', { 3: null, 4: 0 });
  await phoneBanner
    .filter({ hasText: /No other account has capacity left for Fable\.$/ })
    .waitFor();
  const spent = (await phoneBanner.boundingBox()).height;
  for (const theme of ['light', 'dark']) {
    await phone.call('theme', theme);
    await shot(phone.page, `chat-states-limit-model-none-phone-${theme}`);
  }
  console.log(`phone heights with a model: pending ${pending}, offered ${offered}, none ${spent}`);
  assert.equal(offered, pending, 'The offer takes the reserved place on a phone');
  assert.equal(spent, offered, 'One height on a phone with the model named');
  await phone.call('update', { limit_reached_at: null, status: 'exited' });
  await phone.call('tail', {});
  await phone.call('update', { status: 'starting' });
  const phoneWaiting = phone.page.locator('[data-chat-attention="waiting"]');
  await phoneWaiting.waitFor({ timeout: 12000 });
  const show = await phone.page.locator('[data-chat-attention-action]').boundingBox();
  assert.ok(show.height >= 32, `Show terminal is ${show.height}px tall on a touch screen`);
  for (const theme of ['light', 'dark']) {
    await phone.call('theme', theme);
    await shot(phone.page, `chat-states-waiting-phone-${theme}`);
  }
  // A known prompt at phone width (C23): the prompt card since C25.
  await phone.call('update', {
    status: 'waiting_input',
    pending_prompt: {
      id: '22222222-2222-4222-8222-222222222222',
      opened_at: '2026-12-07T10:00:00.000Z',
      kind: 'permission',
      tool_name: 'Bash',
      preview: { tool: 'Bash', command: 'npm test' },
    },
  });
  await phone.page.locator('[data-chat-prompt]').waitFor();
  for (const theme of ['light', 'dark']) {
    await phone.call('theme', theme);
    await shot(phone.page, `chat-states-prompt-phone-${theme}`);
  }
  assert.deepEqual(phone.errors, []);
  await phone.context.close();
  console.log('The chat states its activity, its waits and its limit honestly.');
} finally {
  await browser.close();
}
