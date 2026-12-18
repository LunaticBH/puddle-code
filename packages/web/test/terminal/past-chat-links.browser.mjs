/* global window */
// Links to past chats in the workspace's terminals (memory and history M10e):
// the real KeepAliveHost, Terminal, terminals' opener and Toaster, bundled
// with esbuild and run in headless Chromium with a synthetic transport.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { screenshotPath } from '../dev/screenshot-path.mjs';

const require = createRequire(import.meta.url);
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./past-chat-links-entry.tsx', import.meta.url))],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  loader: { '.css': 'empty' },
  // An iife bundle empties `import.meta`: the preview's own mode, so
  // `usePastChatsOffered` reads the synthetic transport as local (decision D5).
  define: { 'import.meta.env': JSON.stringify({ MODE: 'ui-preview' }) },
});

const LINES = {
  looking: 'Looking for that message…',
  busy: 'Puddle is busy with its history. Click the link again in a moment.',
  unavailable: 'That chat cannot be read just now.',
  moved: 'Puddle cannot find that message in the chat now.',
  failed: 'Puddle could not look up that link.',
  otherProfile: 'This link is for another profile, so it was not opened.',
};
const OPEN_CONVERSATION = 'Open the conversation';

const browser = await chromium.launch();
try {
  // Reduced motion: the toasts' entry transition runs on real time, which the
  // page's installed clock does not drive.
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://terminal.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('https://terminal.test/');
  await page.addStyleTag({
    content:
      readFileSync(require.resolve('@xterm/xterm/css/xterm.css'), 'utf8') +
      '\n.size-full {width:100%;height:100%}.hidden {display:none}' +
      '\nbody {margin:0;padding:16px;background:#fff;font-family:sans-serif}',
  });
  await page.clock.install();
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => window.ready());
  await page.evaluate(() => window.mount());
  await expect
    .poll(async () => {
      assert.deepEqual(errors, [], 'page errors');
      await page.clock.runFor(100);
      return page.evaluate(() => window.live());
    })
    .toBe(true);
  await page.clock.runFor(200);

  const link = (ref, profile) => page.evaluate(([r, p]) => window.link(r, p), [ref, profile]);
  const write = async (data) => {
    const row = await page.evaluate((text) => window.write(text), data);
    await page.clock.runFor(100);
    return row;
  };
  const cell = (col, row) => page.evaluate(([c, r]) => window.cell(c, r), [col, row]);
  /** Hovers cell (`col`, `row`) after leaving for an empty row, so xterm asks again. */
  const hover = async (col, row) => {
    const away = await cell(0, rows.blank);
    await page.mouse.move(away.x, away.y);
    await page.clock.runFor(50);
    const at = await cell(col, row);
    await page.mouse.move(at.x, at.y);
    await page.clock.runFor(50);
    return page.evaluate(() => window.pointer());
  };
  const click = async (col, row) => {
    assert.equal(await hover(col, row), true, `a pointer at ${col}, ${row} before the click`);
    await page.mouse.down();
    await page.mouse.up();
  };
  const toasts = () => page.evaluate(() => window.toasts());
  const requests = () => page.evaluate(() => window.requests());
  const where = () => page.evaluate(() => window.where());
  const settle = async () => {
    for (let i = 0; i < 5; i++) await page.clock.runFor(100);
  };

  const cols = await page.evaluate(() => window.cols());
  assert(cols > 130, `the terminal is wide enough for a chat link on one row (${cols} columns)`);
  const links = {
    hold: await link('hold'),
    session: await link('session'),
    conversation: await link('conversation'),
    moved: await link('moved'),
    busy: await link('busy'),
    unavailable: await link('unavailable'),
    broken: await link('broken'),
    network: await link('network'),
    other: await link('session', '0000000009'),
    wrapped: await link('wrapped'),
  };
  const rows = {};
  rows.blank = await write('\r\n');
  for (const name of [
    'hold',
    'session',
    'conversation',
    'moved',
    'busy',
    'unavailable',
    'broken',
    'network',
    'other',
  ])
    rows[name] = await write(`Open ${links[name]} now\r\n`);
  // One line wider than the terminal: it soft-wraps 40 characters into the link.
  const wrapAt = 40;
  rows.soft = await write(`${' '.repeat(cols - wrapAt)}${links.wrapped}\r\n`);
  rows.hard = await write(
    `${' '.repeat(cols - wrapAt)}${links.wrapped.slice(0, wrapAt)}\r\n${links.wrapped.slice(wrapAt)}\r\n`,
  );
  // An archive link the agent's screen hard-wrapped where the first row alone
  // would still parse (M10e review): after `?m=12`, before `34`, and after its
  // `?`, which the finder leaves out of a link. Neither row may be offered.
  const archive = `puddle://archive/${await page.evaluate(() => window.profile)}/00000000-0000-4000-8000-0000000c0ffe?m=1234`;
  const hardCuts = [archive.length - 2, archive.length - 6];
  rows.hardArchive = [];
  for (const cut of hardCuts)
    rows.hardArchive.push(
      await write(`${' '.repeat(cols - cut)}${archive.slice(0, cut)}\r\n${archive.slice(cut)}\r\n`),
    );
  rows.refused = await write(`Open ${links.session}%20 now\r\n`);
  const LINK_COL = 5 + 20;

  // Links false, then true: the same xterm offers them once they are on.
  assert.equal(await hover(LINK_COL, rows.session), false, 'no pointer while links are off');
  assert.equal(await page.evaluate(() => window.opens()), 1, 'one xterm');
  await page.evaluate(() => window.links(true));
  await page.clock.runFor(100);
  assert.equal(await hover(LINK_COL, rows.session), true, 'a pointer once links are on');
  assert.equal(await page.evaluate(() => window.opens()), 1, 'no new xterm for links');
  await page.screenshot({ path: screenshotPath('m10e-link-hover.png') });

  // A click with the resolve held: the looking toast at once and while held.
  await hover(LINK_COL, rows.hold);
  await page.evaluate(() => window.clearLongTasks());
  await page.mouse.down();
  await page.mouse.up();
  // The app's Toaster shows a toast after a zero-delay timeout: one millisecond
  // of the page's clock, less than one animation frame.
  await page.clock.runFor(1);
  assert.deepEqual(await toasts(), [{ title: LINES.looking, buttons: [] }], 'looking at once');
  const tasks = await page.evaluate(() => window.longTasks());
  assert(
    tasks.every((duration) => duration <= 50),
    `no task over 50 ms from the click to the looking toast: ${JSON.stringify(tasks)}`,
  );
  await page.screenshot({ path: screenshotPath('m10e-looking.png') });
  await page.clock.runFor(60_000);
  assert.deepEqual(await toasts(), [{ title: LINES.looking, buttons: [] }], 'still looking');
  await click(LINK_COL, rows.hold);
  await page.clock.runFor(100);
  assert.deepEqual(await requests(), [links.hold], 'a second click asks nothing');

  // Released as a session target.
  assert.equal(await page.evaluate(() => window.release()), true);
  await settle();
  const session = await page.evaluate(() => window.session);
  const revealed = await where();
  assert.equal(revealed.path, `/project/${session.project}/session/${session.session}`);
  assert.deepEqual(revealed.usr, { chatReveal: { session: session.session, cursor: 'l20' } });
  assert.deepEqual(await toasts(), [], 'the toast goes with the navigation');

  // A conversation target.
  await click(LINK_COL, rows.conversation);
  await settle();
  const conversation = await page.evaluate(() =>
    window.conversationPath('claude-code', 'conversation-ref'),
  );
  assert.equal((await where()).path, conversation);
  assert.deepEqual((await where()).usr, { conversationReveal: 'l50' });
  assert.deepEqual(await toasts(), []);

  // Moved, with its action.
  await click(LINK_COL, rows.moved);
  await settle();
  assert.deepEqual(await toasts(), [{ title: LINES.moved, buttons: [OPEN_CONVERSATION] }]);
  await page.screenshot({ path: screenshotPath('m10e-moved.png') });
  const action = await page.locator('[data-sonner-toast] button[data-button]').boundingBox();
  assert(action, 'the action button shows');
  await page.mouse.click(action.x + action.width / 2, action.y + action.height / 2);
  await settle();
  assert.equal((await where()).path, '/conversation/claude-code/moved');
  assert.deepEqual(await toasts(), []);

  // Each failure says its line, asks nothing by itself, and once per click.
  for (const [name, line] of [
    ['busy', LINES.busy],
    ['unavailable', LINES.unavailable],
    ['broken', LINES.failed],
    ['network', LINES.failed],
  ]) {
    const before = (await requests()).length;
    await click(LINK_COL, rows[name]);
    await settle();
    assert.deepEqual(await toasts(), [{ title: line, buttons: [] }], name);
    if (name === 'busy') await page.screenshot({ path: screenshotPath('m10e-busy.png') });
    await page.clock.runFor(60_000);
    assert.equal((await requests()).length, before + 1, `${name}: no second request by itself`);
    await click(LINK_COL, rows[name]);
    await settle();
    assert.equal((await requests()).length, before + 2, `${name}: one more click, one request`);
  }

  // Another profile's link asks nothing.
  const before = (await requests()).length;
  await click(LINK_COL, rows.other);
  await settle();
  assert.deepEqual(await toasts(), [{ title: LINES.otherProfile, buttons: [] }]);
  assert.equal((await requests()).length, before, 'no request for another profile');

  // A soft-wrapped link is whole on both rows. A hard-wrapped one and a
  // refused form are not links.
  const wrappedStart = cols - wrapAt;
  assert.equal(await hover(wrappedStart + 5, rows.soft), true, 'pointer on the first row');
  assert.equal(await hover(5, rows.soft + 1), true, 'pointer on the soft-wrapped row');
  await click(5, rows.soft + 1);
  await settle();
  assert.equal((await requests()).at(-1), links.wrapped, 'the click passes the whole link');
  assert.equal(await hover(wrappedStart + 5, rows.hard), false, 'no pointer on a hard-wrapped row');
  assert.equal(await hover(5, rows.hard + 1), false, 'nor on its next row');
  for (const [i, cut] of hardCuts.entries()) {
    const at = rows.hardArchive[i];
    const tail = archive.slice(cut);
    assert.equal(
      await hover(cols - cut + 5, at),
      false,
      `no pointer on an archive link hard-wrapped before ${tail}`,
    );
    assert.equal(await hover(1, at + 1), false, `nor on its next row, ${tail}`);
  }
  assert.equal(await hover(LINK_COL, rows.refused), false, 'no pointer on a refused form');

  // M10e review: another link clicked while one is looked up keeps its own
  // toast. The held lookup is aborted, its toast dismissed, and the new one
  // must not take that dismissal, which sonner applies frames later.
  for (const [name, line] of [
    ['other', LINES.otherProfile],
    ['broken', LINES.failed],
  ]) {
    await click(LINK_COL, rows.hold);
    await settle();
    assert.deepEqual(await toasts(), [{ title: LINES.looking, buttons: [] }], `held, ${name}`);
    await click(LINK_COL, rows[name]);
    await settle();
    await page.clock.runFor(1000);
    assert.deepEqual(await toasts(), [{ title: line, buttons: [] }], `${name} after a held link`);
  }
  // A toast the toaster closes by itself takes its last frames to go. A link
  // clicked then shows its looking toast, which must not go with the old one.
  await click(LINK_COL, rows.busy);
  await settle();
  assert.deepEqual(await toasts(), [{ title: LINES.busy, buttons: [] }], 'busy before it closes');
  await hover(LINK_COL, rows.hold);
  for (let i = 0; i < 200 && (await toasts()).length > 0; i++) await page.clock.runFor(20);
  assert.deepEqual(await toasts(), [], 'the busy toast closed by itself');
  await page.mouse.down();
  await page.mouse.up();
  await settle();
  await page.clock.runFor(1000);
  assert.deepEqual(
    await toasts(),
    [{ title: LINES.looking, buttons: [] }],
    'looking after a toast that closed by itself',
  );
  assert.equal(await page.evaluate(() => window.release()), true);
  await settle();
  assert.deepEqual(await toasts(), [], 'the toast goes with the navigation');
  await page.evaluate(() => window.go('/'));
  await settle();

  // Held, then the entry navigates elsewhere: nothing navigates on release.
  await page.evaluate(() => window.go('/'));
  await settle();
  await click(LINK_COL, rows.hold);
  await settle();
  assert.deepEqual(await toasts(), [{ title: LINES.looking, buttons: [] }]);
  await page.evaluate(() => window.go('/elsewhere'));
  await settle();
  assert.equal(await page.evaluate(() => window.release()), true);
  await settle();
  assert.equal((await where()).path, '/elsewhere', 'a late reply navigates nothing');
  assert.deepEqual(await toasts(), [], 'and its toast is gone');

  // Held, then the harness unmounts: the toast goes and the request is aborted.
  await click(LINK_COL, rows.hold);
  await settle();
  assert.deepEqual(await toasts(), [{ title: LINES.looking, buttons: [] }]);
  const abortedBefore = await page.evaluate(() => window.aborted());
  await page.evaluate(() => window.unmount());
  await settle();
  assert.deepEqual(await toasts(), [], 'the toast goes with the workspace');
  assert.equal(await page.evaluate(() => window.aborted()), abortedBefore + 1, 'aborted');
  await page.evaluate(() => window.release());
  await settle();
  assert.equal((await where()).path, '/elsewhere', 'nothing navigates after the unmount');

  assert.deepEqual(errors, [], 'page errors');
  console.log(
    `Terminal links to past chats: one xterm across links off and on, the looking toast at once (long tasks ${JSON.stringify(tasks)}), session and conversation targets, moved and its action, each failure once per click, another profile, soft and hard wraps, refused forms, and a late reply after navigation and unmount pass.`,
  );
} finally {
  await browser.close();
}
