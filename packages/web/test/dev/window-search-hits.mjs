/* global window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';

// Search hits in a desktop project window (memory and history M11b): the palette's "Search past
// chats", opened by its hotkey because a project window has no top bar, opens a conversation hit
// and an archive hit in that window. Neither is sent to the shell and no toast shows. The desktop
// bridge is the synthetic stub of window-renderer-routes.mjs, whose route call refuses every path
// the shell's schema refuses. Headless Chromium against the UI-only preview, no Electron, no
// daemon.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const PROJECT = '0000000002';
const PROFILE = '0000000001';
const CONVERSATION = '/conversation/claude-code/preview-conversation';
const LONG_ARCHIVE = '00000000-0000-4000-8000-000000000001';

const browser = await chromium.launch({ headless: true });

async function open() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.addInitScript(
    ({ profile, project }) => {
      window.routeRequests = [];
      const known =
        /^\/(?:project\/[0-9a-f]{10}(?:\/session\/[0-9a-f-]{36})?|settings(?:\/[a-z-]+)?)?$/;
      const identity = { id: 'project-1', kind: 'project', profileId: profile, projectId: project };
      window.puddleDesktop = {
        raiseWindow() {},
        updateReady: async () => null,
        onUpdateReady: () => () => {},
        isFullScreen: async () => false,
        windows: {
          version: 1,
          context: async () => ({ identity, hostId: 'host' }),
          // The window's working set, kept as the shell keeps it, seeded with the sample README.
          read: async () => {
            const saved = JSON.parse(window.sessionStorage.getItem('window-state') ?? 'null');
            if (saved) return saved;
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
            const snapshot = {
              ...state.ui_state,
              layout_mode: 'project',
              project_layouts: {
                [project]: { layout_tree: leaf, active_session: null, layout_ref: null },
              },
              explorer_pin: sessions[0].id,
              layout_tree: null,
            };
            const seeded = { revision: 1, content: { snapshot, buffers: [], views: {} } };
            window.sessionStorage.setItem('window-state', JSON.stringify(seeded));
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
    { profile: PROFILE, project: PROJECT },
  );
  return { context, page, errors };
}

const input = (page) => page.locator('[cmdk-input]');
const workspace = (page) => page.locator('[data-pane-tab]').first().waitFor();
/** Nothing renderer-only was asked of the shell, and no toast shows. */
async function quiet(page, when) {
  const asked = await page.evaluate(() => window.routeRequests);
  assert.ok(
    asked.every((route) => !route.startsWith('/conversation') && !route.startsWith('/archive')),
    `${when}: the shell was asked for a renderer-only route: ${JSON.stringify(asked)}`,
  );
  assert.equal(await page.locator('[data-sonner-toast]').count(), 0, `${when}: a toast showed`);
}
/** Opens the palette by its hotkey, chooses "Search past chats" and searches every kind. */
async function search(page) {
  await page.keyboard.press('Meta+KeyK');
  await input(page).waitFor();
  await page.getByRole('option', { name: 'Search past chats', exact: true }).click();
  await page.locator('[data-palette-search]').waitFor();
  await input(page).fill('sample');
  await page.locator('[data-history-hit]').first().waitFor();
}

try {
  const { context, page, errors } = await open();
  await page.goto(new URL(`/project/${PROJECT}`, base).href);
  await closeReleaseNotes(page);
  await workspace(page);

  // A conversation hit opens in this window.
  await search(page);
  await page.locator('[data-history-hit]').filter({ hasText: 'Sample question 20' }).click();
  await page.locator('[data-conversation-view]').waitFor();
  assert.equal(new URL(page.url()).pathname, CONVERSATION);
  await page.locator('[data-chat-revealed][data-chat-item="q19"]').waitFor({ state: 'attached' });
  await quiet(page, 'conversation hit');
  if (shots) await page.screenshot({ path: join(shots, 'window-search-hits-conversation.png') });

  // Back to the workspace, then an archive hit opens in this window too.
  for (let i = 0; i < 5 && new URL(page.url()).pathname !== `/project/${PROJECT}`; i++)
    await page.goBack();
  assert.equal(new URL(page.url()).pathname, `/project/${PROJECT}`);
  await workspace(page);
  await search(page);
  await page.locator('[data-history-hit]').filter({ hasText: 'Answer 4200' }).click();
  await page.locator('[data-archive-message="4200"][data-chat-revealed]').waitFor();
  assert.equal(new URL(page.url()).pathname, `/archive/${LONG_ARCHIVE}`);
  await quiet(page, 'archive hit');
  if (shots) await page.screenshot({ path: join(shots, 'window-search-hits-archive.png') });

  assert.deepEqual(errors, []);
  await context.close();
  console.log('Search hits: a conversation and an archive hit open in the project window');
} finally {
  await browser.close();
}
