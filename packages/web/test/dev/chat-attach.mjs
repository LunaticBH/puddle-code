/* global window, document, DataTransfer, DragEvent, ClipboardEvent, File */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// Attachments in the chat's composer (chat-mode C27) in the real Workspace: a PDF and an image
// dropped on the pane go to `uploads/` in one request and their paths land in the draft, nothing
// is submitted, a name with a space is quoted, a file pasted during a batch is refused with a
// note, a connection change and Cancel insert nothing and point at uploads/,
// over-limit batches never reach the host, a too-large file is refused alone, the tracked note
// shows once, and a pasted image attaches while a paste with text stays text. The fixture's
// transport answers the upload, so the daemon side is C26's tests.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = new URL('/test/dev/chat-toggle-fixture.html', base).href;
const RULE = '─'.repeat(80);
const screen = (lines) => `\x1b[?2004h\x1b[2J\x1b[H${lines.join('\r\n')}`;
const idle = screen([
  '⏺ A synthetic reply.',
  '',
  RULE,
  '❯ ',
  RULE,
  '\x1b[2m  ? for shortcuts\x1b[22m',
]);
const MiB = 1024 * 1024;

const shot = async (page, name) => {
  if (!process.env.SCREENSHOT_DIR) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `${name}.png`) });
};

async function open(options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture);
  await page.waitForFunction(() => window.chatToggleFixture !== undefined);
  const agent = await page.evaluate(() => window.chatToggleFixture.agent);
  const call = (name, ...args) =>
    page.evaluate(([method, rest]) => window.chatToggleFixture[method](...rest), [name, args]);
  return { context, page, errors, agent, call };
}

/** Drags synthetic files over the chat pane, and drops them unless `drop` is false. */
const dragFiles = (page, agent, specs, drop = true) =>
  page.evaluate(
    ([id, files, dropping]) => {
      const data = new DataTransfer();
      for (const { name, size, type } of files)
        data.items.add(new File([new Uint8Array(size)], name, { type }));
      const target = document.querySelector(`[data-chat-pane="${id}"]`);
      const fire = (type) =>
        target.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }),
        );
      fire('dragenter');
      fire('dragover');
      return dropping ? !fire('drop') : true;
    },
    [agent, specs, drop],
  );

try {
  const { context, page, errors, agent, call } = await open({
    viewport: { width: 1440, height: 900 },
  });
  const composer = page.locator(`[data-chat-composer="${agent}"]`);
  const field = composer.locator('[data-chat-composer-field]');
  const note = composer.locator('[data-chat-attach-note]');
  const attaching = composer.locator('[data-chat-attaching]');
  const attach = composer.locator('[data-chat-attach]');
  await field.waitFor();
  // Claude's idle composer is on screen, so Send would open: nothing may submit by itself.
  await call('output', idle);
  await field.fill('Read these:');
  await page.waitForFunction(
    (id) => !document.querySelector(`[data-chat-composer="${id}"] [data-chat-send]`).disabled,
    agent,
  );
  assert.equal(await attach.getAttribute('aria-label'), 'Attach files');

  // A drag over the pane says what a drop does, without moving the layout.
  await field.fill('Read these:');
  await dragFiles(page, agent, [{ name: 'report.pdf', size: 10, type: 'application/pdf' }], false);
  await page.locator('[data-chat-dragging]').waitFor();
  // One indicator for the drag: the line under the field, not the placeholder as well.
  assert.equal(await field.getAttribute('placeholder'), 'Message Claude');
  await composer.locator('[data-chat-attach-drop]').waitFor();
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-attach-drag-desktop-${theme}`);
  }
  await page.evaluate((id) => {
    const target = document.querySelector(`[data-chat-pane="${id}"]`);
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'x'));
    target.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: data }));
  }, agent);
  await page.waitForFunction(() => document.querySelector('[data-chat-dragging]') === null);

  // A PDF and an image dropped together: one request to uploads/, two paths in the draft.
  const prevented = await dragFiles(page, agent, [
    { name: 'report.pdf', size: 2048, type: 'application/pdf' },
    { name: 'diagram.png', size: 512, type: 'image/png' },
  ]);
  assert.equal(prevented, true, 'The drop is taken, so the browser does not open the file');
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-chat-composer="${id}"] [data-chat-composer-field]`)
        .value.includes('diagram.png'),
    agent,
  );
  assert.equal(await field.inputValue(), 'Read these: uploads/report.pdf uploads/diagram.png ');
  const [first] = await call('uploads');
  assert.equal(first.search, '?destination=uploads');
  assert.deepEqual(
    first.files.map((file) => file.name),
    ['report.pdf', 'diagram.png'],
  );
  assert.equal((await call('writes')).length, 0, 'Nothing was submitted');
  assert.equal(await page.locator('[data-chat-pending-item]').count(), 0, 'No pending bubble');
  assert.equal(await note.count(), 0, 'Nothing to say after a clean attach');

  // A picked file whose name holds a space is quoted.
  await field.fill('');
  await composer
    .locator('[data-chat-attach-input]')
    .setInputFiles({ name: 'my notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-chat-composer="${id}"] [data-chat-composer-field]`)
        .value.includes('my notes'),
    agent,
  );
  assert.equal(await field.inputValue(), '"uploads/my notes.txt" ');

  // A connection change while the upload runs inserts nothing.
  await field.fill('Keep me');
  await call('holdUploads', true);
  const attachesBefore = (await call('sent')).filter((m) => m.t === 'attach').length;
  await dragFiles(page, agent, [{ name: 'late.pdf', size: 10, type: 'application/pdf' }]);
  await attaching.waitFor();
  assert.equal(await attaching.getAttribute('data-chat-attaching'), '1');
  assert.equal(await attach.isDisabled(), true, 'One batch at a time');
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-attach-progress-desktop-${theme}`);
  }
  // A file pasted while the batch runs is not attached, and the status says so.
  const uploadsBefore = (await call('uploads')).length;
  const pasteTaken = await page.evaluate((id) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(8)], 'during.png', { type: 'image/png' }));
    const target = document.querySelector(
      `[data-chat-composer="${id}"] [data-chat-composer-field]`,
    );
    return !target.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    );
  }, agent);
  assert.equal(pasteTaken, true, 'The pasted file is taken from the field');
  await composer.locator('[data-chat-attach-busy]').waitFor();
  assert.equal(
    await composer.locator('[data-chat-attach-busy]').textContent(),
    'Files added while attaching were not attached.',
  );
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-attach-busy-desktop-${theme}`);
  }
  await call('drop');
  await note
    .filter({
      hasText:
        'The connection changed. No paths were inserted. Check uploads/ before attaching again.',
    })
    .waitFor();
  assert.match(await note.textContent(), /Files added while attaching were not attached\.$/);
  assert.equal((await call('uploads')).length, uploadsBefore, 'The paste sent no request');
  assert.equal(await field.inputValue(), 'Keep me', 'No path after a connection change');
  // Wait for the re-attach, so the next steps run on a connected socket.
  await page.waitForFunction(
    (before) => window.chatToggleFixture.sent().filter((m) => m.t === 'attach').length > before,
    attachesBefore,
  );

  // Cancel inserts nothing either.
  await dragFiles(page, agent, [{ name: 'cancel.pdf', size: 10, type: 'application/pdf' }]);
  await attaching.waitFor();
  await composer.locator('[data-chat-attach-cancel]').click();
  await note
    .filter({
      hasText: 'Cancelled. No paths were inserted. Check uploads/ before attaching again.',
    })
    .waitFor();
  assert.doesNotMatch(await note.textContent(), /Files added/, 'The busy note does not linger');
  assert.equal(await field.inputValue(), 'Keep me', 'No path after Cancel');
  await call('holdUploads', false);
  await call('releaseUploads');

  // Over the batch limits nothing is sent at all.
  const sentBefore = (await call('uploads')).length;
  await dragFiles(
    page,
    agent,
    Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.txt`, size: 1, type: 'text/plain' })),
  );
  await note
    .filter({ hasText: 'Attach at most 20 files at once. Nothing was attached.' })
    .waitFor();
  assert.equal((await call('uploads')).length, sentBefore, 'No request over the file count');

  // A file over the per-file limit is refused alone and the other still goes.
  await field.fill('');
  await dragFiles(page, agent, [
    { name: 'huge.bin', size: 64 * MiB + 1, type: 'application/octet-stream' },
    { name: 'small.txt', size: 3, type: 'text/plain' },
  ]);
  await note.filter({ hasText: 'Files over 64 MiB cannot be attached: huge.bin.' }).waitFor();
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-chat-composer="${id}"] [data-chat-composer-field]`)
        .value.includes('small.txt'),
    agent,
  );
  assert.equal(await field.inputValue(), 'uploads/small.txt ');
  assert.deepEqual(
    (await call('uploads')).at(-1).files.map((file) => file.name),
    ['small.txt'],
  );

  // The tracked note shows once per session.
  await call('trackUploads', true);
  await dragFiles(page, agent, [{ name: 'a.txt', size: 1, type: 'text/plain' }]);
  await note.filter({ hasText: 'uploads/ is tracked in this worktree' }).waitFor();
  for (const theme of ['light', 'dark']) {
    await call('theme', theme);
    await shot(page, `chat-attach-note-desktop-${theme}`);
  }
  await dragFiles(page, agent, [{ name: 'b.txt', size: 1, type: 'text/plain' }]);
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-chat-composer="${id}"] [data-chat-composer-field]`)
        .value.includes('b.txt'),
    agent,
  );
  assert.equal(await note.count(), 0, 'The tracked note is not repeated');
  await call('trackUploads', false);

  // A pasted image attaches. A paste that holds text stays text and uploads nothing.
  await field.fill('');
  const paste = (withText) =>
    page.evaluate(
      ([id, text]) => {
        const data = new DataTransfer();
        if (text) data.setData('text/plain', 'copied words');
        data.items.add(new File([new Uint8Array(8)], 'image.png', { type: 'image/png' }));
        const target = document.querySelector(
          `[data-chat-composer="${id}"] [data-chat-composer-field]`,
        );
        return !target.dispatchEvent(
          new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
        );
      },
      [agent, withText],
    );
  const beforeText = (await call('uploads')).length;
  assert.equal(await paste(true), false, 'A paste with text is left to the field');
  await page.waitForTimeout(300);
  assert.equal((await call('uploads')).length, beforeText, 'Text paste uploads nothing');
  assert.equal(await paste(false), true, 'A pasted image is taken');
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-chat-composer="${id}"] [data-chat-composer-field]`)
        .value.includes('image.png'),
    agent,
  );
  assert.equal(await field.inputValue(), 'uploads/image.png ');
  assert.equal((await call('writes')).length, 0, 'Still nothing submitted');
  assert.deepEqual(errors, []);
  await context.close();

  // The phone layout: Attach is a touch-sized button beside the field.
  {
    const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const select = phone.page.locator('.phone-selectors').getByLabel('Session');
    await select.waitFor();
    if ((await select.inputValue()) !== phone.agent) await select.selectOption(phone.agent);
    const phoneComposer = phone.page.locator(`.phone-view [data-chat-composer="${phone.agent}"]`);
    const button = phoneComposer.locator('[data-chat-attach]');
    await button.waitFor();
    const box = await button.boundingBox();
    assert.ok(box.width >= 36 && box.height >= 36, `touch target ${box.width}x${box.height}`);
    await phoneComposer.locator('[data-chat-composer-field]').fill('Summarise');
    await phone.call('holdUploads', true);
    await phoneComposer.locator('[data-chat-attach-input]').setInputFiles([
      { name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('pdf') },
      { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('jpg') },
    ]);
    await phoneComposer.locator('[data-chat-attaching="2"]').waitFor();
    for (const theme of ['light', 'dark']) {
      await phone.call('theme', theme);
      await shot(phone.page, `chat-attach-progress-phone-${theme}`);
    }
    await phone.call('holdUploads', false);
    await phone.call('releaseUploads');
    await phone.page.waitForFunction(
      (id) =>
        document
          .querySelector(`.phone-view [data-chat-composer="${id}"] [data-chat-composer-field]`)
          .value.includes('photo.jpg'),
      phone.agent,
    );
    assert.equal(
      await phoneComposer.locator('[data-chat-composer-field]').inputValue(),
      'Summarise uploads/report.pdf uploads/photo.jpg ',
    );
    for (const theme of ['light', 'dark']) {
      await phone.call('theme', theme);
      await shot(phone.page, `chat-attach-done-phone-${theme}`);
    }
    assert.equal((await phone.call('writes')).length, 0, 'Nothing submitted on the phone');
    assert.deepEqual(phone.errors, []);
    await phone.context.close();
  }
  console.log('chat-attach: ok');
} finally {
  await browser.close();
}
