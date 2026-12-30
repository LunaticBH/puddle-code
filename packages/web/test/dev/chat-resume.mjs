/* global window, document */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// One Resume per view (chat-mode roadmap, deviation of 2026-12-30), in the real Workspace of the
// chat toggle fixture. An ended chat drew the composer's Resume and the pane's floating Resume on
// top of each other. Now, at 1024 by 768 with both side panels open (a pane of about 540 px) and
// in the phone layout at 390 by 844, in light and dark: the ended chat shows one Resume, the
// composer's, and no control overlaps it or another control of the composer's band. The terminal
// view of the same session shows the pane's one Resume, uncovered. The two share one pending
// state: a resume sent from the terminal's Resume, its reply held, leaves the chat's Resume
// disabled, and one request reaches the host. When the host refuses a resume because the
// conversation is live in another chat (409 conversation_live), the chat's Resume opens that chat
// after one request. Synthetic data only. Set SCREENSHOT_DIR to keep one picture per layout, view
// and theme.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;

const LAYOUTS = [
  { name: 'desktop', viewport: { width: 1024, height: 768 }, search: '?panels', phone: false },
  { name: 'phone', viewport: { width: 390, height: 844 }, search: '', phone: true },
];

/** Every visible Resume button: its name, whose it is, its box and whether it is disabled. */
const resumeButtons = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('button')]
      .filter((node) => {
        const name = (node.getAttribute('aria-label') ?? node.textContent ?? '').trim();
        if (name !== 'Resume') return false;
        const box = node.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.height > 0 &&
          node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        );
      })
      .map((node) => ({
        chat: node.hasAttribute('data-chat-resume'),
        pane: node.hasAttribute('data-pane-resume'),
        disabled: node.disabled,
      })),
  );

/**
 * What overlaps `selector`'s button: every other visible control whose box meets its box (an
 * ancestor or a descendant aside), and whether the topmost element at its centre and at four
 * points just inside the middle of its edges is the button itself. With `band`, also every pair of controls
 * inside that element whose boxes meet.
 */
const overlaps = (page, selector, band) =>
  page.evaluate(
    ([target, within]) => {
      const visible = (node) => {
        const box = node.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.height > 0 &&
          node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        );
      };
      const meet = (a, b) =>
        a.left < b.right - 0.5 &&
        b.left < a.right - 0.5 &&
        a.top < b.bottom - 0.5 &&
        b.top < a.bottom - 0.5;
      const related = (a, b) => a.contains(b) || b.contains(a);
      const describe = (node) =>
        `${node.tagName.toLowerCase()} "${(node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 30)}"`;
      const controls = [
        ...document.querySelectorAll('button, textarea, input, select, [role="button"]'),
      ].filter(visible);
      const button = document.querySelector(target);
      if (!button) return { missing: true };
      const box = button.getBoundingClientRect();
      const met = controls
        .filter((node) => !related(node, button) && meet(node.getBoundingClientRect(), box))
        .map(describe);
      // The middle of each edge, just inside it: a rounded corner is not the button's to hit.
      const midX = box.left + box.width / 2;
      const midY = box.top + box.height / 2;
      const points = [
        [midX, midY],
        [box.left + 2, midY],
        [box.right - 2, midY],
        [midX, box.top + 2],
        [midX, box.bottom - 2],
      ];
      const covered = points
        .map(([x, y]) => [x, y, document.elementFromPoint(x, y)])
        .filter(([, , top]) => !top || !button.contains(top))
        .map(
          ([x, y, top]) => `${Math.round(x)},${Math.round(y)} ${top ? describe(top) : 'nothing'}`,
        );
      const pairs = [];
      const area = within ? document.querySelector(within) : null;
      if (area) {
        const inside = controls.filter((node) => area.contains(node));
        for (let i = 0; i < inside.length; i++)
          for (let j = i + 1; j < inside.length; j++)
            if (
              !related(inside[i], inside[j]) &&
              meet(inside[i].getBoundingClientRect(), inside[j].getBoundingClientRect())
            )
              pairs.push(`${describe(inside[i])} and ${describe(inside[j])}`);
      }
      return { missing: false, met, covered, pairs };
    },
    [selector, band ?? null],
  );

async function assertClear(page, selector, band, label) {
  const result = await overlaps(page, selector, band);
  assert.equal(result.missing, false, `${label}: no ${selector}`);
  assert.deepEqual(result.met, [], `${label}: a control meets the Resume button`);
  assert.deepEqual(result.covered, [], `${label}: something covers the Resume button`);
  assert.deepEqual(result.pairs, [], `${label}: controls in the band overlap`);
}

const shot = async (page, name) => {
  if (!shots) return;
  await page.waitForTimeout(300);
  const path = join(shots, `${name}.png`);
  await page.screenshot({ path });
  console.log(`Screenshot ${path}`);
};

try {
  for (const layout of LAYOUTS) {
    const context = await browser.newContext({
      viewport: layout.viewport,
      ...(layout.phone ? { hasTouch: true } : {}),
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    const call = (name, ...args) =>
      page.evaluate(([method, rest]) => window.chatToggleFixture[method](...rest), [name, args]);
    await page.goto(new URL(`/test/dev/chat-toggle-fixture.html${layout.search}`, base).href);
    await page.waitForFunction(() => window.chatToggleFixture !== undefined);
    const agent = await page.evaluate(() => window.chatToggleFixture.agent);

    let toggle;
    if (layout.phone) {
      const select = page.locator('.phone-selectors').getByLabel('Session');
      await select.waitFor();
      if ((await select.inputValue()) !== agent) await select.selectOption(agent);
      toggle = page.locator('.phone-selectors .terminal-view-toggle');
    } else {
      toggle = page
        .locator('[data-workspace-pane]')
        .first()
        .locator(`[data-pane-tab="term:${agent}"] .terminal-view-toggle`);
    }
    const chatButton = toggle.getByRole('button', { name: 'Chat', exact: true });
    const terminalButton = toggle.getByRole('button', { name: 'Terminal', exact: true });
    const chat = page.locator(`[data-chat-pane="${agent}"]`);
    const chatResume = page.locator(`[data-chat-composer="${agent}"] [data-chat-resume]`);
    const paneResume = page.locator(`[data-pane-resume="${agent}"]`);
    const footer = `[data-chat-footer="${agent}"]`;

    // The chat opens by default. The session ends.
    await chat.waitFor();
    await call('status', 'exited');
    await chatResume.waitFor();
    if (!layout.phone) {
      const pane = await page.locator('[data-workspace-pane]').first().boundingBox();
      console.log(`${layout.name}: pane ${Math.round(pane.width)} px wide`);
    }

    for (const theme of ['light', 'dark']) {
      await call('theme', theme);
      // The ended chat: one Resume, the composer's, with nothing over it.
      await page.waitForTimeout(200);
      assert.deepEqual(
        await resumeButtons(page),
        [{ chat: true, pane: false, disabled: false }],
        `${layout.name} ${theme}: one Resume in the ended chat`,
      );
      assert.equal(await paneResume.count(), 0, 'The pane draws no Resume over the chat');
      await assertClear(
        page,
        `[data-chat-composer="${agent}"] [data-chat-resume]`,
        footer,
        `${layout.name} ${theme} chat`,
      );
      await shot(page, `chat-resume-${layout.name}-chat-${theme}`);

      // The terminal view of the same session: the pane's one Resume, uncovered.
      await terminalButton.click();
      await paneResume.waitFor();
      await page.waitForTimeout(200);
      assert.deepEqual(
        await resumeButtons(page),
        [{ chat: false, pane: true, disabled: false }],
        `${layout.name} ${theme}: one Resume in the terminal view`,
      );
      await assertClear(
        page,
        `[data-pane-resume="${agent}"]`,
        null,
        `${layout.name} ${theme} terminal`,
      );
      await shot(page, `chat-resume-${layout.name}-terminal-${theme}`);
      await chatButton.click();
      await chatResume.waitFor();
    }

    // One pending state: a resume sent from the terminal's Resume, its reply held, disables the
    // chat's Resume too, and only one request reaches the host.
    await terminalButton.click();
    await paneResume.waitFor();
    await call('holdResume', true);
    const before = await call('resumes');
    await paneResume.click();
    await page.waitForFunction(() => window.chatToggleFixture.resumes() > 0);
    assert.equal(await call('resumes'), before + 1);
    const disabled = (selector) =>
      page.waitForFunction((target) => document.querySelector(target)?.disabled === true, selector);
    // The pane's Resume waits for its reply.
    await disabled(`[data-pane-resume="${agent}"]`);
    await chatButton.click();
    await chatResume.waitFor();
    // The chat's Resume shares that pending state from its first paint.
    assert.equal(await chatResume.isDisabled(), true, 'The chat Resume shares the pending state');
    assert.equal(await paneResume.count(), 0);
    await call('holdResume', false);
    await call('releaseResume');
    await page.waitForFunction((id) => {
      const button = document.querySelector(`[data-chat-composer="${id}"] [data-chat-resume]`);
      return !!button && !button.disabled;
    }, agent);
    assert.equal(await call('resumes'), before + 1, 'Nothing was sent twice');

    // The conversation runs in another chat: the host refuses with 409 conversation_live, and the
    // chat's Resume opens that chat, as the pane's Resume does. One request, never a second.
    const { project, shell } = await page.evaluate(() => ({
      project: window.chatToggleFixture.project,
      shell: window.chatToggleFixture.shell,
    }));
    const live = `/project/${project}/session/${shell}`;
    assert.notEqual(await call('path'), live, 'The live chat is not open yet');
    await call('resumeLive', true);
    const refused = await call('resumes');
    await chatResume.click();
    await page.waitForFunction((want) => window.chatToggleFixture.path() === want, live);
    assert.equal(await call('resumes'), refused + 1, 'One resume request for the refusal');
    await call('resumeLive', false);

    assert.deepEqual(errors, [], `${layout.name}: page errors`);
    await context.close();
    console.log(
      `${layout.name}: one Resume per view in light and dark, one pending state, live chat opened.`,
    );
  }
} finally {
  await browser.close();
}
