/* global window, document, performance, requestAnimationFrame, MutationObserver, sessionStorage, Element, CSSAnimation, getComputedStyle */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { contrast, flatten, over, parseColour } from './computed-contrast.mjs';
import { assertOneEdge, historyTextEdges } from './history-edges.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// The palette's "Search past chats" (memory and history M11b), in the UI preview with the chat
// reveal scenario and synthetic search replies. It times the palette's open and the switch to
// search mode from the pointer or key event, as perf-popups.mjs does, checks that the mode shows
// in the choice's own frame, that hits of every kind open where they say with the palette closed
// first, that keys and the pointer move the active hit and keep it in view, that Escape returns
// from search and path mode to the command list before it closes the palette, that a path still
// opening when the palette closed leaves the next palette alone, that a query left
// by two quick Escapes sends nothing, and that an older host shows a conversation hit as text the
// arrows skip. Headless Chromium, no daemon. Set SCREENSHOT_DIR to keep pictures in light and
// dark at 1440 px.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const PROJECT = '0000000002';
const CHAT = '00000000-0000-4000-8000-0000000000c1';
const ARCHIVED = '00000000-0000-4000-8000-0000000000c2';
const LONG_ARCHIVE = '00000000-0000-4000-8000-000000000001';
const CONVERSATION = '/conversation/claude-code/preview-conversation';
const RUNS = 5;
const BUDGET = { mount: 100, settle: 115 };
const FRAMES_WINDOW = 300;
const FRAMES_AFTER_MOUNT = 15;
const WORST_FRAME = 34;
const DIALOG = '[role="dialog"]:not([data-radix-popper-content-wrapper] *)';
const COMMANDS = 'Type a command or search…';
const IDLE = 'Type two or more characters to search past messages.';
const PLACEHOLDER = 'Search past chats…';
// The openable hits of the preview's `sample` reply (SEARCH_FIXTURES, scope `all`), in order,
// with the kind of target each one has there. An archive hit's chat carries "Claude app".
const SAMPLE_HITS = [
  ['session', /A sample question about the layout\./],
  ['session', /The sample layout, in an archived chat\./],
  ['conversation', /Sample question 20, in a conversation no chat holds\./],
  ['archive', /Answer 4200\. A sample with some text\./],
  ['archive', /A sample artifact no message mentions\./],
];
const browser = await chromium.launch({ headless: true });
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function open({ scheme = 'light', conversation = null } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: scheme,
  });
  await context.addInitScript((scenario) => {
    sessionStorage.setItem('puddle-preview-chat-reveal', '1');
    if (scenario) sessionStorage.setItem('puddle-preview-conversation', scenario);
  }, conversation);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL(`/project/${PROJECT}`, base).href);
  await closeReleaseNotes(page);
  await page.getByRole('button', { name: 'New agent', exact: true }).first().waitFor();
  await page.waitForTimeout(1000);
  return { context, page, errors };
}

const dialog = (page) => page.locator(DIALOG);
const input = (page) => page.locator('[cmdk-input]');
const option = (page, name) => page.getByRole('option', { name, exact: true });
const hits = (page) => page.locator('[data-history-hit]');
const active = (page) => page.locator('[data-history-hit][data-active]');
const shot = async (page, name) => {
  if (!shots) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: screenshotPath(`${name}.png`) });
};

/** The top bar's command field, as the owner clicks it. */
const headerButton = (page) =>
  page.getByRole('button', { name: 'Open command palette', exact: true });
async function openPalette(page) {
  await headerButton(page).click();
  await input(page).waitFor();
  assert.equal(await input(page).getAttribute('placeholder'), COMMANDS);
}
async function chooseSearch(page) {
  await option(page, 'Search past chats').click();
  await page.locator('[data-palette-search]').waitFor();
}
async function search(page, text) {
  await openPalette(page);
  await chooseSearch(page);
  await input(page).fill(text);
  await hits(page).first().waitFor();
}
/** Moves to the `sample` reply's openable hit `n` (from 1), checks its kind, and opens it. */
async function openSample(page, n) {
  for (let i = 0; i < n; i++) await input(page).press('ArrowDown');
  const [kind, text] = SAMPLE_HITS[n - 1];
  assert.match(await active(page).textContent(), text, `the active hit is the ${kind} hit`);
  await input(page).press('Enter');
}
async function closed(page) {
  await dialog(page).waitFor({ state: 'detached' });
}
const searchRequests = (page) =>
  page.evaluate(
    () =>
      (window.__previewRequestLog ?? []).filter((row) => row.endsWith('/history/search')).length,
  );
const noAnimation = (page) =>
  page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));

/** A hit's computed colours: its backgrounds out to the root, its text and a mark. */
const hitColours = (locator) =>
  locator.evaluate((element) => {
    const stack = (node) => {
      const colours = [];
      for (let at = node; at instanceof Element; at = at.parentElement)
        colours.push(getComputedStyle(at).backgroundColor);
      return colours;
    };
    const [role, date] = element.firstElementChild.children;
    const snippet = element.children[1];
    const mark = getComputedStyle(snippet.querySelector('mark'));
    return {
      active: element.hasAttribute('data-active'),
      ground: stack(element),
      role: getComputedStyle(role).color,
      date: date ? getComputedStyle(date).color : null,
      snippet: getComputedStyle(snippet).color,
      mark: {
        ink: mark.color,
        fill: mark.backgroundColor,
        line: mark.textDecorationLine,
        decoration: mark.textDecorationColor,
      },
    };
  });

/**
 * The rule for a `menu` hit (M11c): role, date and snippet at 4.5 to 1 or more against the
 * hit's fill, a mark's words at 4.5 to 1 on the mark, and a mark told apart from the other
 * words by its fill or its underline at 3 to 1 or more, never by a weaker pair alone.
 */
function readable(look, label) {
  assert.ok(look.date, `${label}: the hit has a date`);
  const ground = flatten(look.ground);
  const markGround = over(parseColour(look.mark.fill), ground);
  const ratios = {
    role: contrast(look.role, ground),
    date: contrast(look.date, ground),
    snippet: contrast(look.snippet, ground),
    markInk: contrast(look.mark.ink, markGround),
    markFill: contrast(markGround, ground),
    underline: look.mark.line.includes('underline')
      ? contrast(look.mark.decoration, markGround)
      : 0,
  };
  console.log(`Contrast (${label}): ${JSON.stringify(ratios)}`);
  for (const part of ['role', 'date', 'snippet', 'markInk'])
    assert.ok(ratios[part] >= 4.5, `${label}: ${part} is ${ratios[part]} to 1, under 4.5`);
  assert.ok(
    ratios.markFill >= 3 || ratios.underline >= 3,
    `${label}: a mark differs by its fill at ${ratios.markFill} and its underline at ` +
      `${ratios.underline}, both under 3`,
  );
}

/** Arms the page: the next pointer or key event is time zero (perf-popups.mjs). */
function arm(page, selector) {
  return page.evaluate(
    ([target, frameWindow]) => {
      const m = { t0: null, inDom: null, frames: [], running: [], frameWindow, done: false };
      window.__popup = m;
      const observer = new MutationObserver(() => {
        if (m.t0 !== null && m.inDom === null && document.querySelector(target))
          m.inDom = performance.now() - m.t0;
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const start = () => {
        if (m.t0 !== null) return;
        m.t0 = performance.now();
        const tick = (timestamp) => {
          const now = timestamp - m.t0;
          m.frames.push(now);
          let own = 0;
          for (const a of document.getAnimations()) {
            const node = a.effect?.target;
            if (a.playState !== 'running' || !(node instanceof Element)) continue;
            const overlay = a instanceof CSSAnimation && a.animationName.startsWith('overlay-');
            if (overlay && (node.matches(target) || node.matches('.overlay-backdrop-motion')))
              own++;
          }
          m.running.push(own);
          if (now < 900) requestAnimationFrame(tick);
          else {
            observer.disconnect();
            m.done = true;
          }
        };
        requestAnimationFrame(tick);
      };
      document.addEventListener('pointerdown', start, { capture: true, once: true });
      document.addEventListener('keydown', start, { capture: true, once: true });
    },
    [selector, FRAMES_WINDOW],
  );
}

async function collect(page) {
  await page.waitForFunction(() => window.__popup?.done === true, null, { timeout: 5000 });
  return page.evaluate(() => {
    const m = window.__popup;
    if (m.inDom === null) return { mount: null };
    let settled = null;
    for (let i = m.running.length - 1; i >= 0 && settled === null; i--)
      if (m.running[i] > 0) settled = m.frames[Math.min(i + 1, m.frames.length - 1)];
    const after = m.frames
      .slice(1)
      .map((end, i) => ({ start: m.frames[i], end }))
      .filter((gap) => gap.start >= m.inDom && gap.end <= m.inDom + m.frameWindow);
    return {
      mount: Math.round(m.inDom),
      animated: settled !== null,
      settle: settled === null ? 0 : Math.max(0, Math.round(settled - m.inDom)),
      frames: after.length,
      worst: Math.round(Math.max(0, ...after.map((gap) => gap.end - gap.start))),
    };
  });
}

const failures = [];
const report = (label, runs) => {
  const row = Object.fromEntries(
    ['mount', 'settle', 'frames', 'worst'].map((key) => [key, median(runs.map((r) => r[key]))]),
  );
  console.log(
    `${label.padEnd(30)} median ${JSON.stringify(row)} runs ${runs
      .map((r) => `${r.mount}/${r.settle}/${r.frames}/${r.worst}`)
      .join(' ')}`,
  );
  return row;
};

try {
  // Timing, with search offered, in the light theme.
  {
    const { context, page, errors } = await open();
    const opens = [];
    for (let i = 0; i < RUNS; i++) {
      await arm(page, DIALOG);
      await headerButton(page).click();
      await dialog(page).waitFor();
      const run = await collect(page);
      assert.notEqual(run.mount, null, `the palette never entered the page on run ${i + 1}`);
      assert.ok(run.animated, `the palette showed no overlay animation on run ${i + 1}`);
      await option(page, 'Search past chats').waitFor();
      opens.push(run);
      await page.keyboard.press('Escape');
      await closed(page);
      await page.waitForTimeout(350);
    }
    const row = report('Palette open', opens);
    if (row.mount > BUDGET.mount) failures.push(`palette mount ${row.mount} > ${BUDGET.mount}`);
    if (row.settle > BUDGET.settle)
      failures.push(`palette settle ${row.settle} > ${BUDGET.settle}`);

    // The switch to search mode, by click and by Enter. No overlay animates in a mode switch,
    // so only the mount and the frames are bounded.
    for (const how of ['click', 'enter']) {
      const runs = [];
      for (let i = 0; i < RUNS; i++) {
        await openPalette(page);
        if (how === 'enter') {
          await input(page).fill('Search past chats');
          await page.waitForFunction(
            () =>
              document.querySelector('[cmdk-item][data-selected="true"]')?.textContent.trim() ===
              'Search past chats',
          );
        }
        await noAnimation(page);
        await page.waitForTimeout(300);
        await arm(page, '[data-palette-search]');
        if (how === 'click') await option(page, 'Search past chats').click();
        else await page.keyboard.press('Enter');
        await page.locator('[data-palette-search]').waitFor();
        const run = await collect(page);
        assert.notEqual(run.mount, null, `search mode never entered the page (${how} ${i + 1})`);
        runs.push(run);
        await page.keyboard.press('Escape');
        await option(page, 'Search past chats').waitFor();
        await page.keyboard.press('Escape');
        await closed(page);
        await page.waitForTimeout(350);
      }
      const mode = report(`Search mode by ${how}`, runs);
      if (mode.mount > BUDGET.mount)
        failures.push(`search mode by ${how} mount ${mode.mount} > ${BUDGET.mount}`);
      if (mode.frames < FRAMES_AFTER_MOUNT)
        failures.push(`search mode by ${how} ${mode.frames} frames < ${FRAMES_AFTER_MOUNT}`);
      if (mode.worst > WORST_FRAME)
        failures.push(`search mode by ${how} worst frame ${mode.worst} > ${WORST_FRAME}`);
    }

    // The mode shows in the frame of the choice: read after the click's microtask, before the
    // frame callback registered in the same task.
    await openPalette(page);
    const frame = await page.evaluate(async () => {
      const read = () => {
        const root = document.querySelector('[data-palette-search]');
        return {
          root: root !== null,
          idle: root?.textContent.includes('Type two or more characters to search past messages.'),
          placeholder: document.querySelector('[cmdk-input]')?.getAttribute('placeholder'),
        };
      };
      const item = [...document.querySelectorAll('[cmdk-item]')].find(
        (element) => element.textContent.trim() === 'Search past chats',
      );
      let framed = false;
      item.click();
      const inFrame = new Promise((resolve) =>
        requestAnimationFrame(() => {
          framed = true;
          resolve(read());
        }),
      );
      await Promise.resolve();
      const first = { ...read(), beforeFrame: !framed };
      return { first, second: await inFrame };
    });
    for (const [name, read] of Object.entries(frame)) {
      assert.equal(read.root, true, `${name} read: [data-palette-search] is there`);
      assert.equal(read.idle, true, `${name} read: the idle line shows`);
      assert.equal(read.placeholder, PLACEHOLDER, `${name} read: the search placeholder`);
    }
    assert.equal(frame.first.beforeFrame, true, 'the first read is before the frame');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await closed(page);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Results of all three kinds, keys, the pointer and the list's scroll, in both themes.
  for (const scheme of ['light', 'dark']) {
    const { context, page, errors } = await open({ scheme });
    await openPalette(page);
    await chooseSearch(page);
    assert.equal(await input(page).getAttribute('placeholder'), PLACEHOLDER);
    assert.equal(
      await page.locator('[data-palette-search]').textContent(),
      IDLE,
      'under two characters only the idle line shows',
    );
    assert.equal(await page.getByText('Nothing matches.').count(), 0);
    await shot(page, `palette-search-idle-${scheme}`);
    await input(page).fill('sample');
    await hits(page).first().waitFor();
    assert.equal(await hits(page).count(), 5, 'five hits open');
    assert.equal(await page.locator('[data-history-hit-closed]').count(), 1);
    assert.match(
      await page.locator('[data-history-hit-closed]').textContent(),
      /This chat cannot be opened here\./,
    );
    assert.equal(await page.getByRole('group', { name: 'Past chat messages' }).count(), 1);
    // Hits of all three kinds: each hit is the fixture's, and only archive hits sit under a
    // chat marked "Claude app".
    const shown = await hits(page).evaluateAll((elements) =>
      elements.map((element) => ({
        text: element.textContent,
        claudeApp: element
          .closest('[data-history-conversation]')
          .firstElementChild.textContent.includes('Claude app'),
      })),
    );
    assert.equal(shown.length, SAMPLE_HITS.length);
    for (const [index, [kind, text]] of SAMPLE_HITS.entries()) {
      assert.match(shown[index].text, text, `hit ${index + 1} is the ${kind} hit`);
      assert.equal(shown[index].claudeApp, kind === 'archive', `hit ${index + 1}'s chat`);
    }
    const descendant = await input(page).getAttribute('aria-activedescendant');
    const ids = await hits(page).evaluateAll((elements) => elements.map((e) => e.id));
    assert.ok(!ids.includes(descendant), 'the input names no hit of ours');
    assert.equal(await page.getByText('Nothing matches.').count(), 0);
    // One left edge (M11c): titles, open hits and the closed hit start at the same x.
    const edges = await historyTextEdges(page);
    assert.ok(edges.closed.length > 0, 'a closed hit shows');
    assertOneEdge(edges, `palette, ${scheme}`);
    await shot(page, `palette-search-results-${scheme}`);

    // The list scrolls, and ten ArrowDowns keep the active hit inside its visible box.
    const list = page.locator('[cmdk-list]');
    const sizes = await list.evaluate((element) => ({
      scroll: element.scrollHeight,
      client: element.clientHeight,
    }));
    assert.ok(sizes.scroll > sizes.client, `the list scrolls (${JSON.stringify(sizes)})`);
    for (let i = 0; i < 10; i++) await input(page).press('ArrowDown');
    await active(page).waitFor();
    const place = await list.evaluate((element) => {
      const hit = element.querySelector('[data-history-hit][data-active]');
      const box = hit.getBoundingClientRect();
      const frame = element.getBoundingClientRect();
      return {
        top: element.scrollTop,
        inside: box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1,
      };
    });
    assert.ok(place.top > 0, 'the list scrolled');
    assert.ok(place.inside, 'the active hit is inside the list');
    assert.equal(await active(page).getAttribute('aria-selected'), 'true');
    await shot(page, `palette-search-active-${scheme}`);

    // A pointer over a hit makes it the active hit, its fill changes and its marks keep theirs.
    await list.evaluate((element) => (element.scrollTop = 0));
    await page.waitForTimeout(100);
    const target = hits(page).nth(1);
    const look = () =>
      target.evaluate((element) => ({
        fill: getComputedStyle(element).backgroundColor,
        mark: getComputedStyle(element.querySelector('mark')).backgroundColor,
        active: element.hasAttribute('data-active'),
      }));
    const before = await look();
    assert.equal(before.active, false);
    await target.hover();
    await page.waitForTimeout(300);
    const after = await look();
    assert.equal(after.active, true, 'the hovered hit is active');
    assert.notEqual(after.fill, before.fill, 'the hovered hit takes the action fill');
    assert.equal(after.mark, before.mark, 'its marks keep their fill');
    console.log(`Hover (${scheme}): fill ${before.fill} -> ${after.fill}, mark ${after.mark}`);
    await shot(page, `palette-search-hover-${scheme}`);

    // The active hit is readable (M11c): its role, date and snippet reach 4.5 to 1 on its
    // fill, and its marks differ from the other words by more than a pair under 3 to 1.
    await noAnimation(page);
    const activeLook = await hitColours(target);
    assert.equal(activeLook.active, true);
    readable(activeLook, `${scheme}, the active hit`);
    // A hit the keys left under the pointer is held to the same rule.
    await input(page).press('ArrowDown');
    await page.waitForFunction(() =>
      document.querySelector('[data-history-hit][data-active]')?.id.endsWith('-hit-2'),
    );
    await noAnimation(page);
    const pointerLook = await hitColours(target);
    assert.equal(pointerLook.active, false, 'the hit under the pointer is no longer active');
    readable(pointerLook, `${scheme}, a hit under the pointer, not active`);
    await shot(page, `palette-search-pointer-${scheme}`);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // The active hit is announced (M11c): in search mode the input's aria-activedescendant names
  // the hit with aria-selected, or is absent with none. In the command list it is cmdk's.
  {
    const { context, page, errors } = await open();
    const named = () =>
      page.evaluate(() => {
        const field = document.querySelector('[cmdk-input]');
        const id = field.getAttribute('aria-activedescendant');
        const target = id === null ? null : document.getElementById(id);
        return {
          id,
          exists: target !== null,
          role: target?.getAttribute('role') ?? null,
          hit: document.querySelector('[data-history-hit][aria-selected="true"]')?.id ?? null,
          row: document.querySelector('[cmdk-item][aria-selected="true"]')?.id ?? null,
        };
      });
    const names = async (label) => {
      const now = await named();
      assert.ok(now.hit, `${label}: a hit is selected`);
      assert.equal(now.id, now.hit, `${label}: the input names the selected hit`);
      assert.equal(now.exists, true, `${label}: the named element exists`);
      assert.equal(now.role, 'option', `${label}: the named element is an option`);
    };
    // What cmdk alone writes: two ArrowDowns in a fresh command list, by the named row's text
    // (cmdk's row ids are new on every mount).
    const cmdkNames = async () => {
      await input(page).press('ArrowDown');
      await input(page).press('ArrowDown');
      const now = await named();
      const text = await page.evaluate(
        (id) => (id === null ? null : (document.getElementById(id)?.textContent ?? '(none)')),
        now.id,
      );
      const selected = await page.evaluate(
        () => document.querySelector('[cmdk-item][aria-selected="true"]')?.textContent ?? null,
      );
      return { named: text, selected };
    };
    await openPalette(page);
    const opened = await named();
    const cmdkAlone = await cmdkNames();
    console.log(
      `cmdk alone: on opening ${JSON.stringify(opened)}, after two ArrowDowns ${JSON.stringify(cmdkAlone)}`,
    );
    await page.keyboard.press('Escape');
    await closed(page);
    // Into search mode by a click, and by the keys, which leave cmdk's value on the row.
    for (const how of ['click', 'keys']) {
      await openPalette(page);
      if (how === 'click') await chooseSearch(page);
      else {
        // Down the command list to the command, so cmdk has written a row's id.
        const selected = () =>
          page.evaluate(() =>
            document.querySelector('[cmdk-item][data-selected="true"]')?.textContent.trim(),
          );
        for (let i = 0; i < 40 && (await selected()) !== 'Search past chats'; i++)
          await input(page).press('ArrowDown');
        assert.equal(await selected(), 'Search past chats');
        // cmdk names its row now, and search mode renders no row to change that value.
        const row = await named();
        assert.ok(row.id, 'keys: cmdk names a row before Enter');
        await page.keyboard.press('Enter');
        await page.locator('[data-palette-search]').waitFor();
      }
      const entered = await named();
      console.log(`Search mode by ${how}, empty: ${JSON.stringify(entered)}`);
      assert.equal(entered.id, null, `${how}: no hit, no aria-activedescendant`);
      await input(page).fill('sample');
      await hits(page).first().waitFor();
      const idle = await named();
      assert.equal(idle.hit, null);
      assert.equal(idle.id, null, `${how}: no active hit, no aria-activedescendant`);
      for (const [step, key] of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp'].entries()) {
        await input(page).press(key);
        await names(`${how}, ${key} ${step + 1}`);
      }
      await hits(page).nth(3).hover();
      await page.waitForFunction(() =>
        document.querySelector('[data-history-hit][data-active]')?.id.endsWith('-hit-3'),
      );
      await names(`${how}, the pointer`);
      // Nothing of cmdk's rewrites it: an observer records every value the input takes while
      // cmdk renders again (a character typed and deleted changes its search) and the active hit
      // moves. No sleep: two frames after the last action settle it.
      await page.evaluate(() => {
        const field = document.querySelector('[cmdk-input]');
        const seen = [];
        const observer = new MutationObserver(() =>
          seen.push(field.getAttribute('aria-activedescendant')),
        );
        observer.observe(field, { attributes: true, attributeFilter: ['aria-activedescendant'] });
        window.__activeDescendants = { seen, observer };
      });
      await input(page).press('x');
      await page.waitForFunction(() => document.querySelector('[cmdk-input]').value === 'samplex');
      await input(page).press('Backspace');
      await page.waitForFunction(() => document.querySelector('[cmdk-input]').value === 'sample');
      await hits(page).nth(3).waitFor();
      // The keys move the active hit away and the pointer brings it back, so the observer has
      // two writes of ours to record around cmdk's renders.
      await input(page).press('ArrowUp');
      await page.waitForFunction(() =>
        document.querySelector('[data-history-hit][data-active]')?.id.endsWith('-hit-2'),
      );
      await page.mouse.move(0, 0);
      await hits(page).nth(3).hover();
      await page.waitForFunction(() =>
        document.querySelector('[data-history-hit][data-active]')?.id.endsWith('-hit-3'),
      );
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      await names(`${how}, after cmdk rendered again`);
      const seen = await page.evaluate(() => {
        const { seen, observer } = window.__activeDescendants;
        observer.disconnect();
        return seen;
      });
      console.log(`${how}: values the input took meanwhile ${JSON.stringify(seen)}`);
      assert.ok(seen.length >= 2, `${how}: the observer saw both of our writes`);
      for (const value of seen)
        assert.ok(
          value === null || value.includes('-hit-'),
          `${how}: the input named ${value}, not a hit, while in search mode`,
        );
      // A query with no match leaves no hit and no active descendant.
      await input(page).press('Backspace');
      await hits(page).first().waitFor({ state: 'detached' });
      const gone = await named();
      assert.equal(gone.id, null, `${how}: no hit, no aria-activedescendant`);
      if (how === 'click') {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await closed(page);
      }
    }
    // Back in the command list, the attribute is cmdk's: the same keys name the same row as in
    // a palette that never searched.
    await page.keyboard.press('Escape');
    await option(page, 'Search past chats').waitFor();
    const back = await named();
    assert.ok(!back.id?.includes('-hit-'), 'the command list names no hit');
    const cmdkAgain = await cmdkNames();
    console.log(`Back in the command list, after two ArrowDowns ${JSON.stringify(cmdkAgain)}`);
    assert.deepEqual(cmdkAgain, cmdkAlone, 'the command list is cmdk alone again');
    // Path mode is cmdk's too: the input names no hit of ours there.
    await option(page, 'Open path').click();
    await page.locator('[cmdk-input][placeholder="Enter a path…"]').waitFor();
    const path = await named();
    console.log(`Active descendant in path mode: ${JSON.stringify(path)}`);
    assert.ok(!path.id?.includes('-hit-'), 'path mode names no hit');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await closed(page);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // The reveal's line is heard (M11c): a hit opened from the palette puts its line in the
  // chat's live region only once no ancestor of that region is aria-hidden or inert, while the
  // highlight does not wait for that. Times are from the Enter's keydown.
  {
    const { context, page, errors } = await open();
    for (const [n, kind] of [
      [1, 'session'],
      [3, 'conversation'],
    ]) {
      await search(page, 'sample');
      await page.evaluate(() => {
        const m = { t0: null, text: null, textHidden: null, hidden: null, exposed: null };
        m.mark = null;
        const marked = new Set(document.querySelectorAll('[data-chat-revealed]'));
        window.__revealOrder = m;
        // A line already announced by a pane shown before is not this reveal's.
        const earlier = new Set(document.querySelectorAll('[data-chat-announcement] > span'));
        const hiddenAt = (node) => node.closest('[aria-hidden="true"], [inert]') !== null;
        const check = () => {
          if (m.t0 === null) return;
          const now = Math.round((performance.now() - m.t0) * 10) / 10;
          const mark = [...document.querySelectorAll('[data-chat-revealed]')].find(
            (node) => !marked.has(node),
          );
          if (m.mark === null && mark) m.mark = now;
          const regions = [...document.querySelectorAll('[data-chat-announcement]')];
          if (regions.length === 0) return;
          const hidden = regions.some(hiddenAt);
          if (hidden) {
            m.hidden = now;
            m.exposed = null;
          } else if (m.exposed === null) m.exposed = now;
          const line = [...document.querySelectorAll('[data-chat-announcement] > span')].find(
            (span) => !earlier.has(span) && span.textContent.trim() !== '',
          );
          if (m.text === null && line) {
            m.text = now;
            m.textHidden = hiddenAt(line);
            m.line = line.textContent;
          }
        };
        const observer = new MutationObserver(check);
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['aria-hidden', 'inert', 'data-chat-revealed'],
        });
        m.stop = () => observer.disconnect();
        document.addEventListener(
          'keydown',
          (event) => {
            if (event.key === 'Enter') m.t0 ??= performance.now();
          },
          { capture: true },
        );
      });
      await openSample(page, n);
      await closed(page);
      await page.waitForFunction(
        () => window.__revealOrder.text !== null && window.__revealOrder.exposed !== null,
        null,
        { timeout: 5000 },
      );
      const order = await page.evaluate(() => {
        const m = window.__revealOrder;
        m.stop();
        return {
          text: m.text,
          textHidden: m.textHidden,
          lastHidden: m.hidden,
          highlight: m.mark,
          exposed: m.exposed,
          line: m.line,
        };
      });
      console.log(`Reveal from the palette (${kind}): ${JSON.stringify(order)}`);
      assert.equal(order.line, 'Showing the requested message.');
      assert.equal(
        order.textHidden,
        false,
        `${kind}: the line landed at ${order.text} ms under a hidden ancestor, exposed at ${order.exposed} ms`,
      );
      assert.ok(
        order.text >= order.exposed,
        `${kind}: the line landed before the page was exposed`,
      );
      assert.ok(order.highlight !== null, `${kind}: the message is highlighted`);
      assert.ok(order.highlight <= order.text, `${kind}: the highlight waited for the line`);
    }
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Each kind opens where it says, with the palette closed first.
  {
    const { context, page, errors } = await open();
    await search(page, 'sample');
    await openSample(page, 1);
    await closed(page);
    await page.waitForFunction(
      (path) => window.location.pathname === path,
      `/project/${PROJECT}/session/${CHAT}`,
    );
    await page
      .locator(`[data-chat-pane="${CHAT}"] [data-chat-revealed][data-chat-item="q4"]`)
      .waitFor({ state: 'attached' });
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-chat-pane')),
      CHAT,
      "focus is on the chat's scroller",
    );

    await search(page, 'sample');
    await openSample(page, 2);
    await closed(page);
    await page
      .locator(`[data-chat-pane="${ARCHIVED}"] [data-chat-revealed][data-chat-item="q4"]`)
      .waitFor({ state: 'attached' });
    assert.equal(await page.locator(`[data-chat-composer="${ARCHIVED}"]`).count(), 0);

    await search(page, 'sample');
    await openSample(page, 3);
    await closed(page);
    await page.locator('[data-conversation-view]').waitFor();
    assert.equal(new URL(page.url()).pathname, CONVERSATION);
    await page.locator('[data-chat-revealed][data-chat-item="q19"]').waitFor({ state: 'attached' });

    await search(page, 'sample');
    await openSample(page, 4);
    await closed(page);
    const message = page.locator('[data-archive-message="4200"][data-chat-revealed]');
    await message.waitFor();
    assert.equal(new URL(page.url()).pathname, `/archive/${LONG_ARCHIVE}`);
    const box = await message.boundingBox();
    assert.ok(box && box.y < 900 && box.y + box.height > 0, 'message 4,200 is in view');
    assert.deepEqual(errors, []);
    await context.close();
  }

  // Escape returns to the command list from search and path mode, and a second closes.
  {
    const { context, page, errors } = await open();
    for (const mode of ['search', 'path']) {
      await openPalette(page);
      if (mode === 'search') await chooseSearch(page);
      else {
        await option(page, 'Open path').click();
        await page.locator('[cmdk-input][placeholder="Enter a path…"]').waitFor();
      }
      await input(page).fill(mode === 'search' ? 'sample' : 'README');
      await page.keyboard.press('Escape');
      await option(page, 'Search past chats').waitFor();
      assert.equal(await input(page).getAttribute('placeholder'), COMMANDS, `${mode}: commands`);
      assert.equal(await input(page).inputValue(), '', `${mode}: the input is cleared`);
      assert.equal(await dialog(page).count(), 1, `${mode}: the palette stays open`);
      await page.keyboard.press('Escape');
      await closed(page);
    }

    // A path still opening when Escape closed the palette never touches the palette opened
    // after it: its late answer neither closes it nor shows its outcome there.
    await page.evaluate(() => {
      let release;
      window.__pathHold = new Promise((resolve) => (release = resolve));
      window.__releasePath = release;
      window.__previewHold = new Proxy(
        {},
        { get: (_, key) => (String(key).endsWith('/resolve') ? window.__pathHold : undefined) },
      );
    });
    await openPalette(page);
    await option(page, 'Open path').click();
    await page.locator('[cmdk-input][placeholder="Enter a path…"]').waitFor();
    await input(page).fill('README');
    await page.keyboard.press('Enter');
    await dialog(page).getByText('Opening…', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await closed(page);
    await openPalette(page);
    await option(page, 'Open path').click();
    await page.locator('[cmdk-input][placeholder="Enter a path…"]').waitFor();
    await page.evaluate(() => window.__releasePath());
    await page.waitForTimeout(500);
    assert.equal(await dialog(page).count(), 1, 'the reopened palette stays open');
    assert.equal(await input(page).getAttribute('placeholder'), 'Enter a path…');
    assert.equal(
      (await dialog(page).locator('[aria-live="polite"]').textContent()).trim(),
      'Press Enter to open.',
      'the earlier open shows nothing in the reopened palette',
    );
    await page.evaluate(() => (window.__previewHold = undefined));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await closed(page);

    // A query left by two quick Escapes sends nothing.
    await openPalette(page);
    await chooseSearch(page);
    await page.evaluate(() => (window.__previewRequestLog = []));
    await input(page).pressSequentially('sample');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await closed(page);
    await page.waitForTimeout(500);
    assert.equal(await searchRequests(page), 0, 'no search after two quick Escapes');
    assert.deepEqual(errors, []);
    await context.close();
  }

  // An older host: a conversation hit is text the arrows skip. Session and archive hits open.
  for (const scheme of ['light', 'dark']) {
    const { context, page, errors } = await open({ scheme, conversation: 'old-host' });
    await search(page, 'sample');
    const closedHits = page.locator('[data-history-hit-closed]');
    assert.equal(await closedHits.count(), 2);
    for (const text of await closedHits.allTextContents())
      assert.match(text, /Opening this chat needs a newer Puddle on the host\./);
    assert.equal(await hits(page).count(), 4);
    await shot(page, `palette-search-old-host-${scheme}`);
    if (scheme === 'dark') {
      assert.deepEqual(errors, []);
      await context.close();
      continue;
    }
    for (let i = 0; i < 3; i++) await input(page).press('ArrowDown');
    assert.match(await active(page).textContent(), /Answer 4200/, 'the arrows skip text hits');
    await input(page).press('Enter');
    await closed(page);
    await page.locator('[data-archive-message="4200"][data-chat-revealed]').waitFor();
    await search(page, 'sample');
    await input(page).press('ArrowDown');
    await input(page).press('Enter');
    await closed(page);
    await page
      .locator(`[data-chat-pane="${CHAT}"] [data-chat-revealed][data-chat-item="q4"]`)
      .waitFor({ state: 'attached' });
    assert.deepEqual(errors, []);
    await context.close();
  }

  assert.deepEqual(failures, [], `over budget: ${failures.join('; ')}`);
  console.log('palette-search: all passed');
} finally {
  await browser.close();
}
