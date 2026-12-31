/* global window, document, Element */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
    console.error(error.stack);
  });
  await page.addInitScript(() => {
    window.contentFades = [];
    window.tabEntries = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (
        this.parentElement?.hasAttribute('data-content-motion') ||
        this.hasAttribute('data-motion-snapshot')
      )
        window.contentFades.push(frames);
      return animate.call(this, frames, options);
    };
    document.addEventListener('animationstart', (event) => {
      if (event.target.hasAttribute('data-pane-tab')) window.tabEntries.push(event.animationName);
    });
  });
  await page.goto(
    new URL('/test/dev/workspace-fixture.html', process.env.PREVIEW_URL ?? 'http://localhost:5174/')
      .href,
  );
  await page.waitForSelector('.monaco-editor');
  assert.equal(
    await page.evaluate(() => window.workspaceFixture.state().layout_mode),
    'profile',
    'conversion waits for full project catalogue',
  );
  await page.evaluate(() => window.workspaceFixture.releaseProjects());
  await page.waitForFunction(() => window.workspaceFixture.state().layout_mode === 'project');
  const initial = await page.evaluate(() => window.workspaceFixture.state());
  assert.equal(Object.keys(initial.project_layouts).length, 2);
  await page.evaluate(async () => {
    const { monaco } = await import('/src/features/editor/monaco/monaco-setup.ts');
    const model = monaco.editor.getModels().find((m) => m.uri.path.endsWith('README.md'));
    model.setValue('Synthetic dirty text preserved across projects');
    window.workspaceFixture.save();
    window.workspaceFixture.visit(
      window.workspaceFixture.first,
      window.workspaceFixture.sessions[0],
    );
  });
  await page.waitForSelector('[data-notification-session="00000000-0000-4000-8000-000000000001"]');
  await page.evaluate(() => {
    window.firstTerminal = document.querySelector(
      '[data-notification-session="00000000-0000-4000-8000-000000000001"]',
    );
    window.workspaceFixture.visit(
      window.workspaceFixture.second,
      window.workspaceFixture.sessions[1],
    );
  });
  await page.waitForSelector('[data-notification-session="00000000-0000-4000-8000-000000000002"]');
  assert.equal(
    await page.evaluate(() => window.firstTerminal.isConnected),
    true,
    'parked terminal remains mounted',
  );
  await page.evaluate(() =>
    window.workspaceFixture.visit(
      window.workspaceFixture.first,
      window.workspaceFixture.sessions[0],
    ),
  );
  await page.waitForSelector('[data-notification-session="00000000-0000-4000-8000-000000000001"]');
  assert.equal(
    await page.evaluate(
      () =>
        document.querySelector(
          '[data-notification-session="00000000-0000-4000-8000-000000000001"]',
        ) === window.firstTerminal,
    ),
    true,
  );
  await page
    .locator('[data-pane-drag-handle] [aria-roledescription="draggable"]')
    .filter({ hasText: 'README.md' })
    // The floating action tray covers the centre of a short tab on hover.
    .click({ position: { x: 10, y: 2 } });
  await page.waitForSelector('.monaco-editor');
  assert.equal(
    await page.evaluate(async () => {
      const { monaco } = await import('/src/features/editor/monaco/monaco-setup.ts');
      return monaco.editor
        .getModels()
        .find((m) => m.uri.path.endsWith('README.md'))
        .getValue();
    }),
    'Synthetic dirty text preserved across projects',
  );
  await page.evaluate(() => window.workspaceFixture.projectMode(false));
  await page.waitForFunction(() => window.workspaceFixture.state().layout_mode === 'profile');
  assert.equal(await page.evaluate(() => window.firstTerminal.isConnected), true);
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    window.contentFades = [];
    window.tabEntries = [];
  });
  assert.equal(await page.locator('[data-workspace-pane]').count(), 2);
  const tabs = page.locator('[data-pane-tab]');
  const tabCount = await tabs.count();
  assert.equal(tabCount, 3);
  // Alternate existing editor/terminal tabs and panes belonging to different
  // projects. Neither content nor the surrounding workspace should cross-fade.
  for (let round = 0; round < 2; round++) {
    for (let index = 0; index < tabCount; index++) {
      await tabs.nth(index).click({ position: { x: 10, y: 2 } });
      await page.waitForTimeout(50);
    }
  }
  assert.deepEqual(await page.evaluate(() => window.contentFades), []);
  assert.deepEqual(await page.evaluate(() => window.tabEntries), []);
  assert.equal(await page.locator('[data-motion-snapshot]').count(), 0);
  assert.equal(await page.evaluate(() => window.workspaceFixture.load()), true);
  await page.waitForFunction(() => window.workspaceFixture.state().layout_mode === 'project');
  assert.equal(await page.evaluate(() => window.workspaceFixture.bridge().scope), 'project');
  const restored = await page.evaluate(() => window.workspaceFixture.state());
  assert.ok(
    restored.project_layouts['0000000003'].layout_tree,
    'loading one project preserves another project slice',
  );
  assert.equal(await page.evaluate(() => window.firstTerminal.isConnected), true);
  await page.evaluate(async () => {
    const { updateClientSettings } = await import('/src/lib/settings/client-settings.ts');
    updateClientSettings({ showAllProjectSessions: false, reduceMotion: false });
    window.workspaceFixture.visit(
      window.workspaceFixture.first,
      window.workspaceFixture.sessions[0],
    );
  });
  const fixture = await page.evaluate(() => ({
    first: window.workspaceFixture.first,
    second: window.workspaceFixture.second,
  }));
  const projectGroup = (id) => page.locator(`[data-session-project="${id}"]`);
  const openSessions = async () => {
    const tool = page.getByRole('button', { name: 'Show sessions', exact: true });
    if ((await tool.getAttribute('aria-pressed')) === 'false') await tool.click();
  };
  for (let mode = 0; mode < 2; mode++) {
    if (mode === 0) await openSessions();
    else await page.setViewportSize({ width: 760, height: 900 });
    await projectGroup(fixture.first).waitFor();
    assert.equal(await projectGroup(fixture.second).count(), 0);
    await page.evaluate(() =>
      window.workspaceFixture.visit(
        window.workspaceFixture.second,
        window.workspaceFixture.sessions[1],
      ),
    );
    if (mode === 0) await openSessions();
    await projectGroup(fixture.second).waitFor();
    assert.equal(await projectGroup(fixture.first).count(), 0);
    await page.evaluate(() =>
      window.workspaceFixture.visit(
        window.workspaceFixture.first,
        window.workspaceFixture.sessions[0],
      ),
    );
    if (mode === 0) await openSessions();
    await projectGroup(fixture.first).waitFor();
  }
  await page.evaluate(async () => {
    const { updateClientSettings } = await import('/src/lib/settings/client-settings.ts');
    updateClientSettings({ showAllProjectSessions: true });
  });
  await projectGroup(fixture.first).waitFor();
  await projectGroup(fixture.second).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'Real workspace preserves terminal portals and dirty buffers through project visits, delayed catalogue, mode conversion and saved-layout loading.',
  );
} finally {
  await browser.close();
}
