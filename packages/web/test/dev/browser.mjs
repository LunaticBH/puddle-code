/* global document, getComputedStyle -- evaluated in the isolated browser */
// Run with the daemon-free preview server already listening on localhost:5174.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('BROWSER ERROR', e.message);
  });

  await page.goto(process.env.PREVIEW_URL ?? 'http://localhost:5174/');
  await closeReleaseNotes(page);
  await page.getByRole('group', { name: 'Workspace controls' }).waitFor();
  await page.waitForFunction(() => document.title === 'puddle — UI preview · sample data');
  const actionTray = page.getByRole('group', { name: 'Workspace controls' });
  await actionTray.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const preset = page.getByRole('combobox', { name: 'Theme', exact: true });
  const colourMode = page.getByRole('combobox', { name: 'Colour mode', exact: true });
  const appearanceControls = page.getByRole('dialog', { name: 'Settings' }).getByRole('combobox');
  for (const [index, name] of [
    'Density',
    'Cursor style',
    'Theme',
    'Colour mode',
    'UI font',
  ].entries())
    await expect(appearanceControls.nth(index)).toHaveAccessibleName(name);
  const root = page.locator('html');
  await expect(preset).toHaveText('Puddle 6');
  await expect(page.getByRole('combobox', { name: 'UI font', exact: true })).toHaveText('Verdana');
  await expect(page.getByRole('spinbutton', { name: 'UI font size' })).toHaveValue('15');
  await expect(page.getByRole('combobox', { name: 'Terminal font', exact: true })).toHaveText(
    'JetBrains Mono',
  );
  await expect(page.getByRole('spinbutton', { name: 'Terminal font size' })).toHaveValue('14');
  await expect(page.getByRole('combobox', { name: 'Editor font', exact: true })).toHaveText(
    'JetBrains Mono',
  );
  await expect(page.getByRole('spinbutton', { name: 'Editor font size' })).toHaveValue('14');
  await colourMode.click();
  await page.getByRole('option', { name: 'Dark', exact: true }).click();
  await preset.click();
  await page.getByRole('option', { name: 'Puddle 4', exact: true }).click();
  await expect(root).toHaveAttribute('data-appearance-preset', 'puddle-4');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('combobox', { name: 'UI font', exact: true })).toHaveText(
    'Ubuntu Sans',
  );
  await expect(page.getByRole('spinbutton', { name: 'UI font size' })).toHaveValue('16');
  await expect(page.getByRole('combobox', { name: 'Terminal font', exact: true })).toHaveText(
    'Ubuntu Sans Mono',
  );
  await expect(page.getByRole('spinbutton', { name: 'Terminal font size' })).toHaveValue('13');
  const presetHeader = page.locator('.workspace-header');
  await expect(presetHeader).toHaveCSS('outline-width', '1px');
  await expect(presetHeader).toHaveCSS('backdrop-filter', 'blur(4px)');
  const presetRail = page.locator('.canvas-tool-selectors');
  await expect(presetRail).toHaveCSS('outline-style', 'solid');
  await expect(presetRail).toHaveCSS('backdrop-filter', 'blur(4px)');
  await expect(page.locator('.session-status-bar')).toBeVisible();
  const translucency = page.getByRole('switch', { name: 'Translucent panels', exact: true });
  await translucency.click();
  await expect(presetHeader).toHaveCSS('backdrop-filter', 'none');
  await expect(presetRail).toHaveCSS('backdrop-filter', 'none');
  await expect(presetRail).toHaveCSS('outline-style', 'solid');
  await translucency.click();
  await preset.click();
  await page.getByRole('option', { name: 'Puddle 6', exact: true }).click();
  await expect(root).toHaveAttribute('data-appearance-preset', 'puddle-6');
  await expect(presetHeader).toHaveCSS('outline-style', 'none');
  await colourMode.click();
  await page.getByRole('option', { name: 'System', exact: true }).click();
  const statusSwitch = page.getByRole('switch', { name: 'Session status bar', exact: true });
  const projectScope = page.getByRole('switch', { name: 'All projects in the session list' });
  await expect(statusSwitch).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Session status bar position' })).toHaveText(
    'Left',
  );
  await expect(projectScope).not.toBeChecked();
  await statusSwitch.click();
  await projectScope.click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close' })
    .click();
  assert.equal(
    await actionTray.evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgba(0, 0, 0, 0)',
  );
  assert.equal(
    await actionTray
      .locator('button')
      .nth(1)
      .evaluate((el) => getComputedStyle(el, '::before').content),
    'none',
  );
  const tools = page.getByRole('navigation', { name: 'Canvas tools' });
  assert.equal((await tools.innerText()).trim(), '');
  assert.equal(await tools.getByRole('button', { name: 'Focus editor' }).count(), 0);
  const filesTool = tools.getByRole('button', { name: 'Show files' });
  await filesTool.hover();
  await page.getByRole('tooltip', { name: 'Files' }).waitFor();
  const sessions = page.getByRole('region', { name: 'Sessions tool' });
  if (!(await sessions.isVisible()))
    await tools.getByRole('button', { name: 'Show sessions' }).click();
  await page.waitForFunction(
    () => !document.documentElement.classList.contains('sidebar-transition'),
  );
  const sessionTool = tools.getByRole('button', { name: 'Show sessions' });
  const createActions = tools.getByRole('group', { name: 'Create sessions' });
  for (const expanded of [true, false]) {
    if (!expanded) await sessionTool.click();
    for (const name of ['New agent', 'New terminal']) {
      const button = createActions.getByRole('button', { name, exact: true });
      assert.equal(await button.getAttribute('aria-pressed'), null);
      await button.click();
      const dialog = page.getByRole('dialog', { name, exact: true });
      await dialog.waitFor();
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      assert.equal(await sessionTool.getAttribute('aria-pressed'), String(expanded));
    }
  }
  await sessionTool.click();
  const filter = sessions.getByRole('searchbox', { name: 'Search displayed sessions' });
  await expect(filter).toBeVisible();
  await expect(sessions.locator('.workspace-panel').getByRole('searchbox')).toHaveCount(1);
  await sessionTool.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Search sessions' }).click();
  await expect(filter).toBeFocused();
  await filter.fill('Review the layout');
  assert.equal(await sessions.getByText('Explore the interface', { exact: true }).count(), 0);
  await filter.press('Escape');
  await sessions.getByText('Explore the interface', { exact: true }).waitFor();
  const editor = page.locator('[data-sidebar-main]');
  const [railBounds, editorBounds, toolBounds] = await Promise.all(
    [tools, editor, sessions].map((part) => part.boundingBox()),
  );
  const actionBounds = await createActions.boundingBox();
  assert.ok(Math.abs(actionBounds.y + actionBounds.height - railBounds.y - railBounds.height) <= 3);
  assert.ok(railBounds.x + railBounds.width <= toolBounds.x + 1);
  assert.ok(toolBounds.x + toolBounds.width <= editorBounds.x + 1);
  assert.equal(
    await tools.evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgba(0, 0, 0, 0)',
  );
  // Add a second project to the preview cache to distinguish the clicked project
  // from the current route. Include an archived session in the current project.
  await page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queries/client.ts');
    const { project, sessions } = await import('/src/dev/preview/data.ts');
    queryClient.setQueriesData({ queryKey: ['projects', project.profile_id] }, () => [
      project,
      { ...project, id: '0000000003', name: 'Second project' },
    ]);
    queryClient.setQueryData(
      ['sessions', 'all'],
      [
        ...sessions,
        {
          ...sessions[0],
          id: '00000000-0000-4000-8000-000000000004',
          title: 'Review a long session title across the icon and warning columns in the sidebar',
          branch: 'session-search-branch',
          kind: 'agent',
          agent_type: 'codex',
          account_id: 42,
          native_sync: 'fallback',
          status: 'waiting_input',
        },
      ],
    );
    queryClient.setQueryData(
      ['accounts', project.profile_id],
      [{ id: 42, label: 'Research account', agent_type: 'codex' }],
    );
    queryClient.setQueryData(['project', project.id], {
      project,
      sessions: [
        ...sessions,
        {
          ...sessions[0],
          id: '00000000-0000-4000-8000-000000000003',
          status: 'archived',
          title: 'Archived test session',
        },
      ],
    });
  });
  const longTitle = sessions.getByText(/^Review a long session title/);
  for (const query of ['codex', 'RESEARCH ACCOUNT', 'session-search-branch', 'puddle codex']) {
    await filter.fill(query);
    await expect(longTitle).toBeVisible();
    await expect(sessions.getByText('Explore the interface', { exact: true })).toHaveCount(0);
  }
  await sessions.getByRole('button', { name: 'Clear session search' }).click();
  assert.ok(
    await sessions.locator('.workspace-panel').evaluateAll((panels) =>
      panels.every((panel) => {
        const { paddingTop, paddingRight, paddingBottom, paddingLeft } = getComputedStyle(panel);
        return (
          paddingTop === paddingRight &&
          paddingRight === paddingBottom &&
          paddingBottom === paddingLeft
        );
      }),
    ),
  );
  const resting = await longTitle.evaluate((label) => {
    const row = label.closest('[data-session-hover]');
    const clip = label.parentElement.getBoundingClientRect();
    return {
      titleLeft: label.getBoundingClientRect().left,
      glyphLeft: row.parentElement.querySelector('.status-glyph').getBoundingClientRect().left,
      warningRight: row.querySelector('.lucide-triangle-alert').getBoundingClientRect().right,
      clipLeft: clip.left,
      clipRight: clip.right,
      labelWidth: label.scrollWidth,
      textOverflow: getComputedStyle(label).overflowX,
    };
  });
  assert.equal(resting.textOverflow, 'visible');
  assert.ok(resting.titleLeft > resting.glyphLeft);
  const timestamp = sessions
    .locator('[data-session-hover]')
    .filter({ hasText: 'Review a long session title' })
    .locator('time');
  assert.match(await timestamp.innerText(), /\d+d ago/);
  const timeBounds = await timestamp.boundingBox();
  assert.ok(Math.abs(timeBounds.x + timeBounds.width - resting.clipRight) <= 1);
  assert.ok(resting.clipLeft <= resting.glyphLeft);
  assert.ok(resting.clipRight >= resting.warningRight);
  await longTitle.hover();
  await expect
    .poll(async () => (await longTitle.boundingBox()).x + resting.labelWidth)
    .toBeLessThanOrEqual(resting.clipRight + 1);
  assert.ok((await longTitle.boundingBox()).x < resting.glyphLeft);
  const attention = sessions.getByRole('region', { name: 'Attention' });
  await attention.getByText(/^Review a long session title/).waitFor();
  const attentionToggle = attention.getByRole('button', { name: 'Attention 1' });
  await attentionToggle.click();
  assert.equal(await attentionToggle.getAttribute('aria-expanded'), 'false');
  await attentionToggle.click();
  await attention.getByText(/^Review a long session title/).waitFor();

  await actionTray.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('switch', { name: 'Session activity groups' }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close' })
    .click();
  await attention.waitFor({ state: 'detached' });
  const selectionIcon = sessions.getByRole('button', {
    name: /^Select sessions starting with Review a long session/,
  });
  await page.mouse.move(0, 0);
  assert.equal(
    await selectionIcon.evaluate((icon) => getComputedStyle(icon).backdropFilter),
    'blur(3px)',
  );
  await selectionIcon.click();
  const selectionControls = sessions.getByRole('group', { name: 'Session selection' });
  const checkbox = sessions.getByRole('checkbox', { name: /^Select Review a long session/ });
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeFocused();
  await expect(sessions.getByRole('checkbox', { checked: true })).toHaveCount(1);
  await checkbox.press('Space');
  await expect(checkbox).not.toBeChecked();
  await selectionControls.getByRole('button', { name: 'Select all', exact: true }).click();
  await expect(sessions.getByRole('checkbox', { checked: true })).toHaveCount(3);
  await checkbox.click({ button: 'right' });
  const batch = page.locator('[role="menu"][data-state="open"]');
  await batch
    .getByText('In-agent conversation switches are not synchronised', { exact: true })
    .waitFor();
  await batch.getByRole('menuitem', { name: /Archive all/ }).waitFor();
  await batch.getByRole('menuitem', { name: /Stop running sessions/ }).waitFor();
  await batch.getByRole('menuitem', { name: /Resume stopped sessions/ }).waitFor();
  await page.keyboard.press('Escape');
  await selectionControls.getByRole('button', { name: 'Select none', exact: true }).click();
  await expect(sessions.getByRole('checkbox')).toHaveCount(0);
  await expect(selectionIcon).toBeVisible();
  const collapsePuddle = sessions.getByRole('button', {
    name: 'Collapse puddle sessions',
    exact: true,
  });
  await collapsePuddle.click();
  assert.equal(
    await sessions.getByRole('link', { name: /Review a long session title/ }).count(),
    0,
  );
  await sessions.getByRole('button', { name: 'Expand puddle sessions', exact: true }).click();
  await sessions.getByRole('link', { name: /Review a long session title/ }).waitFor();
  const switcher = page.getByRole('button', { name: /Switch project, current project/ });
  const projectMenu = async () => {
    await switcher.click();
    await page
      .getByRole('menuitem', { name: 'Second project', exact: true })
      .click({ button: 'right' });
  };
  await projectMenu();
  for (const name of [
    'New agent',
    'New terminal',
    'Change project name',
    'Change project colour',
    'Open project in new window',
  ]) {
    await page.getByRole('menuitem', { name, exact: true }).waitFor();
  }
  await page.getByRole('menuitem', { name: 'New terminal', exact: true }).click();
  const newTerminal = page.getByRole('dialog', { name: 'New terminal' });
  await newTerminal.getByText('Second project', { exact: true }).waitFor();
  await newTerminal.getByRole('button', { name: 'Close', exact: true }).click();
  await projectMenu();
  await page.getByRole('menuitem', { name: 'Change project name' }).click();
  const rename = page.getByRole('dialog', { name: 'Change project name' });
  assert.equal(await rename.getByRole('textbox').inputValue(), 'Second project');
  await rename.getByRole('button', { name: 'Close' }).click();
  await projectMenu();
  await page.getByRole('menuitem', { name: 'Change project colour' }).click();
  const colour = page.getByRole('dialog', { name: 'Project colour' });
  await colour.getByText('Second project', { exact: true }).waitFor();
  await colour.getByRole('button', { name: 'Close' }).click();
  await projectMenu();
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('menuitem', { name: 'Open project in new window' }).click(),
  ]);
  await popup.waitForURL('**/project/0000000003');
  await popup.close();
  const archive = sessions.locator('[data-session-archive-island]');
  await archive.getByRole('button', { name: /Archived/ }).click();
  await archive.getByText('puddle', { exact: true }).waitFor();
  assert.equal(
    await archive
      .locator('[data-session-project]')
      .evaluate((el) => getComputedStyle(el).borderTopWidth),
    '0px',
  );
  await actionTray.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('switch', { name: 'All projects in the session list' }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close' })
    .click();
  await sessions.getByRole('link', { name: 'puddle', exact: true }).waitFor({ state: 'detached' });
  assert.equal(await archive.getByText('puddle', { exact: true }).count(), 0);
  await archive.getByText('Archived test session', { exact: true }).waitFor();
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    const backdrop = page.locator('[data-workspace-chrome]');
    assert.match(
      await backdrop.evaluate((el) => getComputedStyle(el).backgroundImage),
      /^radial-gradient\(/,
    );
    const surface = await sessions.locator('.canvas-tool-body').evaluate((el) => {
      const frame = el.closest('.canvas-tool');
      const list = el.querySelector('.workspace-panel');
      const archive = el.querySelector('[data-session-archive-island]');
      return {
        listFill: getComputedStyle(list).backgroundColor,
        listBorder: getComputedStyle(list).borderTop,
        listBlur: getComputedStyle(list, '::before').backdropFilter,
        archiveInList: list.contains(archive),
        frame: getComputedStyle(frame).backgroundColor,
        outline: getComputedStyle(frame).outlineStyle,
      };
    });
    assert.equal(surface.frame, 'rgba(0, 0, 0, 0)');
    assert.notEqual(surface.listFill, surface.frame);
    assert.ok(surface.archiveInList);
    assert.equal(surface.listBlur, 'blur(4px)');
    assert.match(surface.listBorder, /^1px solid/);
    assert.equal(surface.outline, 'none');
    assert.equal(
      await page.locator('.host-header').evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgba(0, 0, 0, 0)',
    );
  }
  await actionTray.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  assert.equal(await page.title(), 'Settings — UI preview · sample data');
  const header = page.locator('.workspace-header');
  const densityRail = page.locator('.canvas-tools');
  const compactHeader = await header.boundingBox();
  const compactRail = await densityRail.boundingBox();
  await page.getByRole('combobox').filter({ hasText: 'Compact' }).click();
  await page.getByRole('option', { name: 'Comfortable', exact: true }).click();
  assert.ok((await header.boundingBox()).height > compactHeader.height);
  assert.ok((await densityRail.boundingBox()).width > compactRail.width);
  await page.getByRole('combobox').filter({ hasText: 'Comfortable' }).click();
  await page.getByRole('option', { name: 'Compact', exact: true }).click();
  await page.getByRole('combobox', { name: 'Sidebar position' }).click();
  await page.getByRole('option', { name: 'Right', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close' })
    .click();
  const [rightRail, rightTool, leftEditor] = await Promise.all(
    [tools, sessions, editor].map((part) => part.boundingBox()),
  );
  assert.ok(leftEditor.x + leftEditor.width <= rightTool.x + 1);
  assert.ok(rightTool.x + rightTool.width <= rightRail.x + 1);
  await tools.getByRole('button', { name: 'Show sessions' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move sidebar to bottom' }).click();
  const lower = await sessions.boundingBox();
  const upper = await editor.boundingBox();
  assert.ok(upper.y + upper.height <= lower.y + 1);
  const bottomRail = await tools.boundingBox();
  assert.ok(lower.y + lower.height <= bottomRail.y + 1);
  const firstTool = await filesTool.boundingBox();
  const lastAction = await createActions.getByRole('button').last().boundingBox();
  assert.ok(Math.abs(firstTool.x - bottomRail.x) <= 2);
  assert.ok(Math.abs(lastAction.x + lastAction.width - bottomRail.x - bottomRail.width) <= 2);
  await sessionTool.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move sidebar to top' }).click();
  const [topRail, topPanel, belowEditor] = await Promise.all(
    [tools, sessions, editor].map((part) => part.boundingBox()),
  );
  assert.ok(topRail.y + topRail.height <= topPanel.y + 1);
  assert.ok(topPanel.y + topPanel.height <= belowEditor.y + 1);

  const openAppearance = async () => {
    await actionTray.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  };
  const closeAppearance = () =>
    page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
  const pick = async (control, choice) => {
    await page.getByRole('combobox', { name: control, exact: true }).click();
    await page.getByRole('option', { name: choice, exact: true }).click();
  };
  await openAppearance();
  await page.getByRole('switch', { name: 'Session status bar', exact: true }).click();
  await page.getByRole('switch', { name: 'Session activity groups' }).click();
  await pick('Session status bar position', 'Top');
  await closeAppearance();
  const status = page.getByRole('group', { name: 'Session status bar', exact: true });
  await status.waitFor();
  assert.equal(await tools.locator('[data-status-slot="middle"]').count(), 1);
  const statusLinks = status.locator('[data-session-status-slot]');
  assert.match(await statusLinks.first().innerText(), /Review a long session title/);
  assert.equal(await status.locator('.session-status-project').count(), 0);
  const terminalShape = status.locator('[data-kind="terminal"].session-status-indicator').first();
  assert.ok(
    parseFloat(await terminalShape.evaluate((el) => getComputedStyle(el).borderRadius)) < 2,
  );
  await statusLinks.first().hover();
  await page.getByRole('tooltip').filter({ hasText: 'Review a long session title' }).waitFor();
  await statusLinks.first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).waitFor();
  await page.keyboard.press('Escape');

  await openAppearance();
  await pick('Sidebar alignment', 'Start');
  await closeAppearance();
  await expect(tools).toHaveAttribute('data-alignment', 'start');
  await expect(tools.locator('[data-status-slot="after"]')).toHaveCount(1);
  const rule = tools.locator('.canvas-tool-rule');
  assert.equal((await rule.boundingBox()).width, 2.5);
  assert.equal(
    await rule.evaluate((el) => getComputedStyle(el).backgroundColor),
    await filesTool.evaluate((el) => getComputedStyle(el).color),
  );
  const startTools = await tools.locator('.canvas-tool-cluster').boundingBox();
  const startStatus = await status.boundingBox();
  assert.ok(
    startStatus.x - startTools.x - startTools.width >= 1.5 * (await filesTool.boundingBox()).width,
  );
  await openAppearance();
  await pick('Sidebar alignment', 'End');
  await closeAppearance();
  await expect(tools).toHaveAttribute('data-alignment', 'end');
  await expect(tools.locator('[data-status-slot="before"]')).toHaveCount(1);
  await openAppearance();
  await pick('Sidebar alignment', 'Centre');
  await closeAppearance();
  await expect(tools).toHaveAttribute('data-alignment', 'centre');
  assert.equal(await tools.getAttribute('data-status-split'), null);
  await page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queries/client.ts');
    const { sessions } = await import('/src/dev/preview/data.ts');
    queryClient.setQueryData(
      ['sessions', 'all'],
      [
        ...sessions,
        ...Array.from({ length: 65 }, (_, i) => ({
          ...sessions[0],
          id: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`,
          title: `Status session ${i + 1}`,
        })),
      ],
    );
  });
  await expect(tools).toHaveAttribute('data-status-split', 'true');
  assert.equal(
    await tools.getByRole('group', { name: 'Session status bar', exact: true }).count(),
    2,
  );
  const overflow = tools.locator('[data-status-slot="after"] .session-status-bar');
  assert.ok(await overflow.evaluate((node) => node.scrollWidth > node.clientWidth));
  assert.ok(await tools.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await page.evaluate(async () => {
    const { queryClient } = await import('/src/lib/queries/client.ts');
    const { sessions } = await import('/src/dev/preview/data.ts');
    queryClient.setQueryData(['sessions', 'all'], sessions);
  });
  await openAppearance();
  await pick('Session status bar position', 'Right');
  await closeAppearance();
  await expect(page.locator('[data-status-position="right"] .session-status-bar')).toBeVisible();
  assert.equal(
    await tools.getByRole('group', { name: 'Session status bar', exact: true }).count(),
    0,
  );
  await openAppearance();
  await page.getByRole('switch', { name: 'Session status bar', exact: true }).click();
  await pick('Sidebar alignment', 'Stretch');
  await closeAppearance();
  await tools.getByRole('button', { name: 'Show sessions' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move sidebar to left' }).click();
  await tools.getByRole('button', { name: 'Show files' }).click();
  await page.locator('[data-path="README.md"]').dblclick();
  await page.waitForSelector('.puddle-hidden-diff-controller', { state: 'attached' });
  const sourceLine = editor.locator('.monaco-editor.focused .view-lines .view-line');
  await editor.locator('.monaco-editor .view-lines .view-line').first().click();
  await sourceLine.first().waitFor();
  const focusLine = editor.locator('.monaco-editor.focused .view-overlays .current-line-exact');
  await expect(focusLine.first()).toHaveCSS('border-top-width', '0px');
  await expect(focusLine.first()).toHaveCSS('box-shadow', 'none');
  const codeEditor = editor.locator('.monaco-editor.focused');
  const nativeInput = codeEditor.locator('.native-edit-context');
  if (await nativeInput.count())
    await expect(nativeInput).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const caret = codeEditor.locator('.cursors-layer');
  await expect(caret).toHaveClass(/\bcursor-solid\b/);
  for (const width of [760, 1440, 760, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForFunction(
      (n) => document.querySelectorAll('.control-tray-vertical').length === n,
      width === 760 ? 2 : 0,
    );
    await page.waitForFunction(
      (count) => document.querySelectorAll('.puddle-hidden-diff-controller').length === count,
      width === 760 ? 0 : 1,
    );
  }
  assert.deepEqual(errors, []);
  console.log('Repeated editor teardown at responsive breakpoints passes.');
  await tools.getByRole('button', { name: 'Show search', exact: true }).click();
  await page.getByPlaceholder('Search files and contents').fill('App');
  await page
    .locator('button[title="packages/web/src/App.tsx"] img[src$="react_ts.svg"]')
    .first()
    .waitFor();
  await tools.getByRole('button', { name: 'Show changes', exact: true }).click();
  await page
    .locator('button[title="packages/web/src/App.tsx"] img[src$="react_ts.svg"]')
    .first()
    .waitFor();
  await tools.getByRole('button', { name: 'Show worktrees', exact: true }).click();
  await page.getByText('clone', { exact: true }).waitFor();
  await tools.getByRole('button', { name: 'Show files', exact: true }).click();
  await page.locator('[data-path="examples"]').click();
  await page.locator('[data-path="examples/preview.ipynb"]').dblclick();
  await page
    .locator('[aria-roledescription="draggable"]')
    .filter({ has: page.locator('img[src$="jupyter.svg"]') })
    .hover();
  await page.getByRole('button', { name: 'Show notebook', exact: true }).click();
  const geometry = await page
    .locator('.canvas-source [data-pane-view]')
    .first()
    .evaluate((body) => {
      const pane = body.closest('[data-workspace-pane]');
      const tab = pane.querySelector('[data-pane-tab]');
      const surface = body.closest('.workspace-surface');
      const bounds = surface.getBoundingClientRect();
      return {
        stripHeight: tab.parentElement.getBoundingClientRect().height,
        paneBorder: getComputedStyle(pane).borderTop,
        sidebarBorder: getComputedStyle(document.querySelector('.canvas-tool')).borderTop,
        divider: getComputedStyle(tab.parentElement).boxShadow,
        inset: body.getBoundingClientRect().left - pane.getBoundingClientRect().left,
        tabGap: body.getBoundingClientRect().top - tab.getBoundingClientRect().bottom,
        radius: parseFloat(getComputedStyle(surface).borderTopLeftRadius),
        squareCorner: surface.contains(document.elementFromPoint(bounds.left + 1, bounds.top + 1)),
      };
    });
  assert.equal(geometry.inset, 1);
  assert.equal(geometry.tabGap, 1.875);
  assert.equal(geometry.stripHeight, 28.125);
  assert.equal(geometry.paneBorder, geometry.sidebarBorder);
  const borderColour = geometry.paneBorder.replace(/^1px solid /, '');
  assert.ok(geometry.divider.includes(borderColour));
  assert.ok(geometry.radius > 0);
  assert.equal(geometry.squareCorner, false);
  await page.getByRole('group', { name: 'Add notebook cells' }).waitFor();
  await page.getByRole('button', { name: 'Add Markdown cell', exact: true }).click();

  await page.locator('[data-path="examples/preview.pdf"]').dblclick();
  const zoomTray = page.getByRole('group', { name: 'PDF zoom' });
  await zoomTray.waitFor();
  const pdfBounds = await page.getByRole('region', { name: 'PDF document' }).boundingBox();
  const trayBounds = await zoomTray.boundingBox();
  assert.ok(
    trayBounds.y >= pdfBounds.y &&
      trayBounds.y + trayBounds.height <= pdfBounds.y + pdfBounds.height &&
      trayBounds.x >= pdfBounds.x &&
      trayBounds.x + trayBounds.width <= pdfBounds.x + pdfBounds.width,
    'PDF zoom tray stays inside the visible document viewport',
  );
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();

  await actionTray.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('switch', { name: 'Project-based layout' }).click();
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('button', { name: 'Close' })
    .click();
  await page.evaluate(async () => {
    const { currentProfileId } = await import('/src/features/profile/profile-store.ts');
    const { queryClient } = await import('/src/lib/queries/client.ts');
    const profile = currentProfileId();
    queryClient.setQueryData(
      ['layouts', profile, 'none'],
      [
        {
          id: 41,
          name: 'Review layout',
          scope: 'profile',
          profile_id: profile,
          project_id: null,
          layout_tree: null,
          active_session: null,
        },
      ],
    );
  });
  await page.waitForFunction(() => document.title === 'Editor — UI preview · sample data');
  await actionTray.getByRole('button', { name: 'Layouts' }).click();
  await page.getByText('Review layout', { exact: true }).click();
  await page.getByRole('button', { name: 'Load', exact: true }).click();
  await page.waitForFunction(() => document.title === 'Review layout — UI preview · sample data');
  await page.getByRole('link', { name: /all projects/i }).click();
  await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor();
  assert.equal(await page.locator('header.host-header').count(), 0);
  await page.getByText('UI preview · sample data', { exact: true }).waitFor();
  await page.waitForFunction(() => document.title === 'Home — UI preview · sample data');
  const homeCard = page.locator('.desk-folders a').first();
  assert.equal(
    await homeCard.evaluate((card) => getComputedStyle(card).backdropFilter),
    'blur(6px)',
  );
  const homeControls = page.getByRole('group', { name: 'Project actions' });
  await homeControls.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  assert.equal(await page.title(), 'Settings — UI preview · sample data');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  assert.equal(await page.title(), 'Home — UI preview · sample data');
  await homeControls.locator('.profile-trigger').click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('button', { name: 'Switch profile' }).click();
  await page.waitForFunction(() => document.title === 'Choose Profile — UI preview · sample data');
  assert.deepEqual(errors, []);
  console.log(
    'Search/Changes icons, worktree rows, notebook add-cell tray and PDF zoom tray pass.',
  );
} finally {
  await browser.close();
}
