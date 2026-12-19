/* global document, getComputedStyle, window */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { contrastRatio } from '../../scripts/contrast.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// The history skill line in Settings → Sessions (28.84, memory and history M14b): the copy of
// every scenario, the gate on an older host and on a remote frontend, one report read per
// opening and none on focus, reconnect or retry, a toggle's and a failed toggle's reads, lines
// hidden while a read is in flight, a click on a line never toggling the switch, the switch not
// moving, both themes and a narrow width. Screenshots are written only when SCREENSHOT_DIR is set.
const FEATURE_MINOR = 84;
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/history-skill-fixture.html', base).href;

const RETRY = 'It tries again when Puddle next starts or a session next starts on this account.';
const COPY = {
  label: 'Let Claude search past chats',
  on: "Each Claude account of this profile gets Puddle's puddle-history skill, unless Puddle cannot safely write there or the account already has its own skill of that name. With it, Claude in an interactive session you start in Puddle can search this profile's past chats and read them, but not change them. A session already running may need a restart to use it.",
  off: 'Claude sessions of this profile get no past-chat search from Puddle. Puddle removes its own unchanged copy of the puddle-history skill from each Claude account where it can safely change the folder. A copy that was changed, and a skill of that name Puddle has no record of adding, are left as they are.',
  readFailed: 'Puddle could not check the Claude accounts of this profile.',
  sharedConflict:
    "The shared skills folder of this profile has its own puddle-history. Puddle never shares that name, because it is kept for Puddle's skill.",
  sharedFailed: 'Puddle could not check the shared skills folder of this profile.',
  cut: 'This profile has more than 64 Claude accounts. Lines show only for the first 64.',
  install_due: `Puddle has not finished adding its current copy of the skill here. ${RETRY}`,
  removal_due: `Puddle has not finished removing its copy of the skill here. ${RETRY}`,
  edited_on:
    'the copy of the skill here was changed, so Puddle leaves it as it is and does not update it.',
  edited_off: 'the copy of the skill here was changed, so Puddle does not remove it.',
  owner_skill:
    'this account has a skills/puddle-history folder or file that Puddle has no record of adding, so Puddle leaves it as it is.',
  link_refused:
    'Puddle found a link where the skill or its staging folder goes, so it changes nothing here.',
  blocked:
    'a file stands where Puddle would make a folder for the skill, so it changes nothing here.',
  ledger_unreadable:
    'Puddle cannot read its record of the skill here (puddle-skills.json), so it changes nothing here.',
  foreign:
    "Puddle cannot confirm this account's folder is one it made, so it changes nothing there.",
  failed: 'Puddle could not check the skill here.',
};
const line = (state, id, label, text) => ({ state, id: String(id), text: `${label}: ${text}` });
const work = (state, text = COPY[state]) => line(state, 1, 'work', text);
const personal = (state, text = COPY[state]) => line(state, 2, 'personal', text);
const profileLine = (state, text) => ({ state, id: null, text });
const EXPECTED = {
  'all-on': { on: true, lines: [work('install_due'), personal('edited', COPY.edited_on)] },
  'all-off': { on: false, lines: [work('removal_due'), personal('edited', COPY.edited_off)] },
  refused: { on: true, lines: [work('link_refused'), personal('blocked')] },
  foreign: { on: true, lines: [work('foreign'), personal('ledger_unreadable')] },
  owner: { on: true, lines: [work('owner_skill'), personal('failed')] },
  'shared-conflict': { on: true, lines: [profileLine('shared', COPY.sharedConflict)] },
  'shared-failed': { on: true, lines: [profileLine('shared', COPY.sharedFailed)] },
  cut: { on: true, lines: [profileLine('cut', COPY.cut)] },
  quiet: { on: true, lines: [] },
  error: { on: true, lines: [profileLine('read-failed', COPY.readFailed)] },
  invalid: { on: true, lines: [profileLine('read-failed', COPY.readFailed)] },
};

const errors = [];
async function open(query, viewport = { width: 1440, height: 900 }) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(`${fixture}${query}`);
  await page.waitForFunction(() => window.historySkillFixture !== undefined);
  return page;
}
const fx = (page, name) => page.evaluate((key) => window.historySkillFixture[key], name);
const reportReads = (page) => fx(page, 'reportReads');
const settingsReads = (page) => fx(page, 'settingsReads');
const lines = (page) =>
  page.$$eval('[data-history-skill-line]', (nodes) =>
    nodes.map((node) => ({
      state: node.getAttribute('data-history-skill-line'),
      id: node.getAttribute('data-account-id'),
      text: node.textContent,
    })),
  );
const sw = (page) => page.locator('#history-skill');
/** Waits for the report read to settle: no read in flight and lines rendered from it. */
async function settled(page, reads = 1) {
  await page.waitForFunction((count) => window.historySkillFixture.reportReads >= count, reads);
  await page.waitForTimeout(300);
}
const description = (page) => page.locator('label[for="history-skill"] span').nth(1).innerText();

try {
  // Each scenario's lines, in order, with the on or off description.
  for (const [scenario, expected] of Object.entries(EXPECTED)) {
    const page = await open(`?scenario=${scenario}`);
    await sw(page).waitFor();
    await settled(page);
    assert.deepEqual(await lines(page), expected.lines, `${scenario}: the lines`);
    assert.equal(
      await description(page),
      expected.on ? COPY.on : COPY.off,
      `${scenario}: the description`,
    );
    assert.equal(await sw(page).getAttribute('aria-checked'), String(expected.on));
    assert.equal(
      await page.locator('label[for="history-skill"] span').first().innerText(),
      COPY.label,
    );
    // The tones: waiting states are muted, every other line is a warning.
    const tones = await page.$$eval('[data-history-skill-line]', (nodes) =>
      nodes.map((node) =>
        node.className.includes('text-warning')
          ? 'warning'
          : node.className.includes('text-fg-muted')
            ? 'muted'
            : 'none',
      ),
    );
    assert.deepEqual(
      tones,
      expected.lines.map((l) =>
        ['install_due', 'removal_due', 'cut'].includes(l.state) ? 'muted' : 'warning',
      ),
      `${scenario}: the tones`,
    );
    if (scenario === 'error' || scenario === 'invalid') {
      // No retry: the fixture's own retry: 1 would make a second read within about a second.
      await page.waitForTimeout(3000);
      assert.equal(await reportReads(page), 1, `${scenario}: no second read`);
    }
    if (
      ['all-on', 'refused', 'shared-conflict', 'error'].includes(scenario) &&
      process.env.SCREENSHOT_DIR
    ) {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => window.historySkillFixture.theme(value), theme);
        await page.waitForTimeout(150);
        await page.screenshot({ path: screenshotPath(`history-skill-${scenario}-${theme}.png`) });
      }
    }
    await page.close();
  }

  // An older host: no line and no read.
  {
    const page = await open(`?protocol=28.${FEATURE_MINOR - 1}`);
    await page.locator('#capture-env').waitFor();
    await page.waitForTimeout(1000);
    assert.equal(
      await page.getByText(COPY.label, { exact: true }).count(),
      0,
      'older host: no row',
    );
    assert.equal(await reportReads(page), 0, 'older host: no read');
    await page.close();
  }
  // A remote frontend: no line and no read.
  {
    const page = await open('?remote=1');
    await page.waitForTimeout(1000);
    assert.equal(await page.getByText(COPY.label, { exact: true }).count(), 0, 'remote: no row');
    assert.equal(await reportReads(page), 0, 'remote: no read');
    await page.close();
  }

  // One read per opening, none idle, on focus or on reconnect.
  {
    const page = await open('?scenario=quiet');
    const opened = Date.now();
    await sw(page).waitFor();
    await settled(page);
    assert.equal(await reportReads(page), 1, 'one read on open');
    await page.waitForTimeout(3000);
    assert.equal(await reportReads(page), 1, 'no read while idle');
    await page.evaluate(() => window.historySkillFixture.remount());
    await settled(page, 2);
    assert.ok(Date.now() - opened < 5000, 'the reopening is within the fixture staleness');
    assert.equal(await reportReads(page), 2, 'one read on reopening');
    await page.waitForTimeout(6000);
    let before = await settingsReads(page);
    await page.evaluate(() => window.historySkillFixture.focus());
    await page.waitForFunction((n) => window.historySkillFixture.settingsReads > n, before);
    await page.waitForTimeout(300);
    assert.equal(await reportReads(page), 2, 'no report read on focus');
    await page.waitForTimeout(6000);
    before = await settingsReads(page);
    await page.evaluate(() => window.historySkillFixture.reconnect());
    await page.waitForFunction((n) => window.historySkillFixture.settingsReads > n, before);
    await page.waitForTimeout(300);
    assert.equal(await reportReads(page), 2, 'no report read on reconnect');
    await page.close();
  }

  // A toggle: one PATCH, lines hidden while the read is held, one read after it.
  {
    const page = await open('?scenario=refused');
    await sw(page).waitFor();
    await settled(page);
    const withLines = await sw(page).boundingBox();
    // The switch is centred on its label, as in every neighbouring row.
    const centres = await page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const s = box(document.getElementById('history-skill'));
      const l = box(document.querySelector('label[for="history-skill"]'));
      return [s.top + s.height / 2, l.top + l.height / 2];
    });
    assert.ok(Math.abs(centres[0] - centres[1]) <= 1, `switch centred (${centres})`);
    // The same description with no lines (a reopening whose read is held): the switch stays put.
    await page.evaluate(() => {
      window.historySkillFixture.state.hold = true;
      window.historySkillFixture.remount();
    });
    await page.waitForFunction(() => window.historySkillFixture.reportReads === 2);
    await sw(page).waitFor();
    assert.equal(await page.locator('[data-history-skill-line]').count(), 0, 'no lines while read');
    const withoutLines = await sw(page).boundingBox();
    assert.deepEqual(withoutLines, withLines, 'the switch does not move');
    await page.evaluate(() => {
      window.historySkillFixture.state.hold = false;
      window.historySkillFixture.release();
    });
    await settled(page, 2);
    assert.deepEqual(await sw(page).boundingBox(), withLines, 'nor when the lines return');
    const reads = await reportReads(page);
    await page.evaluate(() => {
      window.historySkillFixture.state.hold = true;
    });
    await sw(page).click();
    await page.waitForFunction((n) => window.historySkillFixture.reportReads > n, reads);
    await page.waitForFunction(() => !document.getElementById('history-skill').disabled);
    assert.deepEqual(await fx(page, 'patches'), [{ historySkill: false }]);
    assert.equal(await page.locator('[data-history-skill-line]').count(), 0, 'no lines while held');
    await page.evaluate(() => {
      window.historySkillFixture.state.hold = false;
      window.historySkillFixture.release();
    });
    await page.locator('[data-history-skill-line]').first().waitFor();
    await page.waitForTimeout(300);
    assert.equal(await reportReads(page), reads + 1, 'exactly one read after a toggle');
    assert.deepEqual(await lines(page), [work('link_refused'), personal('blocked')]);
    assert.equal(await description(page), COPY.off);

    // A click on a line never toggles the switch.
    const checked = await sw(page).getAttribute('aria-checked');
    await page.locator('[data-history-skill-line]').first().click();
    await page.waitForTimeout(200);
    assert.equal(
      await sw(page).getAttribute('aria-checked'),
      checked,
      'a line click toggles nothing',
    );

    // An unrelated settings key reads nothing. Shared config reads the report once.
    let count = await reportReads(page);
    await page.locator('#capture-env').click();
    await page.waitForFunction(() => window.historySkillFixture.patches.length === 2);
    await page.waitForTimeout(500);
    assert.equal(await reportReads(page), count, 'an unrelated key reads no report');
    count = await reportReads(page);
    await page.locator('#shared-agent-config').click();
    await page.waitForFunction(() => window.historySkillFixture.patches.length === 3);
    await page.waitForTimeout(500);
    assert.equal(await reportReads(page), count + 1, 'shared config reads the report once');

    // Both themes and two widths: legible lines, no border, no sideways scroll.
    for (const width of [1440, 600]) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => window.historySkillFixture.theme(value), theme);
        await page.waitForTimeout(150);
        const look = await page.evaluate(() => {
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
          const container = document.querySelector('[data-history-skill-lines]');
          let behind = container;
          while (behind && getComputedStyle(behind).backgroundColor === 'rgba(0, 0, 0, 0)')
            behind = behind.parentElement;
          const borders = [container, ...container.querySelectorAll('p')].map((el) => {
            const style = getComputedStyle(el);
            return `${style.borderTopWidth}/${style.borderBottomWidth}/${style.borderLeftWidth}/${style.outlineStyle}`;
          });
          return {
            background: hex(getComputedStyle(behind ?? document.body).backgroundColor),
            inks: [...container.querySelectorAll('p')].map((p) => ({
              warning: p.className.includes('text-warning'),
              ink: hex(getComputedStyle(p).color),
            })),
            borders,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        assert.ok(look.inks.length > 0);
        for (const { warning, ink } of look.inks) {
          const ratio = contrastRatio(ink, look.background);
          assert.ok(
            ratio >= (warning ? 3 : 4.5),
            `${theme} ${width}: ${ink} on ${look.background} is ${ratio.toFixed(2)}`,
          );
        }
        for (const border of look.borders) assert.equal(border, '0px/0px/0px/none');
        assert.ok(look.overflow <= 0, `${theme} ${width}: no sideways scroll (${look.overflow})`);
      }
    }
    await page.close();
  }

  // A failed toggle: the switch stays, one toast, one report read in this window, no settings read.
  {
    const page = await open('?scenario=refused');
    await sw(page).waitFor();
    await settled(page);
    const reads = await reportReads(page);
    const settingsBefore = await settingsReads(page);
    await page.evaluate(() => {
      window.historySkillFixture.state.failPatch = true;
    });
    await sw(page).click();
    await page.locator('[data-sonner-toast]').first().waitFor();
    await page.waitForFunction((n) => window.historySkillFixture.reportReads > n, reads);
    await page.locator('[data-history-skill-line]').first().waitFor();
    await page.waitForTimeout(500);
    assert.equal(await sw(page).getAttribute('aria-checked'), 'true', 'the switch stays on');
    assert.equal(await page.locator('[data-sonner-toast]').count(), 1, 'one error toast');
    assert.equal(await reportReads(page), reads + 1, 'one report read after a failure');
    assert.equal(await settingsReads(page), settingsBefore, 'no settings read after a failure');
    assert.deepEqual(await lines(page), [work('link_refused'), personal('blocked')]);
    await page.close();
  }

  assert.deepEqual(errors, []);
  console.log('history skill: ok');
} finally {
  await browser.close();
}
