/* global document, window, history, performance, getComputedStyle, PerformanceObserver */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { assertOneEdge, historyTextEdges } from './history-edges.mjs';

// The Claude app archive's message search in the UI preview (memory and history M11a,
// fork protocol 89), against the synthetic replies of src/dev/preview/history-search.ts. In
// light and dark, at 1440x900 and 390x844: Messages shows "Searching…" in the frame of its
// click; the stale line follows a dropped socket; keys keep the active hit in view, hover
// and focus show, and typing makes no long task; each synthetic reply shows its line; Retry
// sends once; the index's finish searches once more. Once, in light at 1440: Messages asks
// the list nothing and Titles returns to its place; a hit opens its message; a hostile
// snippet stays text; Back returns to a message search, and only to one; Back over an
// emptied archive shows M7's empty page, and an import there shows its chats. Every case starts from a fresh load of /archive,
// where no import runs. Set SCREENSHOT_DIR to keep pictures.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const local = new URL(base).host;
const SEARCH_PATH = '/api/profiles/0000000001/history/search';
const LONG_CHAT = '00000000-0000-4000-8000-000000000001';

/** The line each synthetic word shows, with Retry beside it or not. Project fixtures are left out. */
const FIXTURE_LINES = [
  ['complete', 'No messages match.', false],
  ['waiting', 'No messages match in what has been read so far.', false],
  ['stopped', 'No messages match in what is searchable.', false],
  [
    'cutoff',
    'No match was found in the messages looked at. Add words to narrow the search.',
    false,
  ],
  ['unchecked', 'No match could be checked just now.', true],
  ['reading', 'Past chats are still being read.', false],
  ['nothing', 'There are no past chats to search yet.', false],
  ['notyet', 'No messages match in what has been read so far.', false],
  ['emptyquery', 'There is nothing to search for in what you typed.', false],
  ['refused', 'The search could not use what you typed.', false],
  ['superseded', 'The search failed.', true],
  ['busy', 'Past chats are busy just now.', true],
  ['slow', 'The search took too long. Add words to narrow it.', true],
  ['unavailable', 'Past chats could not be read on the host.', false],
  ['maintenance', 'The host is pausing for maintenance.', true],
  ['upstream', 'Could not reach the host.', true],
  ['gateway', 'Could not reach the host.', true],
  ['missing', 'This search is not available for this profile or project.', false],
  ['extra', 'The search failed.', true],
  ['offline', 'Could not reach the host.', true],
];

const field = (page) => page.locator('#archive-filter');
const modeButton = (page, mode) => page.locator(`[data-archive-mode="${mode}"]`);
const hits = (page) => page.locator('[data-history-hit]');

/** Requests whose path ends with `suffix` since the log was last cleared. */
const sent = (page, suffix) =>
  page.evaluate(
    (end) => (window.__previewRequestLog ?? []).filter((row) => row.endsWith(end)).length,
    suffix,
  );
const clearLog = (page) => page.evaluate(() => (window.__previewRequestLog = []));

/** The state line without its Retry, and whether Retry sits beside it. */
async function stateLine(page) {
  return page.evaluate(() => {
    const line = document.querySelector('[data-history-search-line]');
    if (!line) return null;
    const retry = line.querySelector('button');
    const text = [...line.childNodes]
      .filter((node) => node !== retry)
      .map((node) => node.textContent)
      .join('')
      .trim();
    return { text, retry: retry !== null };
  });
}

async function waitLine(page, text) {
  await page.waitForFunction(
    (want) => {
      const line = document.querySelector('[data-history-search-line]');
      return line?.firstChild?.textContent?.trim() === want;
    },
    text,
    { timeout: 10000 },
  );
}

async function openArchive(go, page) {
  await go('archive');
  await page.locator('[data-archive-row]').first().waitFor();
}

async function chooseMessages(page) {
  await modeButton(page, 'messages').click();
  // Empty until something is typed, so present rather than visible.
  await page.locator('[data-history-search]').waitFor({ state: 'attached' });
}

/** Clicking Messages shows the search and "Searching…" in the frame of the click. */
async function messagesFrame(page, go, shot, tag) {
  await openArchive(go, page);
  await shot(page, `archive-search-titles-${tag}`);
  const pressed = await modeButton(page, 'titles').getAttribute('aria-pressed');
  assert.equal(pressed, 'true');
  assert.equal(await field(page).getAttribute('aria-label'), 'Search chat titles');
  await field(page).fill('answer');
  await page.waitForFunction(() =>
    document.querySelector('[data-archive-counts]')?.textContent?.includes(' of '),
  );
  await page.evaluate((path) => {
    window.__previewHold = {
      [path]: new Promise((resolve) => (window.__releaseSearch = resolve)),
    };
  }, SEARCH_PATH);
  const frame = await page.evaluate(
    () =>
      new Promise((resolve) => {
        document.querySelector('[data-archive-mode="messages"]').click();
        window.requestAnimationFrame(() =>
          resolve({
            results: document.querySelector('[data-history-search]') !== null,
            line: document.querySelector('[data-history-search-line]')?.textContent ?? null,
            label: document.querySelector('#archive-filter')?.getAttribute('aria-label'),
          }),
        );
      }),
  );
  console.log(`${tag} Messages in the frame of the click: ${JSON.stringify(frame)}`);
  assert.deepEqual(frame, { results: true, line: 'Searching…', label: 'Search messages' });
  await page.evaluate(() => {
    window.__releaseSearch();
    window.__previewHold = {};
  });
  await hits(page).first().waitFor();
  assert.equal(await hits(page).count(), 4);
  // Past the tray's colour transition.
  await page.waitForTimeout(300);
  await shot(page, `archive-search-marks-${tag}`);
  // Fewer than two characters: the idle line, never a blank page.
  await field(page).fill('a');
  await page.getByText('Type two or more characters to search past messages.').waitFor();
  await shot(page, `archive-search-idle-${tag}`);
  // The pressed choice keeps its own fill under the pointer, so its label stays legible.
  const fill = () =>
    modeButton(page, 'messages').evaluate((node) => getComputedStyle(node).backgroundColor);
  const resting = await fill();
  await modeButton(page, 'messages').hover();
  await page.waitForTimeout(300);
  const hovered = await fill();
  const elevated = await page
    .locator('[data-archive-page] .tray-hover-surface')
    .first()
    .evaluate((node) => getComputedStyle(node).backgroundColor);
  console.log(`${tag} Messages pressed: ${resting}, under the pointer ${hovered}`);
  assert.notEqual(hovered, elevated, 'the pressed choice took the plain hover fill');
  assert.notEqual(hovered, 'rgba(0, 0, 0, 0)');
  await page.mouse.move(0, 0);
}

/** Messages asks the list nothing, and the return to Titles restores its place. */
async function messagesKeepList(page, go, tag) {
  await openArchive(go, page);
  const scroller = page.locator('[data-archive-scroller]');
  const rows = page.locator('[data-archive-row]');
  for (let step = 0; step < 80; step += 1) {
    await scroller.evaluate((node) => (node.scrollTop = node.scrollHeight));
    await page.waitForTimeout(60);
    if (
      (await rows.last().getAttribute('data-archive-row')) ===
      '00000000-0000-4000-8000-0000000004b0'
    )
      break;
  }
  await page.waitForTimeout(500);
  const place = await scroller.evaluate((node) => node.scrollTop);
  await clearLog(page);
  await chooseMessages(page);
  assert.equal(await scroller.evaluate((node) => node.scrollTop), 0);
  await field(page).pressSequentially('answer', { delay: 20 });
  await hits(page).first().waitFor();
  const counts = (await page.locator('[data-archive-counts]').textContent()).trim();
  assert.equal(counts, '1,200 chats');
  assert.equal(await page.locator('[data-archive-error]').count(), 0);
  // The same text as the list's filter on return: an empty field.
  await field(page).fill('');
  await modeButton(page, 'titles').click();
  await rows.first().waitFor();
  const back = await scroller.evaluate((node) => node.scrollTop);
  await page.waitForTimeout(500);
  const reads = await sent(page, '/history/archive');
  console.log(`${tag} Messages: list place ${place} then ${back}, ${reads} list read(s)`);
  assert.ok(Math.abs(back - place) <= 1, `the list returned at ${back}, not ${place}`);
  assert.equal(reads, 0);
  // An archive change in Messages waits for the return, then reads the list once. At the
  // top: further down, the first page is read again and the list pages back to its place,
  // as it does after a change in Titles (M7).
  await scroller.evaluate((node) => (node.scrollTop = 0));
  await page.waitForTimeout(800);
  await clearLog(page);
  await chooseMessages(page);
  await page.evaluate(() => window.__previewHistoryChanged());
  await page.waitForTimeout(300);
  assert.equal(await sent(page, '/history/archive'), 0);
  await modeButton(page, 'titles').click();
  await page.waitForTimeout(800);
  const after = await sent(page, '/history/archive');
  console.log(`${tag} archive changed in Messages: ${after} list read(s) on return`);
  assert.equal(after, 1);
}

/** Each synthetic reply's line, Retry once, and the index events. */
async function fixtureLines(page, go, shot, tag) {
  await openArchive(go, page);
  await chooseMessages(page);
  for (const [word, line, retry] of FIXTURE_LINES) {
    await field(page).fill(word);
    await waitLine(page, line);
    const shown = await stateLine(page);
    assert.deepEqual(shown, { text: line, retry }, word);
    await shot(page, `archive-search-line-${word}-${tag}`, true);
  }
  // Retry sends one search, and none follows.
  await field(page).fill('busy');
  await waitLine(page, 'Past chats are busy just now.');
  await clearLog(page);
  await page.locator('[data-history-search-line] button').click();
  await page.waitForTimeout(3000);
  const retried = await sent(page, '/history/search');
  console.log(`${tag} Retry: ${retried} search request(s) in 3 s`);
  assert.equal(retried, 1);
  // The coverage line follows the index while it builds, and its finish searches once more.
  await field(page).fill('waiting');
  await waitLine(page, 'No messages match in what has been read so far.');
  const coverage = page.locator('[data-history-search-coverage]');
  assert.equal(
    (await coverage.textContent()).trim(),
    'Still reading past chats: 800 of 1,240 searchable.',
  );
  await page.evaluate(() =>
    window.__previewHistoryIndex({
      known: 1240,
      caught_up: 1000,
      parked: 0,
      building: true,
      stopped: null,
    }),
  );
  await page.getByText('Still reading past chats: 1,000 of 1,240 searchable.').waitFor();
  await shot(page, `archive-search-coverage-building-${tag}`);
  await clearLog(page);
  await page.evaluate(() =>
    window.__previewHistoryIndex({
      known: 1240,
      caught_up: 1240,
      parked: 0,
      building: false,
      stopped: 'caught_up',
    }),
  );
  await waitLine(page, 'No messages match.');
  await page.waitForTimeout(1000);
  const reran = await sent(page, '/history/search');
  console.log(`${tag} index caught up: ${reran} search request(s)`);
  assert.equal(reran, 1);
  assert.equal(await coverage.count(), 0);
  await shot(page, `archive-search-coverage-absent-${tag}`);
}

/** The stale line after the socket drops under a coverage line. */
async function staleLine(page, go, shot, tag) {
  await openArchive(go, page);
  await chooseMessages(page);
  await field(page).fill('waiting');
  const coverage = page.locator('[data-history-search-coverage]');
  await coverage.waitFor();
  await page.evaluate(() => window.__previewSocketDrop());
  await page.waitForFunction(() =>
    document
      .querySelector('[data-history-search-coverage]')
      ?.textContent?.endsWith('The connection to the host dropped, so this may be out of date.'),
  );
  console.log(`${tag} stale: "${(await coverage.textContent()).trim()}"`);
  await shot(page, `archive-search-stale-${tag}`);
}

/** An archive hit opens its message, and a hostile snippet stays text. */
async function openAndHostile(page, go, outside, tag) {
  await openArchive(go, page);
  await chooseMessages(page);
  await field(page).fill('hostile');
  await hits(page).first().waitFor();
  await page.waitForTimeout(500);
  const ran = await page.evaluate(() => ({
    hostile: window.__hostile ?? null,
    elements: [
      ...new Set(
        [...document.querySelectorAll('[data-history-hit] span.block *')].map(
          (node) => node.tagName,
        ),
      ),
    ].sort(),
    strangers: document.querySelectorAll(
      '[data-history-search] img, [data-history-search] script, [data-history-search] a',
    ).length,
  }));
  console.log(`${tag} hostile snippets: ${JSON.stringify(ran)}`);
  assert.deepEqual(ran, { hostile: null, elements: ['BDI', 'MARK'], strangers: 0 });
  assert.deepEqual(outside, []);
  await field(page).fill('answer');
  // The hostile reply stays, dimmed, until this one lands.
  await hits(page).getByText('Answer 4200.').waitFor();
  await hits(page).first().click();
  await page.waitForURL(`**/archive/${LONG_CHAT}`);
  // The mark fades: wait for it on message 4,200 itself.
  await page
    .locator('[data-archive-message="4200"][data-chat-revealed]')
    .waitFor({ state: 'attached' });
  console.log(`${tag} hit opened message 4200 marked, address ${page.url()}`);
  assert.equal(new URL(page.url()).search, '');
}

/** Back returns to a message search, and only a message search. */
async function backToSearch(page, go, tag) {
  await openArchive(go, page);
  await chooseMessages(page);
  await field(page).fill('answer');
  await hits(page).first().waitFor();
  const texts = await hits(page).allTextContents();
  const entry = await page.evaluate(() => ({ key: history.state.key, idx: history.state.idx }));
  await field(page).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/archive/${LONG_CHAT}`);
  await page.locator('[data-archive-message="4200"]').waitFor();
  await clearLog(page);
  await page.goBack();
  await hits(page).first().waitFor();
  await page.waitForTimeout(1000);
  const restored = await page.evaluate(() => ({
    text: history.state.usr?.archiveSearch?.text,
    key: history.state.key,
    idx: history.state.idx,
    pressed: document.querySelector('[data-archive-mode="messages"]').getAttribute('aria-pressed'),
    field: document.querySelector('#archive-filter').value,
  }));
  const again = await hits(page).allTextContents();
  const searched = await sent(page, '/history/search');
  console.log(`${tag} Back: ${JSON.stringify(restored)}, ${searched} search request(s)`);
  assert.deepEqual(restored, { text: 'answer', ...entry, pressed: 'true', field: 'answer' });
  assert.deepEqual(again, texts);
  assert.equal(searched, 1);
  // A reload of that entry gives the same, after one search.
  await page.reload();
  await hits(page).first().waitFor();
  await page.waitForTimeout(1000);
  assert.equal(await sent(page, '/history/search'), 1);
  assert.deepEqual(await hits(page).allTextContents(), texts);
  assert.equal(await field(page).inputValue(), 'answer');
  // Escape clears the active hit, and a second Escape changes nothing.
  await field(page).focus();
  await page.keyboard.press('ArrowDown');
  await page.locator('[data-history-hit][data-active]').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-history-hit][data-active]').count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-history-hit][data-active]').count(), 0);
  assert.equal(await field(page).inputValue(), 'answer');
  assert.equal(await modeButton(page, 'messages').getAttribute('aria-pressed'), 'true');
  // Clearing the field forgets the search and keeps the entry.
  await field(page).fill('');
  const cleared = await page.evaluate(() => ({
    kept: 'archiveSearch' in (history.state.usr ?? {}),
    key: history.state.key,
    idx: history.state.idx,
  }));
  assert.deepEqual(cleared, { kept: false, ...entry });
  // Choosing Titles forgets it too.
  await field(page).fill('answer');
  await hits(page).first().waitFor();
  await hits(page).first().click();
  await page.waitForURL(`**/archive/${LONG_CHAT}`);
  await page.locator('[data-archive-message="4200"]').waitFor();
  await page.goBack();
  await hits(page).first().waitFor();
  await modeButton(page, 'titles').click();
  assert.equal(
    await page.evaluate(() => 'archiveSearch' in (history.state.usr ?? {})),
    false,
    'Titles kept the message search',
  );
  // A title filter is lost on Back, as in M7.
  await field(page).fill('');
  await page.locator('[data-archive-row]').first().click();
  await page.waitForURL(/\/archive\/[0-9a-f-]+$/);
  await page.locator('[data-archive-message]').first().waitFor();
  await clearLog(page);
  await page.goBack();
  await page.locator('[data-archive-row]').first().waitFor();
  await page.waitForTimeout(500);
  assert.equal(await modeButton(page, 'titles').getAttribute('aria-pressed'), 'true');
  assert.equal(await field(page).inputValue(), '');
  assert.equal(await sent(page, '/history/search'), 0);
  console.log(`${tag} Back after Titles: Titles, an empty field, no search`);
}

/**
 * Back over an archive emptied in the meantime: one search, then M7's empty page,
 * which an import's `history-changed` reloads even with Messages kept.
 */
async function backToEmpty(page, go, tag) {
  await openArchive(go, page);
  await chooseMessages(page);
  await field(page).fill('answer');
  await hits(page).first().waitFor();
  await hits(page).first().click();
  await page.waitForURL(`**/archive/${LONG_CHAT}`);
  // The viewer is loaded lazily: until it shows, the archive page is still the one mounted.
  await page.locator('[data-archive-message="4200"]').waitFor();
  await page.evaluate(() => {
    window.__previewArchiveEmpty = true;
    window.__previewRequestLog = [];
  });
  await page.goBack();
  await page.locator('[data-archive-empty]').waitFor();
  await page.waitForTimeout(1000);
  const shown = await page.evaluate(() => ({
    field: document.querySelector('#archive-filter') !== null,
    results: document.querySelector('[data-history-search]') !== null,
  }));
  const searched = await sent(page, '/history/search');
  console.log(`${tag} Back to an empty archive: ${JSON.stringify(shown)}, ${searched} search`);
  assert.deepEqual(shown, { field: false, results: false });
  assert.equal(searched, 1);
  // An import into the empty archive: its change reads the list once, and the kept
  // message search continues once the archive has chats.
  await page.evaluate(() => {
    window.__previewArchiveEmpty = false;
    window.__previewRequestLog = [];
    window.__previewHistoryChanged();
  });
  await hits(page).first().waitFor();
  await page.waitForTimeout(1000);
  const filled = await page.evaluate(() => ({
    empty: document.querySelector('[data-archive-empty]') !== null,
    field: document.querySelector('#archive-filter')?.value ?? null,
    pressed: document.querySelector('[data-archive-mode="messages"]')?.getAttribute('aria-pressed'),
  }));
  const listed = await sent(page, '/history/archive');
  const again = await sent(page, '/history/search');
  console.log(
    `${tag} import into the empty archive: ${JSON.stringify(filled)}, ${listed} list read(s), ${again} search`,
  );
  assert.deepEqual(filled, { empty: false, field: 'answer', pressed: 'true' });
  assert.equal(listed, 1);
  assert.equal(again, 1);
  await page.reload();
}

/** Keys keep the active hit in view, hover and focus show, and typing stays fast. */
async function keysAndTyping(page, go, shot, tag) {
  await openArchive(go, page);
  await chooseMessages(page);
  await field(page).fill('many');
  await hits(page).first().waitFor();
  // One left edge (M11c): titles and hits start at the same x. The archive scope has no hit
  // that cannot open, so only the title and open hits are on this page.
  assertOneEdge(await historyTextEdges(page), `archive page, ${tag}`);
  const first = hits(page).first();
  const plain = await first.evaluate((node) => getComputedStyle(node).backgroundColor);
  await first.hover();
  await page.waitForTimeout(300);
  const hovered = await first.evaluate((node) => getComputedStyle(node).backgroundColor);
  assert.notEqual(hovered, plain, 'a hit shows no hover');
  await shot(page, `archive-search-hover-${tag}`);
  await page.mouse.move(0, 0);
  await field(page).focus();
  for (let step = 0; step < 15; step += 1) {
    await page.keyboard.press('ArrowDown');
    const inside = await page.evaluate(() => {
      const box = document.querySelector('[data-archive-scroller]').getBoundingClientRect();
      const hit = document.querySelector('[data-history-hit][data-active]').getBoundingClientRect();
      return hit.top >= box.top - 1 && hit.bottom <= box.bottom + 1;
    });
    assert.ok(inside, `ArrowDown ${step + 1} left the active hit out of view`);
  }
  const outline = await page
    .locator('[data-history-hit][data-active]')
    .evaluate((node) => getComputedStyle(node).outlineStyle);
  assert.equal(outline, 'solid');
  assert.equal(
    await field(page).getAttribute('aria-activedescendant'),
    await page.locator('[data-history-hit][data-active]').getAttribute('id'),
  );
  await shot(page, `archive-search-active-${tag}`);
  // Typing: every character shows, no long task, and the keystroke-to-frame time.
  const typing = async (held) => {
    await field(page).fill('');
    await page.evaluate(
      ([path, hold]) => {
        window.__previewHold = hold ? { [path]: new Promise(() => undefined) } : {};
        window.__frames = [];
        window.__longTasks = [];
        window.__longObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) window.__longTasks.push(entry.duration);
        });
        window.__longObserver.observe({ type: 'longtask' });
        document.querySelector('#archive-filter').addEventListener(
          'keydown',
          (event) => {
            const start = event.timeStamp;
            window.requestAnimationFrame(() => window.__frames.push(performance.now() - start));
          },
          { capture: true },
        );
      },
      [SEARCH_PATH, held],
    );
    await field(page).pressSequentially('abcdefghijklmnopqrst', { delay: 40 });
    await page.waitForTimeout(400);
    const result = await page.evaluate(() => {
      window.__longObserver.disconnect();
      window.__previewHold = {};
      const frames = [...window.__frames].sort((a, b) => a - b);
      return {
        value: document.querySelector('#archive-filter').value,
        median: Math.round(frames[Math.floor(frames.length / 2)] * 10) / 10,
        longest: Math.round(Math.max(0, ...window.__longTasks)),
      };
    });
    assert.equal(result.value, 'abcdefghijklmnopqrst');
    assert.ok(result.longest < 50, `typing caused a ${result.longest} ms task`);
    return result;
  };
  const held = await typing(true);
  const fast = await typing(false);
  console.log(
    `${tag} typing 20 characters: held median ${held.median} ms (longest task ${held.longest} ms), ` +
      `fast median ${fast.median} ms (longest task ${fast.longest} ms)`,
  );
}

/** A picture of the page, or of its top 360 px when `top` is set. */
async function shot(page, name, top = false) {
  if (!shots) return;
  const size = page.viewportSize();
  await page.screenshot({
    path: join(shots, `${name}.png`),
    ...(top ? { clip: { x: 0, y: 0, width: size.width, height: 360 } } : {}),
  });
}

const browser = await chromium.launch({ headless: true });

async function open(viewport, scheme) {
  const context = await browser.newContext({ viewport, colorScheme: scheme });
  const page = await context.newPage();
  const errors = [];
  const outside = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.host !== local) outside.push(request.url());
  });
  page.setDefaultTimeout(15000);
  // The note opens on the context's first load only, then counts as seen.
  let first = true;
  const go = async (path) => {
    await page.goto(new URL(path, base).href);
    if (first) await closeReleaseNotes(page);
    first = false;
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), scheme);
  };
  return { context, page, errors, outside, go };
}

try {
  for (const scheme of ['light', 'dark']) {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const tag = `${scheme}-${viewport.width}`;
      const { context, page, errors, outside, go } = await open(viewport, scheme);
      await messagesFrame(page, go, shot, tag);
      await staleLine(page, go, shot, tag);
      await keysAndTyping(page, go, shot, tag);
      await fixtureLines(page, go, shot, tag);
      // The behaviour cases do not depend on the theme or size: once is enough.
      if (tag === 'light-1440') {
        await messagesKeepList(page, go, tag);
        await openAndHostile(page, go, outside, tag);
        await backToSearch(page, go, tag);
        await backToEmpty(page, go, tag);
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(outside, []);
      await context.close();
    }
  }
  console.log('Claude app archive message search: passed');
} finally {
  await browser.close();
}
