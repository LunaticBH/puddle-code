/* global window, document */
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

// A project or pane window showing a renderer-only route (memory and history M10b): the read-only
// conversation view. Real WindowCommands, DesktopWindowState and renderer handlers, in headless
// Chromium against the UI-only preview. No Electron, no daemon.

const REFUSAL = 'This window is showing past chats. Go back to its project first.';
const PROJECT = '0000000002';
const CONVERSATION = '/conversation/claude-code/preview-conversation';

const path = (page) => new URL(page.url()).pathname;
const showConversation = async (page) => {
  await page.waitForFunction(() => typeof window.__previewConversation === 'function');
  await page.evaluate(() => window.__previewConversation('claude-code', 'preview-conversation'));
  await page.locator('[data-conversation-view]').waitFor();
  assert.equal(path(page), CONVERSATION);
};
const noToast = async (page, when) =>
  assert.equal(await page.locator('[data-sonner-toast]').count(), 0, `${when}: no toast`);
const firstSession = (page) =>
  page.evaluate(async () => (await import('/src/dev/preview/data.ts')).sessions[0].id);
const keyOf = (page, ref) =>
  page.evaluate(
    async (value) =>
      (await import('/src/features/workspace/layout/layout-tree.ts')).tabRefKey(value),
    ref,
  );
/** Every leaf of a saved working set, wherever its layout keeps it. */
function leaves(value, found = []) {
  if (Array.isArray(value)) for (const item of value) leaves(item, found);
  else if (value && typeof value === 'object') {
    if (value.kind === 'leaf' && Array.isArray(value.tabs)) found.push(value);
    else for (const item of Object.values(value)) leaves(item, found);
  }
  return found;
}
const refused = async (promise, what) => {
  await assert.rejects(promise, (error) => {
    assert.equal(error.message, REFUSAL, `${what}: refused with the past-chats line`);
    return true;
  });
};

/**
 * `conversation-transfer`: a pane window on a pushed conversation refuses a dock of its pane,
 * a transfer into it and a layout seal, before any change. A transfer planned on its project and
 * cancelled after the window moved to the conversation is accepted and unfences it.
 */
export async function checkConversationTransfer({ state, commands, target, targetId, profileId }) {
  const savedTarget = () => JSON.stringify(state.read(targetId, profileId));
  const savedHost = () => JSON.stringify(state.read('host', profileId));
  const content = state.read(targetId, profileId).content;
  const leaf = content.snapshot.layout_tree;
  assert.equal(leaf?.kind, 'leaf', 'the pane window holds one pane');
  const incoming = {
    ...content,
    buffers: [],
    views: {},
    snapshot: { ...content.snapshot, layout_tree: { ...leaf, id: 'conversation-incoming' } },
  };

  await showConversation(target);
  const before = [savedTarget(), savedHost()];
  await refused(
    commands.moveContent(targetId, {
      kind: 'move-pane',
      profileId,
      projectId: PROJECT,
      paneId: leaf.id,
      destinationId: 'host',
      destinationProjectId: PROJECT,
      placement: { paneId: 'host-pane', edge: 'left' },
    }),
    'dock',
  );
  await refused(
    commands.transfer(targetId, {
      kind: 'plan-pane',
      transferId: 'conversation-pane',
      profileId,
      projectId: PROJECT,
      content: incoming,
      placement: { paneId: leaf.id, edge: 'left' },
    }),
    'pane transfer into it',
  );
  await refused(
    commands.transfer(targetId, {
      kind: 'plan-tab',
      transferId: 'conversation-tab',
      profileId,
      projectId: PROJECT,
      content: incoming,
      placement: { paneId: leaf.id, edge: 'center' },
    }),
    'tab transfer into it',
  );
  await refused(
    commands.arrangement(targetId, {
      kind: 'seal-layout',
      arrangementId: 'conversation-seal',
      profileId,
    }),
    'layout seal',
  );
  assert.deepEqual([savedTarget(), savedHost()], before, 'both working sets are unchanged');
  await target.locator('[data-conversation-view]').waitFor();
  assert.equal(path(target), CONVERSATION, 'the window still shows the conversation');
  await noToast(target, 'refusals');

  // Back on its project, a planned transfer fences the window. Moved to the conversation, its
  // cancel is still accepted, and the window is no longer fenced.
  await target.locator('[data-conversation-back]').click();
  await expect.poll(() => path(target).startsWith(`/project/${PROJECT}`)).toBe(true);
  await target.locator('[data-conversation-view]').waitFor({ state: 'detached' });
  await commands.transfer(targetId, {
    kind: 'plan-pane',
    transferId: 'conversation-cancel',
    profileId,
    projectId: PROJECT,
    content: incoming,
    placement: { paneId: leaf.id, edge: 'left' },
  });
  await expect.poll(() => target.evaluate(() => document.getElementById('root').inert)).toBe(true);
  await showConversation(target);
  await commands.transfer(targetId, {
    kind: 'cancel-window',
    transferId: 'conversation-cancel',
    profileId,
  });
  await expect.poll(() => target.evaluate(() => document.getElementById('root').inert)).toBe(false);
  await noToast(target, 'cancel');
  console.log('Conversation transfer refusals and a late cancel pass.');
}

/**
 * `conversation-refuse-project` (M10b review): a project window on a pushed conversation refuses
 * every content move and every transfer or layout start the guard covers, before any change.
 */
export async function checkConversationRefuseProject({
  state,
  commands,
  target,
  targetId,
  profileId,
}) {
  const savedTarget = () => JSON.stringify(state.read(targetId, profileId));
  const savedHost = () => JSON.stringify(state.read('host', profileId));
  const session = await firstSession(target);
  const content = state.read(targetId, profileId).content;
  const incoming = { ...content, buffers: [], views: {} };
  const placement = { paneId: 'host-pane', edge: 'left' };
  const moves = {
    'move-project': { kind: 'move-project', profileId, projectId: PROJECT, destinationId: 'host' },
    'move-tab': {
      kind: 'move-tab',
      profileId,
      projectId: PROJECT,
      ref: { type: 'terminal', session },
      destinationId: 'host',
      destinationProjectId: PROJECT,
      placement: { paneId: 'host-pane', edge: 'center' },
    },
    'move-pane': {
      kind: 'move-pane',
      profileId,
      projectId: PROJECT,
      paneId: 'project-pane',
      destinationId: 'host',
      destinationProjectId: PROJECT,
      placement,
    },
  };
  const transfers = {
    'plan-project': { kind: 'plan-project', transferId: 'conversation-project', profileId },
    'plan-pane': { kind: 'plan-pane', transferId: 'conversation-pane', profileId, placement },
    'plan-tab': {
      kind: 'plan-tab',
      transferId: 'conversation-tab',
      profileId,
      placement: { paneId: 'host-pane', edge: 'center' },
    },
  };

  await showConversation(target);
  const before = [savedTarget(), savedHost()];
  for (const [what, command] of Object.entries(moves))
    await refused(commands.moveContent(targetId, command), what);
  for (const [what, command] of Object.entries(transfers))
    await refused(
      commands.transfer(targetId, { ...command, projectId: PROJECT, content: incoming }),
      what,
    );
  await refused(
    commands.arrangement(targetId, {
      kind: 'seal-layout',
      arrangementId: 'conversation-seal',
      profileId,
    }),
    'seal-layout',
  );
  assert.deepEqual([savedTarget(), savedHost()], before, 'both working sets are unchanged');
  await target.locator('[data-conversation-view]').waitFor();
  assert.equal(path(target), CONVERSATION, 'the project window still shows the conversation');
  await noToast(target, 'project refusals');
  console.log('Conversation refusals in a project window pass.');
}

/**
 * `conversation-close-review` and `conversation-close` (M10b review): main's `review-close` to a
 * pane window on a conversation. With a draft the window returns to its project and shows the
 * Workspace's review. With nothing to review it completes the close where it is.
 */
export async function checkConversationClose({ commands, target, targetId, draft, reviewed }) {
  await showConversation(target);
  await commands.request(targetId, 'review-close');
  if (draft) {
    await expect.poll(() => path(target).startsWith(`/project/${PROJECT}`)).toBe(true);
    await target.locator('[data-conversation-view]').waitFor({ state: 'detached' });
    const dialog = target.getByRole('dialog').filter({ hasText: 'Discard changes to' });
    await dialog.waitFor();
    assert.equal(reviewed(targetId), false, 'the draft is reviewed before the pane closes');
    await dialog.getByRole('button', { name: 'Keep editing', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(reviewed(targetId), false, 'Keep editing keeps the pane');
  } else {
    await expect.poll(() => reviewed(targetId)).toBe(true);
    assert.equal(path(target), CONVERSATION, 'a clean pane closes where it is');
  }
  await noToast(target, 'close');
  console.log(`Closing a pane window on a conversation (${draft ? 'draft' : 'clean'}) passes.`);
}

/**
 * `conversation-activate`: `activate-tab` delivered to a project window on a conversation returns
 * it to its project with that tab active; `navigate-project` replaces the conversation too.
 */
export async function checkConversationActivate({ state, commands, target, targetId, profileId }) {
  const session = await firstSession(target);
  const sessionRoute = `/project/${PROJECT}/session/${session}`;
  const ref = { type: 'terminal', session };
  const key = await keyOf(target, ref);
  await target.waitForFunction(() => typeof window.__previewPush === 'function');
  await target.evaluate((route) => window.__previewPush(route), sessionRoute);
  await target.locator('.xterm').first().waitFor();
  await target
    .locator('[data-pane-tab]')
    .filter({ hasText: 'README.md' })
    .first()
    .click({ position: { x: 10, y: 12 } });
  await target.locator('[data-editor-surface] .monaco-editor').first().waitFor();
  const holding = () =>
    leaves(state.read(targetId, profileId).content.snapshot).find((leaf) =>
      leaf.tabs.some((tab) => tab.type === 'terminal' && tab.session === session),
    );
  await expect.poll(() => holding()?.activeKey !== key && holding() !== undefined).toBe(true);

  await showConversation(target);
  await commands.request(targetId, 'activate-tab', { profileId, ref });
  await expect.poll(() => path(target).startsWith(`/project/${PROJECT}`)).toBe(true);
  await target.locator('[data-conversation-view]').waitFor({ state: 'detached' });
  await target.locator('.xterm').first().waitFor();
  await expect.poll(() => holding()?.activeKey).toBe(key);
  await noToast(target, 'activate-tab');

  await showConversation(target);
  await commands.project(targetId, { kind: 'navigate-project', profileId, route: sessionRoute });
  await expect.poll(() => path(target)).toBe(sessionRoute);
  await target.locator('[data-conversation-view]').waitFor({ state: 'detached' });
  await target.locator('.xterm').first().waitFor();
  await noToast(target, 'navigate-project');
  console.log('Conversation activate-tab and navigate-project pass.');
}

/**
 * `conversation-notification`: a notification click for the terminal a pane window holds, while
 * that window shows a conversation, goes through `findPane` and `activate-tab` as main does.
 */
export async function checkConversationNotification({ source, target, profileId }) {
  const session = await firstSession(target);
  await showConversation(target);
  const shown = await source.evaluate(
    ([profile, id]) =>
      window.puddleDesktop.windows.transfers.focusPane({
        profileId: profile,
        ref: { type: 'terminal', session: id },
      }),
    [profileId, session],
  );
  assert.equal(shown, true, 'the pane window answers the notification');
  await expect.poll(() => path(target)).toBe(`/project/${PROJECT}`);
  await target.locator('[data-conversation-view]').waitFor({ state: 'detached' });
  await target.locator('.xterm').first().waitFor();
  await noToast(target, 'notification');
  console.log('Conversation notification click passes.');
}
