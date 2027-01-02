/* global document, window, history, performance, PopStateEvent, PerformanceObserver, DataTransfer, DragEvent, File */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';

// The Claude app archive's views in the UI preview (memory and history M7, fork protocol 88),
// against the synthetic fixtures of src/dev/preview/past-chats.ts. In light and dark, at
// 1440x900 and 390x844: the list pages and filters on the host with a bounded window of
// rows; the Import dialog opens before its reads answer with its fields empty; two dropped
// ZIPs show one progress line; a reload during the import finds it running; its report groups
// skipped chats by reason under the damaged-export warning; a 5,000-message chat never holds
// more than 600 messages in the page; a reveal of message 4,200 opens there; thinking and tool
// parts start closed; a 5 MiB tool result shows cut and then whole, its three-byte character
// across a range intact; a reveal past the end opens at the last page and says so, and a
// failed reveal retries at its message; a 3 MiB prose part stops at its 1 MiB Markdown cap;
// after an import changes the archive, Show all reads nothing and offers a reload; and
// hostile prose sends no request, runs nothing and draws no
// Mermaid diagram or formula. Set
// SCREENSHOT_DIR to keep pictures.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const MOUNT_BUDGET = 100;
/** The longest main-thread task Show all may cause, in ms. */
const LONG_TASK_BUDGET = 200;
const LONG_CHAT = '00000000-0000-4000-8000-000000000001';
const TOOL_CHAT = '00000000-0000-4000-8000-000000000002';
const TABLE_CHAT = '00000000-0000-4000-8000-000000000003';
const HOSTILE_CHAT = '00000000-0000-4000-8000-000000000004';
const PROSE_CHAT = '00000000-0000-4000-8000-000000000006';
const PAGE_PATH = (uuid) => `/api/profiles/0000000001/history/archive/${uuid}`;
const local = new URL(base).host;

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

/** Long tasks (50 ms and over) on the main thread while `run` goes on. */
async function longTasks(page, run) {
  await page.evaluate(() => {
    window.__longTasks = [];
    window.__longObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__longTasks.push(entry.duration);
    });
    window.__longObserver.observe({ type: 'longtask' });
  });
  await run();
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    window.__longObserver.disconnect();
    const tasks = window.__longTasks;
    return {
      count: tasks.length,
      max: Math.round(Math.max(0, ...tasks)),
      total: Math.round(tasks.reduce((sum, value) => sum + value, 0)),
    };
  });
}

/** Opens the viewer at a message through router state, as a link to it does. */
async function revealAt(page, uuid, number, key) {
  await page.evaluate(
    ([chat, at, name]) => {
      history.pushState({ usr: { archiveReveal: at }, key: name, idx: 99 }, '', `/archive/${chat}`);
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    },
    [uuid, number, key],
  );
}

const shot = async (page, name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};

async function list(page, go, tag) {
  await go('archive');
  const counts = page.locator('[data-archive-counts]');
  await counts.waitFor();
  assert.equal((await counts.textContent()).trim(), '1,200 chats');
  await page.locator('[data-archive-rebuilt]').waitFor();
  const rows = page.locator('[data-archive-row]');
  await rows.first().waitFor();
  // Scroll to the end: pages arrive as the end nears and the far ones are dropped.
  const scroller = page.locator('[data-archive-scroller]');
  let most = 0;
  for (let step = 0; step < 80; step += 1) {
    await scroller.evaluate((node) => (node.scrollTop = node.scrollHeight));
    await page.waitForTimeout(60);
    most = Math.max(most, await rows.count());
  }
  const last = await rows.last().getAttribute('data-archive-row');
  console.log(`${tag} list: at most ${most} rows held, last row ${last}`);
  assert.ok(most <= 600, `the list held ${most} rows`);
  assert.equal(last, '00000000-0000-4000-8000-0000000004b0', 'the list did not reach its end');
  await scroller.evaluate((node) => (node.scrollTop = 0));
  await page.waitForTimeout(300);
  // The filter goes to the host after a pause, and the counts say how many matched.
  const from = await page.evaluate(() => window.__previewRequestLog.length);
  await page.locator('#archive-filter').pressSequentially('sourdough', { delay: 20 });
  await page.waitForFunction(() =>
    document.querySelector('[data-archive-counts]')?.textContent?.includes(' of '),
  );
  const asked = await page.evaluate(
    (start) =>
      window.__previewRequestLog.slice(start).filter((row) => row.endsWith('/history/archive')),
    from,
  );
  const titles = await rows.evaluateAll((nodes) => nodes.map((node) => node.textContent));
  console.log(
    `${tag} filter: ${(await counts.textContent()).trim()}, ${asked.length} list request(s)`,
  );
  assert.ok(asked.length <= 2, `typing sent ${asked.length} list requests`);
  assert.ok(titles.length > 0 && titles.every((title) => title.includes('sourdough')));
  await shot(page, `archive-list-${tag}`);
}

async function importFlow(page, go, tag) {
  await go('archive');
  const trigger = page
    .locator('[data-archive-page]')
    .getByRole('button', { name: 'Import', exact: true });
  await trigger.waitFor();
  // The dialog opens at once, before its reads answer, with its fields empty.
  await page.evaluate(() => {
    window.__previewHold = {};
    window.__release = {};
    for (const path of ['/api/accounts', '/api/profiles/0000000001/history/imports'])
      window.__previewHold[path] = new Promise((resolve) => (window.__release[path] = resolve));
  });
  const mount = await page.evaluate(async () => {
    const start = performance.now();
    const button = [...document.querySelectorAll('[data-archive-page] button')].find(
      (node) => node.textContent?.trim() === 'Import',
    );
    button.click();
    for (;;) {
      if (document.querySelector('[data-archive-import-dialog]')) return performance.now() - start;
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    }
  });
  const dialog = page.locator('[data-archive-import-dialog]');
  assert.ok(mount < MOUNT_BUDGET, `the Import dialog took ${Math.round(mount)} ms`);
  assert.equal((await dialog.locator('[data-archive-import-account]').textContent()).trim(), '');
  assert.equal(await dialog.locator('[data-archive-import-drop] li').count(), 1);
  await page.evaluate(() => Object.values(window.__release).forEach((release) => release()));
  // Two ZIP parts dropped on the dialog.
  await dialog.locator('[data-archive-import-drop]').evaluate((zone) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['PK\u0003\u0004one'], 'export-1.zip'));
    transfer.items.add(new File(['PK\u0003\u0004two'], 'export-2.zip'));
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true }));
  });
  await dialog.getByText('export-2.zip').waitFor();
  await dialog.locator('[data-archive-import-account]').click();
  await page.getByRole('option', { name: 'work' }).click();
  // Hold the upload's answer to see its one progress line.
  await page.evaluate(() => {
    window.__previewHold['/api/profiles/0000000001/history/imports'] = new Promise(
      (resolve) => (window.__releaseUpload = resolve),
    );
  });
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  const progress = dialog.locator('[data-archive-import-progress]');
  await progress.waitFor();
  assert.equal(await progress.count(), 1);
  assert.match((await progress.textContent()).trim(), /^Uploading .* of .*Cancel$/);
  await shot(page, `archive-import-uploading-${tag}`);
  await page.evaluate(() => {
    window.__releaseUpload();
    delete window.__previewHold['/api/profiles/0000000001/history/imports'];
  });
  await progress.getByText(/^(Reading the export|Writing chats)/).waitFor();
  // Closing the dialog does not cancel: the page shows the same quiet line.
  await page.keyboard.press('Escape');
  await page.locator('[data-archive-page] [data-archive-import-progress]').waitFor();
  // A reload during the import finds it running.
  await page.reload();
  const line = page.locator('[data-archive-page] [data-archive-import-progress]');
  await line.waitFor();
  const after = (await line.textContent()).trim();
  console.log(`${tag} import: dialog mounted in ${Math.round(mount)} ms, after reload "${after}"`);
  assert.match(after, /^(Reading the export|Writing chats|Finishing the import)/);
  await shot(page, `archive-import-running-${tag}`);
  // The dialog follows it to its report, which groups skipped chats by reason.
  await page
    .locator('[data-archive-page]')
    .getByRole('button', { name: 'Import', exact: true })
    .click();
  const report = page.locator('[data-archive-import-report]');
  await report.waitFor({ timeout: 20000 });
  await report.locator('[data-archive-import-warnings]').waitFor();
  const groups = await report
    .locator('[data-archive-skip-group]')
    .evaluateAll((nodes) =>
      nodes.map((node) => [
        node.dataset.archiveSkipGroup,
        node.querySelector('summary').textContent,
      ]),
    );
  console.log(`${tag} report groups: ${groups.map(([reason]) => reason).join(', ')}`);
  assert.deepEqual(
    groups.map(([reason]) => reason),
    ['too_large', 'busy', 'missing_uuid'],
  );
  assert.ok(groups[0][1].startsWith('2 '), groups[0][1]);
  assert.ok((await report.textContent()).includes('1 more skipped chat is not listed.'));
  await shot(page, `archive-import-report-${tag}`);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.sessionStorage.removeItem('puddle-preview-import'));
}

async function longChat(page, go, tag) {
  await go(`archive/${LONG_CHAT}`);
  const messages = page.locator('[data-archive-message]');
  await messages.first().waitFor();
  assert.equal(await messages.first().getAttribute('data-archive-message'), '1');
  // Thinking and tool parts start closed.
  const parts = page.locator('[data-archive-part="thinking"], [data-archive-part="tool-call"]');
  await parts.first().waitFor();
  assert.equal(await parts.evaluateAll((nodes) => nodes.filter((node) => node.open).length), 0);
  const scroller = page.locator('[data-archive-chat-scroller]');
  let most = 0;
  for (let step = 0; step < 70; step += 1) {
    await scroller.evaluate((node) => (node.scrollTop = node.scrollHeight));
    await page.waitForTimeout(80);
    most = Math.max(most, await messages.count());
  }
  const numbers = await messages.evaluateAll((nodes) =>
    nodes.map((node) => Number(node.dataset.archiveMessage)),
  );
  console.log(`${tag} 5,000 messages: at most ${most} held, last ${numbers.at(-1)}`);
  assert.ok(most <= 600, `the chat held ${most} messages`);
  assert.equal(numbers.at(-1), 5000);
  assert.ok(numbers.every((value, index) => index === 0 || value === numbers[index - 1] + 1));
  // A reveal travels in router state and opens at its message, never in the address.
  await page.evaluate((uuid) => {
    history.pushState(
      { usr: { archiveReveal: 4200 }, key: 'reveal', idx: 99 },
      '',
      `/archive/${uuid}`,
    );
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }, LONG_CHAT);
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-archive-message]')].some(
      (node) => node.dataset.archiveMessage === '4200',
    ),
  );
  await page.waitForTimeout(500);
  const top = await page.evaluate(() => {
    const scroller = document.querySelector('[data-archive-chat-scroller]');
    const edge = scroller.getBoundingClientRect().top;
    return [...document.querySelectorAll('[data-archive-message]')].find(
      (node) => node.getBoundingClientRect().bottom > edge,
    )?.dataset.archiveMessage;
  });
  console.log(`${tag} reveal: first message in view ${top}, address ${page.url()}`);
  assert.ok(Number(top) >= 4199 && Number(top) <= 4201, `the reveal opened at ${top}`);
  assert.equal(new URL(page.url()).search, '');
  await shot(page, `archive-chat-long-${tag}`);
  // A reveal past the end (a stale reference) opens at the last page and says so.
  await revealAt(page, LONG_CHAT, 9000, 'beyond');
  const beyond = page.locator('[data-archive-beyond]');
  await beyond.waitFor();
  await page.locator('[data-archive-message="5000"]').waitFor();
  const said = (await beyond.textContent()).trim();
  console.log(`${tag} reveal past the end: "${said}"`);
  assert.match(said, /^Message 9,000 is past the end of this chat, which has 5,000 messages\./);
  assert.equal(await page.getByText('This chat has no messages.').count(), 0);
  await shot(page, `archive-chat-beyond-${tag}`);
  // A reveal whose read fails: Retry opens at the message asked for, not at message 1.
  await page.evaluate((path) => {
    const failed = Promise.reject(new Error('history_busy'));
    failed.catch(() => undefined);
    window.__previewHold = { [path]: failed };
  }, PAGE_PATH(LONG_CHAT));
  await revealAt(page, LONG_CHAT, 4200, 'retry');
  await page.locator('[data-archive-retry]').waitFor();
  await page.evaluate(() => (window.__previewHold = {}));
  await page.locator('[data-archive-retry]').click();
  await page.locator('[data-archive-message="4200"]').waitFor();
  assert.equal(await page.locator('[data-archive-message="1"]').count(), 0);
  console.log(`${tag} retry after a failed reveal opened at 4,200`);
}

async function toolChat(page, go, tag) {
  await go(`archive/${TOOL_CHAT}`);
  const part = page.locator('[data-archive-part="tool-result"]');
  await part.waitFor();
  assert.equal(await part.evaluate((node) => node.open), false);
  await part.locator('summary').click();
  const cut = part.locator('[data-archive-part-cut]');
  await cut.waitFor();
  assert.match((await cut.textContent()).trim(), /^Shows 64 KiB of 5 MiB\./);
  await shot(page, `archive-chat-cut-${tag}`);
  const started = Date.now();
  const tasks = await longTasks(page, async () => {
    await part.locator('[data-archive-show-all]').click();
    await part.locator('[data-archive-show-all]').waitFor({ state: 'detached' });
    await page.waitForFunction(
      () => {
        const node = document.querySelector('[data-archive-part="tool-result"] pre');
        return node && node.textContent.length > 5_000_000;
      },
      undefined,
      { timeout: 30000 },
    );
  });
  const text = await part.locator('pre').evaluate((node) => ({
    length: node.textContent.length,
    euros: node.textContent.split('€').length - 1,
    broken: node.textContent.includes('�'),
  }));
  console.log(
    `${tag} tool result whole in ${Date.now() - started} ms: ${text.length} characters, ` +
      `${text.euros} euro signs, replacement characters ${text.broken}; ` +
      `long tasks ${tasks.count}, longest ${tasks.max} ms, ${tasks.total} ms in all`,
  );
  // Off-screen runs of lines are not laid out, so opening 5 MiB never freezes the page.
  assert.ok(tasks.max < LONG_TASK_BUDGET, `the longest task took ${tasks.max} ms`);
  assert.equal(text.euros, 2);
  assert.equal(text.broken, false);
  await page.locator('[data-archive-message-rest]').click();
  await page.locator('[data-archive-message="3"]').getByText('And the last part').waitFor();
  assert.equal(await page.locator('[data-archive-message-rest]').count(), 0);
  await shot(page, `archive-chat-whole-${tag}`);
}

async function proseChat(page, go, tag) {
  await go(`archive/${PROSE_CHAT}`);
  const part = page.locator('[data-archive-message="2"] [data-archive-part="prose"]');
  await part.waitFor();
  const cut = part.locator('[data-archive-part-cut]');
  assert.match((await cut.textContent()).trim(), /^Shows 64 KiB of 3 MiB\./);
  // Prose renders as Markdown, so its cap is far below a plain part's.
  const tasks = await longTasks(page, async () => {
    await part.locator('[data-archive-show-all]').click();
    await part.locator('[data-archive-part-capped]').waitFor({ timeout: 30000 });
  });
  const capped = (await part.locator('[data-archive-part-capped]').textContent()).trim();
  console.log(
    `${tag} 3 MiB prose: "${capped}"; long tasks ${tasks.count}, longest ${tasks.max} ms, ` +
      `${tasks.total} ms in all`,
  );
  assert.match(capped, /^Shows 1 MiB of 3 MiB/);
  // Its Markdown is laid out a piece a frame, never in one long task.
  assert.ok(tasks.max < LONG_TASK_BUDGET, `the longest task took ${tasks.max} ms`);
  assert.equal(await part.getByRole('button', { name: 'Download the whole part' }).count(), 1);
  await shot(page, `archive-chat-prose-capped-${tag}`);
  // A failed download says so, and Retry tries again.
  await page.evaluate(
    (path) => {
      const failed = Promise.reject(new Error('history_busy'));
      failed.catch(() => undefined);
      window.__previewHold = { [path]: failed };
    },
    `${PAGE_PATH(PROSE_CHAT)}/block`,
  );
  await part.getByRole('button', { name: 'Download the whole part' }).click();
  const lost = part.locator('[data-archive-download-failed]');
  await lost.waitFor();
  const sentence = (await lost.textContent()).trim();
  console.log(`${tag} failed download: "${sentence}"`);
  assert.match(sentence, /^The download failed\./);
  await page.evaluate(() => (window.__previewHold = {}));
  await part.getByRole('button', { name: 'Retry' }).click();
  await lost.waitFor({ state: 'detached', timeout: 30000 });
}

async function staleChat(page, go, tag) {
  await go(`archive/${TOOL_CHAT}`);
  const part = page.locator('[data-archive-part="tool-result"]');
  await part.waitFor();
  await part.locator('summary').click();
  // An import changed the archive while the chat is open.
  await page.evaluate(() => window.__previewHistoryChanged());
  const stale = page.locator('[data-archive-stale]');
  await stale.waitFor();
  // Show all reads nothing from offsets that may now be another version's.
  const asked = await page.evaluate(() => window.__previewRequestLog.length);
  await part.locator('[data-archive-show-all]').click();
  await part.locator('[data-archive-part-reload]').waitFor();
  const blocks = await page.evaluate(
    (start) => window.__previewRequestLog.slice(start).filter((row) => row.endsWith('/block')),
    asked,
  );
  assert.equal(blocks.length, 0);
  const said = (await part.locator('[data-archive-part-failed]').textContent()).trim();
  console.log(`${tag} archive changed: "${(await stale.textContent()).trim()}", part "${said}"`);
  await shot(page, `archive-chat-stale-${tag}`);
  await part.locator('[data-archive-part-reload]').click();
  await stale.waitFor({ state: 'detached' });
  // The chat is read again: its parts start afresh, closed and with no failure.
  await page.locator('[data-archive-part="tool-result"]').waitFor();
  assert.equal(await page.locator('[data-archive-part-failed]').count(), 0);
}

async function tableAndHostile(page, go, outside, tag) {
  await go(`archive/${TABLE_CHAT}`);
  const table = page.locator('[data-archive-table]');
  await table.waitFor();
  assert.equal(await table.evaluate((node) => node.open), false);
  await table.locator('summary').first().click();
  assert.equal(await page.locator('[data-archive-entry-link]').count(), 1);
  assert.equal(await page.locator('[data-archive-entry-download]').count(), 2);
  await page.locator('[data-archive-entry="2"] [data-archive-entry-download]').click();
  await page.locator('[data-archive-held]').waitFor();
  await shot(page, `archive-chat-table-${tag}`);
  await go(`archive/${HOSTILE_CHAT}`);
  await page.locator('[data-archive-message="2"] [data-chat-prose]').waitFor();
  await page.waitForTimeout(800);
  const ran = await page.evaluate(() => ({
    hostile: window.__hostile ?? null,
    frames: document.querySelectorAll('[data-archive-chat] iframe').length,
    images: document.querySelectorAll('[data-archive-chat] img').length,
    scriptLinks: [...document.querySelectorAll('[data-archive-chat] a')].filter((a) =>
      a.getAttribute('href')?.toLowerCase().startsWith('javascript:'),
    ).length,
    // Mermaid and maths stay their source: nothing is drawn or typeset.
    // Code blocks' own Copy icons are the only SVG allowed.
    drawn: [
      ...document.querySelectorAll(
        '[data-archive-chat] [data-chat-prose] svg, [data-archive-chat] .katex',
      ),
    ].filter((node) => !node.closest('.chat-code-header')).length,
    sources: [...document.querySelectorAll('[data-archive-chat] [data-chat-prose] pre')].filter(
      (node) => /graph TD|\\href/.test(node.textContent ?? ''),
    ).length,
    // Archive prose never links to a past chat (memory and history M10c).
    puddleLinks: document.querySelectorAll('[data-archive-chat] [data-puddle-link]').length,
  }));
  console.log(`${tag} hostile prose: ${JSON.stringify(ran)}, outside requests ${outside.length}`);
  assert.deepEqual(ran, {
    hostile: null,
    frames: 0,
    images: 0,
    scriptLinks: 0,
    drawn: 0,
    sources: 2,
    puddleLinks: 0,
  });
  assert.deepEqual(outside, []);
  await shot(page, `archive-chat-hostile-${tag}`);
}

try {
  for (const scheme of ['light', 'dark']) {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const tag = `${scheme}-${viewport.width}`;
      const { context, page, errors, outside, go } = await open(viewport, scheme);
      await list(page, go, tag);
      await importFlow(page, go, tag);
      await longChat(page, go, tag);
      await toolChat(page, go, tag);
      await proseChat(page, go, tag);
      await staleChat(page, go, tag);
      await tableAndHostile(page, go, outside, tag);
      assert.deepEqual(errors, []);
      await context.close();
    }
  }
  console.log('Claude app archive: passed');
} finally {
  await browser.close();
}
