/* global window, requestAnimationFrame */
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { screenshotPath } from '../screenshot-path.mjs';

// The chat reveal across desktop windows (memory and history M10d). The host window pushes the
// preview's chat session route with M10a's reveal state, through `__previewChatReveal`, and the
// real ProjectWindows, WindowTransfers and WindowCommands carry it to the window that handles the
// route. Headless Chromium against the UI-only preview under M10a's reveal scenario. No Electron,
// no daemon. The harness calls ProjectWindows.route unparsed, so main's IPC parse is proved by
// the desktop unit test, not here.

const PROJECT = '0000000002';
/** The item M10a's fixture shows for `PREVIEW_REVEAL_CURSOR`, "Sample question 5". */
const ITEM = 'q4';
const MOVED = 'This project is being moved';

const path = (page) => new URL(page.url()).pathname;
const frames = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
const toasts = (page) => page.locator('[data-sonner-toast]');
const pane = (page, session) => page.locator(`[data-chat-pane="${session}"]`);
const revealed = (page) => page.locator('[data-chat-revealed]');
const revealState = (page) => page.evaluate(() => window.history.state?.usr?.chatReveal ?? null);

/** The fixture's names, read from the preview's own modules. */
async function fixture(page) {
  return page.evaluate(async () => {
    const { chatSession } = await import('/src/dev/preview/data.ts');
    const { PREVIEW_REVEAL_CURSOR } = await import('/src/dev/preview/chat-reveal.ts');
    const { CHAT_REVEAL_LINES } = await import('/src/features/chat/reveal/messages.ts');
    return {
      session: chatSession.id,
      project: chatSession.project_id,
      cursor: PREVIEW_REVEAL_CURSOR,
      notCarried: CHAT_REVEAL_LINES.notCarried,
    };
  });
}

/** Pushes the session route with a reveal from `page`, as a link or a search hit would. */
async function push(page, route, session, cursor) {
  await page.waitForFunction(() => typeof window.__previewChatReveal === 'function');
  await page.evaluate(([p, s, c]) => window.__previewChatReveal(p, s, c), [route, session, cursor]);
}

/** Waits until main has answered a call for `route` after the first `count` answers. */
async function nextAnswer(answers, count, route) {
  const find = () => answers.slice(count).find((answer) => answer.request.route === route);
  await expect.poll(() => find() !== undefined).toBe(true);
  return find();
}

/** Shows the revealed entry with M10a's highlight, and its router state cleared after use. */
async function shownAtEntry(page, session) {
  await pane(page, session).waitFor();
  await page.locator(`[data-chat-revealed][data-chat-item="${ITEM}"]`).waitFor({
    state: 'attached',
  });
  await expect.poll(() => revealState(page)).toBeNull();
}

/**
 * Shows the session with no reveal: no highlight and no reveal line. With `chat` false only the
 * workspace is awaited: a restore with the route alone and no router state selects the session
 * in the sidebar and opens no tab for it, as before M10d.
 */
async function shownPlainly(page, session, { chat = true } = {}) {
  if (chat) await page.locator(`[data-chat-pane="${session}"][data-chat-status="ready"]`).waitFor();
  else await page.locator('[data-pane-tab]').first().waitFor();
  await frames(page);
  await frames(page);
  assert.equal(await revealed(page).count(), 0, 'no entry is revealed');
  assert.equal(await page.locator('[data-chat-reveal-line]').count(), 0, 'no reveal line');
  assert.equal(await revealState(page), null, 'no reveal state is left');
}

/** The same picture in the light and the dark theme, at 1440 px. */
async function keep(page, name, locator) {
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await frames(page);
    if (locator) await locator.waitFor({ state: 'attached' });
    await page.screenshot({ path: screenshotPath(`m10d-${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/**
 * Runs one case. `kind` is `open`, `restore`, `forwarded` or `failed`, and `flag` whether the
 * stubbed shell has `windows.chatReveal`. A project window for 0000000002 is open and the host
 * is at `/`. The restore cases close that window first, so nothing of the project flow follows.
 */
export async function checkChatReveal({
  kind,
  flag,
  source,
  target,
  targetId,
  profileId,
  state,
  commands,
  coordinator,
  routeRequests,
  routeAnswers,
  closePage,
}) {
  assert.ok(['open', 'restore', 'forwarded', 'failed'].includes(kind));
  for (const page of [source, target]) await page.setViewportSize({ width: 1440, height: 900 });
  const { session, project, cursor, notCarried } = await fixture(source);
  assert.equal(project, PROJECT, "the preview's chat session belongs to the project window");
  const route = `/project/${PROJECT}/session/${session}`;
  assert.equal(path(source), '/');
  /** The answer to the next call for the route, after its request was checked. */
  const answered = async (count) => {
    const answer = await nextAnswer(routeAnswers, count, route);
    const { request } = answer;
    assert.ok(routeRequests.includes(request), 'the harness recorded the request');
    if (flag) assert.deepEqual(request.reveal, { cursor }, 'the request carries the reveal');
    else assert.ok(!('reveal' in request), 'an older shell is never sent a reveal');
    return answer;
  };
  const returned = async () => {
    await closePage(targetId);
    assert.ok(state.returnedProject(targetId), 'the project is returned');
    assert.equal(path(source), '/');
  };

  if (kind === 'open') {
    // A static fill under reduced motion stays for both pictures; the fade would end first.
    if (flag) await target.emulateMedia({ reducedMotion: 'reduce' });
    const count = routeAnswers.length;
    await push(source, route, session, cursor);
    assert.equal((await answered(count)).handled, true);
    await expect.poll(() => path(target)).toBe(route);
    if (flag) {
      await shownAtEntry(target, session);
      await frames(source);
      await frames(source);
      assert.equal(await toasts(source).count(), 0, 'the host says nothing');
      await keep(target, 'revealed-project-window', revealed(target));
    } else {
      await shownPlainly(target, session);
      await expect(toasts(source).filter({ hasText: notCarried })).toHaveCount(1);
      assert.equal(await toasts(source).count(), 1, 'the host shows the one line');
      await keep(source, 'not-carried-host', toasts(source).filter({ hasText: notCarried }));
      await frames(source);
      await expect(toasts(source).filter({ hasText: notCarried })).toHaveCount(1);
    }
    return;
  }

  if (kind === 'restore') {
    await returned();
    const count = routeAnswers.length;
    await push(source, route, session, cursor);
    assert.equal((await answered(count)).handled, true);
    assert.equal(state.returnedProject(targetId), null, 'the real coordinator restored it');
    await expect.poll(() => path(source)).toBe(route);
    await shownAtEntry(source, session);
    await frames(source);
    await frames(source);
    assert.equal(await toasts(source).count(), 0, 'the host says nothing');
    // A reload does not open at the entry again.
    await Promise.all([
      source.waitForEvent('load'),
      source.evaluate(() => {
        void window.puddleDesktop.windows.reload();
      }),
    ]);
    await shownPlainly(source, session);
    return;
  }

  if (kind === 'forwarded') {
    assert.ok(flag, 'the forwarded case runs with the flag');
    await returned();
    const count = routeAnswers.length;
    // As main does for a project or pane window's route to a returned project.
    await commands.project('host', {
      kind: 'navigate-project',
      profileId,
      route,
      reveal: { cursor },
    });
    assert.equal((await answered(count)).handled, true);
    assert.equal(state.returnedProject(targetId), null, "the host's own effect restored it");
    await expect.poll(() => path(source)).toBe(route);
    await shownAtEntry(source, session);
    assert.equal(await toasts(source).count(), 0, 'the host says nothing');
    return;
  }

  // `failed`: main refuses the route because the project window is being moved.
  assert.ok(!flag, 'the failed case runs without the flag');
  const busy = coordinator.busy.bind(coordinator);
  coordinator.busy = (id) => id === targetId || busy(id);
  const count = routeAnswers.length;
  await push(source, route, session, cursor);
  assert.equal((await answered(count)).error, MOVED);
  await expect(toasts(source).filter({ hasText: MOVED })).toHaveCount(1);
  assert.equal(await toasts(source).filter({ hasText: notCarried }).count(), 0, 'no update line');
  assert.equal(path(source), '/');
  coordinator.busy = busy;
  // The same route again with no reveal, as the project flow calls it: no stale slot is taken.
  await returned();
  const again = routeAnswers.length;
  assert.equal(
    await source.evaluate(
      ([profileId, route]) => window.puddleDesktop.windows.projects.route({ profileId, route }),
      [profileId, route],
    ),
    true,
  );
  assert.equal((await nextAnswer(routeAnswers, again, route)).handled, true);
  assert.equal(state.returnedProject(targetId), null, 'the real coordinator restored it');
  await expect.poll(() => path(source)).toBe(route);
  await shownPlainly(source, session, { chat: false });
  assert.equal(await toasts(source).filter({ hasText: notCarried }).count(), 0, 'no update line');
}
