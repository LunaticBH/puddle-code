/* global window, document, getComputedStyle */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// The chat header's model and effort (chat-mode C29, roadmap 3.12) against fixture routes: a choice
// is stored with one PUT and nothing is typed into the terminal, Apply shows only for a change made
// while Claude is live, is disabled while Claude runs, and runs the runtime inspection and then the
// restart with that inspection's fingerprint. After the Apply, a first reply from another model
// shows the mismatch notice. A restart with no observed outcome is sent once and leaves Apply with
// a note until the session is seen stopped. On a selected runtime release without launchOptions
// the pickers are read-only with "Update the runtime to choose a model", and Use defaults clears
// the stored choice.
// Synthetic data only. Set SCREENSHOT_DIR to keep pictures in light and dark at desktop and phone
// widths.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = (query = '') => new URL(`/test/dev/chat-settings-fixture.html${query}`, base).href;
const SETTINGS = '/api/sessions/00000000-0000-4000-8000-0000000000c1/agent-settings';
const RUNTIME = '/api/sessions/00000000-0000-4000-8000-0000000000c1/runtime';

async function open(options, query = '') {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture(query));
  await page.locator('[data-chat-pane][data-chat-status="ready"]').waitFor();
  await page.locator('[data-chat-header]').waitFor();
  const call = (name, ...args) =>
    page.evaluate(([method, rest]) => window.chatSettings[method](...rest), [name, args]);
  return { context, page, errors, call };
}

const shot = async (page, name) => {
  if (!process.env.SCREENSHOT_DIR) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `${name}.png`) });
};

const writes = (requests) => requests.filter((request) => request.method !== 'GET');

try {
  const { context, page, errors, call } = await open({ viewport: { width: 1440, height: 900 } });
  const header = page.locator('[data-chat-header]');
  const model = header.locator('[data-chat-model]');
  const effort = header.locator('[data-chat-effort]');
  const apply = header.locator('[data-chat-apply]');

  // The defaults, with the model Claude answered with beside them.
  assert.match(await model.textContent(), /Model: Default/);
  assert.match(await effort.textContent(), /Effort: Default/);
  assert.match(
    await header.locator('[data-chat-answered-model]').textContent(),
    /Claude answered with claude-opus-4-1/,
  );
  assert.equal(await apply.count(), 0, 'Nothing to apply yet');
  // The header lies above the list: the first message is not under it.
  const headerBox = await page.locator('[data-chat-header-band]').boundingBox();
  const first = await page.locator('[data-chat-item]').first().boundingBox();
  assert.ok(headerBox && first && first.y >= headerBox.y + headerBox.height, 'List clears it');
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-settings-default-desktop-${theme}`);
  }

  // Choosing Sonnet stores it with one PUT and writes nothing to the terminal.
  await model.click();
  await page.locator('[data-chat-model-option="sonnet"]').click();
  await apply.waitFor();
  assert.deepEqual(writes(await call('requests')), [
    { method: 'PUT', path: SETTINGS, body: { model: 'sonnet', effort: null } },
  ]);
  assert.match(await model.textContent(), /Sonnet/);
  assert.equal(await apply.isEnabled(), true);
  // The effort follows with the model kept.
  await effort.click();
  await page.locator('[data-chat-effort-option="high"]').click();
  await page.locator('[data-chat-effort="high"]').waitFor();
  assert.deepEqual(writes(await call('requests')).at(-1), {
    method: 'PUT',
    path: SETTINGS,
    body: { model: 'sonnet', effort: 'high' },
  });
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-settings-pending-desktop-${theme}`);
  }

  // While Claude runs, Apply waits and says so.
  await call('update', { status: 'running' });
  await page.locator('[data-chat-apply]:disabled').waitFor();
  assert.match(
    await header.locator('[data-chat-header-note]').textContent(),
    /Apply once Claude finishes this turn/,
  );
  await call('update', { status: 'waiting_input' });
  await page.locator('[data-chat-apply]:enabled').waitFor();

  // Apply inspects, then restarts with the inspection's fingerprint.
  await apply.click();
  const restart = page.locator('[data-runtime-restart]');
  await restart.waitFor();
  assert.match(await page.getByRole('dialog').textContent(), /Background commands and subagents/);
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-settings-apply-desktop-${theme}`);
  }
  assert.equal(
    writes(await call('requests')).filter((request) => request.path.startsWith(RUNTIME)).length,
    0,
    'Opening the dialog restarts nothing',
  );
  await restart.click();
  await page.getByText('The replacement was observed').waitFor();
  const runtime = (await call('requests')).filter((request) => request.path.startsWith(RUNTIME));
  // Inspect, restart once, then the dialog reads the replacement again.
  assert.deepEqual(
    runtime.map((request) => `${request.method} ${request.path}`),
    [`GET ${RUNTIME}`, `POST ${RUNTIME}/restart`, `GET ${RUNTIME}`],
  );
  assert.deepEqual(runtime[1].body, { fingerprint: 'f'.repeat(64) });
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await apply.count(), 0, 'Applied');

  // The first reply after the Apply came from another model: the notice says so.
  await call('append', 'sa2', 30, 'claude-opus-4-1');
  const mismatch = header.locator('[data-chat-model-mismatch]');
  await mismatch.waitFor();
  assert.match(await mismatch.textContent(), /Claude answered with claude-opus-4-1, not Sonnet\./);
  assert.equal(await header.locator('[data-chat-use-default-model]').count(), 1);
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-settings-mismatch-desktop-${theme}`);
  }
  await header.locator('[data-chat-mismatch-dismiss]').click();
  await mismatch.waitFor({ state: 'detached' });

  // A restart with no observed outcome is never sent again. Apply stays, with a note that the
  // choice may already be in effect, until the session is seen stopped and resumes with it.
  await model.click();
  await page.locator('[data-chat-model-option="opus"]').click();
  await apply.waitFor();
  await call('failRestart');
  await apply.click();
  await restart.waitFor();
  await restart.click();
  await page.getByRole('dialog').getByRole('alert').waitFor();
  const restarts = (await call('requests')).filter(
    (request) => request.method === 'POST' && request.path === `${RUNTIME}/restart`,
  );
  assert.equal(restarts.length, 2, 'The failed restart was sent once');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await apply.count(), 1, 'Apply stays offered');
  assert.match(
    await header.locator('[data-chat-header-note]').textContent(),
    /The last restart may already have applied this choice\./,
  );
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-settings-uncertain-desktop-${theme}`);
  }
  await call('update', { status: 'exited' });
  await apply.waitFor({ state: 'detached' });
  assert.equal(await header.locator('[data-chat-header-note]').count(), 0, 'Settled by the stop');
  await call('update', { status: 'waiting_input' });
  assert.equal(
    (await call('requests')).filter((request) => request.path === `${RUNTIME}/restart`).length,
    2,
    'Nothing was resent',
  );

  // Another model name, typed in place and checked before it is sent.
  await model.click();
  await page.locator('[data-chat-model-other]').click();
  const field = header.locator('[data-chat-model-input]');
  await field.waitFor();
  await field.fill('-p');
  await field.press('Enter');
  assert.equal(await field.count(), 1, 'An option-like name is not sent');
  await field.fill('claude-opus-5-5');
  await field.press('Enter');
  await page.locator('[data-chat-model="claude-opus-5-5"]').waitFor();
  assert.deepEqual(writes(await call('requests')).at(-1), {
    method: 'PUT',
    path: SETTINGS,
    body: { model: 'claude-opus-5-5', effort: 'high' },
  });

  // A refusal keeps the stored choice and says why in fixed wording.
  await call('reply', 409, 'launch_options_unsupported');
  await model.click();
  await page.locator('[data-chat-model-option="haiku"]').click();
  await page.getByText('Update the runtime to choose a model').waitFor();
  assert.equal(
    writes(await call('requests')).filter((request) => request.method === 'INPUT').length,
    0,
    'Nothing was ever typed into the terminal',
  );
  assert.deepEqual(errors, []);
  await context.close();

  // An older selected release: read-only, with Use defaults for the stored choice.
  {
    const old = await open({ viewport: { width: 1440, height: 900 } }, '?old');
    const oldHeader = old.page.locator('[data-chat-header]');
    assert.match(await oldHeader.textContent(), /Model: Opus/);
    assert.match(await oldHeader.textContent(), /Effort: Max/);
    assert.match(await oldHeader.textContent(), /Update the runtime to choose a model/);
    assert.equal(await oldHeader.locator('button[data-chat-model]').count(), 0, 'No menu');
    for (const theme of ['light', 'dark']) {
      await old.call('theme', theme);
      await shot(old.page, `chat-settings-outdated-desktop-${theme}`);
    }
    await oldHeader.locator('[data-chat-use-defaults]').click();
    await oldHeader.locator('[data-chat-model=""]').waitFor();
    assert.deepEqual(writes(await old.call('requests')), [
      { method: 'PUT', path: SETTINGS, body: { model: null, effort: null } },
    ]);
    assert.equal(await oldHeader.locator('[data-chat-use-defaults]').count(), 0);
    assert.deepEqual(old.errors, []);
    await old.context.close();
  }

  // A long transcript scrolled under the header band (roadmap responsiveness L1): the band is an
  // opaque ground with no backdrop filter, in both themes and under a host accent, so the text
  // behind it never shows through.
  {
    const long = await open({ viewport: { width: 1440, height: 900 } }, '?long');
    const list = long.page.locator('[data-chat-pane][data-chat-status="ready"]');
    await long.page.locator('[data-chat-item]').nth(20).waitFor({ state: 'attached' });
    await list.evaluate((element) => {
      const scroller = [element, ...element.querySelectorAll('*')].find(
        (node) => node.scrollHeight > node.clientHeight + 200,
      );
      scroller.scrollTop = scroller.scrollHeight / 2;
    });
    await long.page.waitForTimeout(300);
    const band = long.page.locator('[data-chat-header-band]');
    const under = await band.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return [...document.querySelectorAll('[data-chat-item]')].some((item) => {
        const at = item.getBoundingClientRect();
        return at.top < box.bottom && at.bottom > box.top;
      });
    });
    assert.ok(under, 'An item lies under the header band');
    const paint = () =>
      band.evaluate((element) => ({
        background: getComputedStyle(element).backgroundColor,
        filter: getComputedStyle(element).backdropFilter,
      }));
    for (const accent of [false, true]) {
      let keys = [];
      for (const theme of ['light', 'dark']) {
        await long.call('theme', theme);
        if (accent)
          keys = await long.page.evaluate(async (value) => {
            const { hostPalette } = await import('/src/features/host/host-palette.ts');
            const { cssTokenReader } = await import('/src/lib/appearance/theme.ts');
            const palette = hostPalette('blue', value, cssTokenReader());
            for (const [key, colour] of Object.entries(palette))
              document.documentElement.style.setProperty(key, colour);
            return Object.keys(palette);
          }, theme);
        const { background, filter } = await paint();
        assert.equal(filter, 'none', `no backdrop filter (${theme}, accent ${accent})`);
        // An rgb() colour has no alpha: a translucent ground would read rgba().
        assert.match(background, /^rgb\(\d+, \d+, \d+\)$/, `${theme}, accent ${accent}`);
        await shot(long.page, `chat-settings-band-long-${theme}${accent ? '-accent' : ''}`);
        await long.page.evaluate((names) => {
          for (const key of names) document.documentElement.style.removeProperty(key);
        }, keys);
      }
    }
    assert.deepEqual(long.errors, []);
    await long.context.close();
  }

  // Phone width, with touch: the header fits and its targets grow.
  {
    const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const phoneHeader = phone.page.locator('[data-chat-header]');
    const box = await phoneHeader.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, 'The header fits the phone');
    const target = await phoneHeader.locator('[data-chat-model]').boundingBox();
    assert.ok(target && target.height >= 32, 'The picker grows on a coarse pointer');
    await phoneHeader.locator('[data-chat-model]').click();
    await phone.page.locator('[data-chat-model-option="opus"]').click();
    await phoneHeader.locator('[data-chat-apply]').waitFor();
    for (const theme of ['light', 'dark']) {
      await phone.call('theme', theme);
      await shot(phone.page, `chat-settings-pending-phone-${theme}`);
    }
    await phone.call('theme', 'dark');
    await phoneHeader.locator('[data-chat-model]').click();
    await phone.page.locator('[data-chat-model-option="opus"]').waitFor();
    await shot(phone.page, 'chat-settings-menu-phone-dark');
    await phone.page.keyboard.press('Escape');
    assert.deepEqual(phone.errors, []);
    await phone.context.close();
  }
  console.log('chat-settings: ok');
} finally {
  await browser.close();
}
