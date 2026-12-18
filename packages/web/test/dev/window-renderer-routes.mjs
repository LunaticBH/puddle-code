/* global window, document */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';

// Renderer-only routes in desktop windows (memory and history M10b): the archive and a read-only
// past conversation are never sent to the shell. Pushed in any window they open there; Back and
// Forward to them ask nothing; a reload keeps them in the host window and returns a project or
// pane window to its project, with no toast. The desktop bridge is a synthetic stub in headless
// Chromium against the UI-only preview, whose route call refuses every path the shell's schema
// refuses, as window-archive-reload.mjs does. No Electron, no daemon.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const PROJECT = '0000000002';
const PROFILE = '0000000001';
const CONVERSATION = '/conversation/claude-code/preview-conversation';

const browser = await chromium.launch({ headless: true });

async function open(kind) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.addInitScript(
    ({ kind, profile, project }) => {
      window.routeRequests = [];
      const known =
        /^\/(?:project\/[0-9a-f]{10}(?:\/session\/[0-9a-f-]{36})?|settings(?:\/[a-z-]+)?)?$/;
      const identity =
        kind === 'host'
          ? { id: 'host-1', kind: 'host' }
          : { id: `${kind}-1`, kind, profileId: profile, projectId: project };
      window.puddleDesktop = {
        raiseWindow() {},
        updateReady: async () => null,
        onUpdateReady: () => () => {},
        isFullScreen: async () => false,
        windows: {
          version: 1,
          context: async () => ({ identity, hostId: 'host' }),
          // The window's working set, kept across a reload as the shell keeps it. A project or
          // pane window starts from a seed holding the sample README, as a transfer leaves it.
          read: async (profileId) => {
            const saved = JSON.parse(window.sessionStorage.getItem('window-state') ?? 'null');
            if (saved || kind === 'host') return saved;
            const { state, sessions } = await import('/src/dev/preview/data.ts');
            const { tabRefKey } = await import('/src/features/workspace/layout/layout-tree.ts');
            const ref = {
              type: 'editor',
              tab: { session: sessions[0].id, path: 'README.md', view: 'source' },
            };
            const leaf = {
              kind: 'leaf',
              id: 'fixture-pane',
              tabs: [ref],
              activeKey: tabRefKey(ref),
              previewKey: null,
            };
            const snapshot =
              kind === 'project'
                ? {
                    ...state.ui_state,
                    layout_mode: 'project',
                    project_layouts: {
                      [project]: { layout_tree: leaf, active_session: null, layout_ref: null },
                    },
                    explorer_pin: sessions[0].id,
                    layout_tree: null,
                  }
                : {
                    ...state.ui_state,
                    layout_mode: 'profile',
                    project_layouts: {},
                    layout_tree: leaf,
                  };
            const seeded = { revision: 1, content: { snapshot, buffers: [], views: {} } };
            window.sessionStorage.setItem('window-state', JSON.stringify(seeded));
            void profileId;
            return seeded;
          },
          write: async (request) => {
            const saved = { revision: request.revision + 1, content: request.content };
            window.sessionStorage.setItem('window-state', JSON.stringify(saved));
            return saved;
          },
          projects: {
            prepare: async () => false,
            focus: async () => false,
            // As the main process does: a route its schema refuses is an error.
            route: async (request) => {
              window.routeRequests.push(request.route);
              if (!known.test(request.route)) throw new Error('Invalid desktop route');
              return false;
            },
          },
        },
      };
    },
    { kind, profile: PROFILE, project: PROJECT },
  );
  return { context, page, errors };
}

const path = (page) => new URL(page.url()).pathname;
const hook = (page) =>
  page.waitForFunction(
    () =>
      typeof window.__previewConversation === 'function' &&
      typeof window.__previewPush === 'function',
  );
const view = (page) => page.locator('[data-conversation-view]');
const archive = (page) => page.locator('[data-archive-page]');
const conversation = async (page, cursor) => {
  await page.evaluate(
    (c) =>
      c
        ? window.__previewConversation('claude-code', 'preview-conversation', c)
        : window.__previewConversation('claude-code', 'preview-conversation'),
    cursor ?? null,
  );
  await view(page).waitFor();
};
const push = (page, route) => page.evaluate((r) => window.__previewPush(r), route);
const waitPath = (page, expected) =>
  page.waitForFunction((p) => window.location.pathname === p, expected);
const inView = (page, selector) =>
  page.evaluate((query) => {
    const element = document.querySelector(query);
    const scroller = document.querySelector('[data-chat-pane="conversation"]');
    if (!element || !scroller) return false;
    const box = element.getBoundingClientRect();
    const frame = scroller.getBoundingClientRect();
    return box.bottom > frame.top && box.top < frame.bottom;
  }, selector);
/** Nothing renderer-only was asked of the shell, and no toast shows. */
async function quiet(page, when) {
  const asked = await page.evaluate(() => window.routeRequests);
  assert.ok(
    asked.every((route) => !route.startsWith('/conversation') && !route.startsWith('/archive')),
    `${when}: the shell was asked for a renderer-only route: ${JSON.stringify(asked)}`,
  );
  assert.equal(await page.locator('[data-sonner-toast]').count(), 0, `${when}: a toast showed`);
}
async function workspace(page) {
  await page.locator('[data-pane-tab]').first().waitFor();
}
async function done(context, errors, name) {
  assert.deepEqual(errors, [], `${name}: no page errors`);
  await context.close();
  console.log(`Renderer routes: ${name} passed`);
}

try {
  // The host window: a pushed conversation opens; Back, Forward and a reload ask nothing for it.
  {
    const { context, page, errors } = await open('host');
    await page.goto(new URL('/', base).href);
    await closeReleaseNotes(page);
    await hook(page);
    await conversation(page);
    await quiet(page, 'host push');
    await page.goBack();
    await page.waitForFunction(() => !window.location.pathname.startsWith('/conversation'));
    await page.goForward();
    await view(page).waitFor();
    assert.equal(path(page), CONVERSATION);
    await quiet(page, 'host back and forward');
    await page.reload();
    await view(page).waitFor();
    assert.equal(path(page), CONVERSATION, 'a reload keeps the conversation in the host window');
    await quiet(page, 'host reload');
    // A reveal, then a reload: the window stays, at the newest message, with no highlight.
    await hook(page);
    await conversation(page, 'l50');
    await page.locator('[data-chat-revealed][data-chat-item="q19"]').waitFor({ state: 'attached' });
    await page.reload();
    await page.locator('[data-chat-item="a105"]').waitFor();
    assert.equal(path(page), CONVERSATION);
    await page.waitForTimeout(400);
    assert.ok(await inView(page, '[data-chat-item="a105"]'), 'the newest message is in view');
    assert.equal(await page.locator('[data-chat-revealed]').count(), 0, 'nothing highlighted');
    await quiet(page, 'host reveal reload');
    if (shots) await page.screenshot({ path: join(shots, 'window-renderer-routes-host.png') });
    await done(context, errors, 'host window');
  }

  // A project window: the archive and a conversation open in it; Back and Forward ask nothing;
  // the view's Back lands where it came from; a reload returns the window to its project.
  {
    const { context, page, errors } = await open('project');
    await page.goto(new URL(`/project/${PROJECT}`, base).href);
    await closeReleaseNotes(page);
    await workspace(page);
    await hook(page);
    await push(page, '/archive');
    await archive(page).waitFor();
    assert.equal(path(page), '/archive', 'a pushed archive route opens in the project window');
    await conversation(page);
    await page.goBack();
    await archive(page).waitFor();
    await page.goForward();
    await view(page).waitFor();
    await quiet(page, 'project back and forward');
    await page.locator('[data-conversation-back]').click();
    await archive(page).waitFor();
    assert.equal(path(page), '/archive', "the view's Back lands on the archive");
    await push(page, `/project/${PROJECT}`);
    await workspace(page);
    await conversation(page);
    await page.locator('[data-conversation-back]').click();
    await waitPath(page, `/project/${PROJECT}`);
    await workspace(page);
    await quiet(page, 'project view back');
    await conversation(page);
    await page.reload();
    await waitPath(page, `/project/${PROJECT}`);
    await workspace(page);
    await quiet(page, 'project conversation reload');
    await hook(page);
    await push(page, '/archive');
    await archive(page).waitFor();
    await page.reload();
    await waitPath(page, `/project/${PROJECT}`);
    await workspace(page);
    await quiet(page, 'project archive reload');
    if (shots) await page.screenshot({ path: join(shots, 'window-renderer-routes-project.png') });
    await done(context, errors, 'project window');
  }

  // A pane window: a pushed conversation opens, and a reload returns it to its project.
  {
    const { context, page, errors } = await open('pane');
    await page.goto(new URL(`/project/${PROJECT}`, base).href);
    await closeReleaseNotes(page);
    await hook(page);
    await conversation(page);
    assert.equal(path(page), CONVERSATION);
    await page.reload();
    await waitPath(page, `/project/${PROJECT}`);
    await quiet(page, 'pane reload');
    await done(context, errors, 'pane window');
  }
} finally {
  await browser.close();
}
console.log('Renderer routes: all passed');
