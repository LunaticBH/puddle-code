/* global window */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';

// A desktop host window reloaded on the Claude app archive stays there (memory and history
// M7). The shell's route schema does not know /archive, so the renderer must not ask it: a
// refused route used to raise an error toast and drop the window back to the dashboard. The
// desktop bridge here is a synthetic stub in headless Chromium against the UI-only preview,
// whose route call refuses every path the shell's schema refuses. No Electron, no daemon.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const shots = process.env.SCREENSHOT_DIR;
const chat = '00000000-0000-4000-8000-000000000003';

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    window.routeRequests = [];
    const known =
      /^\/(?:project\/[0-9a-f]{10}(?:\/session\/[0-9a-f-]{36})?|settings(?:\/[a-z-]+)?)?$/;
    window.puddleDesktop = {
      raiseWindow() {},
      updateReady: async () => null,
      onUpdateReady: () => () => {},
      isFullScreen: async () => false,
      windows: {
        version: 1,
        context: async () => ({ identity: { id: 'host-1', kind: 'host' }, hostId: 'host' }),
        // The window's working set, kept across the reload as the shell keeps it.
        read: async () => JSON.parse(window.sessionStorage.getItem('window-state') ?? 'null'),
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
  });

  for (const path of ['archive', `archive/${chat}`]) {
    await page.goto(new URL(path, base).href);
    // The note opens on the context's first load only, then counts as seen.
    if (path === 'archive') await closeReleaseNotes(page);
    const marker = path === 'archive' ? '[data-archive-page]' : `[data-archive-chat="${chat}"]`;
    const check = async (when) => {
      await page
        .locator(marker)
        .waitFor()
        .catch(async (error) => {
          if (shots) await page.screenshot({ path: join(shots, `window-archive-${when}.png`) });
          throw error;
        });
      assert.equal(new URL(page.url()).pathname, `/${path}`, `${when}: the window left /${path}`);
      assert.equal(await page.locator('[data-sonner-toast]').count(), 0, `${when}: a toast showed`);
      const asked = await page.evaluate(() => window.routeRequests);
      assert.ok(
        asked.every((route) => !route.startsWith('/archive')),
        `${when}: the shell was asked for an archive route`,
      );
    };
    await check(`open-${path.replace('/', '-')}`);
    await page.reload();
    await check(`reload-${path.replace('/', '-')}`);
  }
  if (shots) await page.screenshot({ path: join(shots, 'window-archive-reload.png') });
  assert.deepEqual(errors, []);
  console.log('Desktop archive reload: passed');
} finally {
  await browser.close();
}
