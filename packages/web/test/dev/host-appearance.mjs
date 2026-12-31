/* global document, window, navigator, getComputedStyle, Event, Buffer, createImageBitmap */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { screenshotPath } from './screenshot-path.mjs';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(process.env.PREVIEW_URL ?? 'http://localhost:5174/');
  await closeReleaseNotes(page);
  const sessions = page.getByRole('region', { name: 'Sessions tool' });
  if (!(await sessions.isVisible()))
    await page.getByRole('button', { name: 'Show sessions' }).click();
  await sessions.getByText('Explore the interface', { exact: true }).dblclick();
  const transparent = 'rgba(0, 0, 0, 0)';
  const fill = (locator) => locator.evaluate((el) => getComputedStyle(el).backgroundColor);
  const pane = page.locator('.workspace-pane').first();
  const scroll = pane.locator('.xterm-scrollable-element').first();
  await scroll.waitFor();
  assert.equal(await fill(scroll), transparent);
  assert.equal(await fill(pane), await fill(sessions));
  const backdrop = (locator) =>
    locator.evaluate((el) => getComputedStyle(el, '::before').backdropFilter);
  assert.equal(await backdrop(pane), 'blur(4px)');
  assert.equal(await backdrop(sessions), 'blur(4px)');
  assert.equal(
    await sessions
      .locator('.workspace-panel')
      .first()
      .evaluate((el) => getComputedStyle(el, '::before').content),
    'none',
  );
  const translucentFill = await fill(pane);
  assert.match(translucentFill, / \/ 0\.\d+\)/);
  await page.getByRole('button', { name: 'Show files' }).click();
  await page.locator('[data-path="pnpm-workspace.yaml"]').dblclick();
  await page.locator('[data-path="package.json"]').dblclick();
  await page.locator('.monaco-editor').first().waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const tabs = page.locator('[data-pane-tab]');
  const tabLayout = () =>
    tabs.evaluateAll((elements) =>
      elements.map((el) => {
        const { x, width } = el.getBoundingClientRect();
        return { x, width };
      }),
    );
  const layout = await tabLayout();
  const yamlTab = tabs.filter({ hasText: 'pnpm-workspace.yaml' });
  const packageTab = tabs.filter({ hasText: 'package.json' });
  await yamlTab.click({ position: { x: 15, y: 15 } });
  assert.equal(await yamlTab.getAttribute('aria-current'), 'true');
  assert.deepEqual(await tabLayout(), layout);
  const hoverFill = async (tab) => {
    await tab.hover({ position: { x: 15, y: 15 } });
    return tab.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished));
      return getComputedStyle(el).backgroundColor;
    });
  };
  const activeFill = await hoverFill(yamlTab);
  assert.notEqual(activeFill, 'rgba(0, 0, 0, 0)');
  assert.equal(await hoverFill(packageTab), activeFill);
  await packageTab.click({ position: { x: 15, y: 15 } });
  assert.equal(await packageTab.getAttribute('aria-current'), 'true');
  assert.deepEqual(await tabLayout(), layout);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const nav = page.getByRole('group', { name: 'Settings sections' });
  await nav.getByRole('button', { name: 'Appearance', exact: true }).click();
  const panels = page.getByRole('switch', { name: 'Translucent panels' });
  assert.equal(await panels.isChecked(), true);
  assert.equal(await fill(pane.locator('.monaco-editor-background').first()), transparent);
  await panels.click();
  assert.equal(await panels.isChecked(), false);
  assert.notEqual(await fill(pane), translucentFill);
  assert.equal(await backdrop(pane), 'none');
  await page.getByRole('button', { name: 'Choose a host icon' }).click();
  assert.equal(await page.locator('[data-radix-popper-content-wrapper] button').count(), 64);
  await page.getByRole('button', { name: 'origami', exact: true }).click();
  await page.locator('header .lucide-origami').waitFor();
  const swatches = page.getByRole('group', { name: 'Host accent', exact: true });
  const luminance = (rgb) =>
    rgb
      .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
      .reduce((s, n, i) => s + n * [0.2126, 0.7152, 0.0722][i], 0);
  const rgb = (value) => {
    if (value.startsWith('#'))
      return [1, 3, 5].map((start) => parseInt(value.slice(start, start + 2), 16) / 255);
    const nums = value.match(/[\d.]+/g).map(Number);
    return value.startsWith('color(') ? nums.slice(0, 3) : nums.slice(0, 3).map((n) => n / 255);
  };
  const ratio = (a, b) => {
    const values = [luminance(rgb(a)), luminance(rgb(b))].sort((a, b) => b - a);
    return (values[0] + 0.05) / (values[1] + 0.05);
  };
  const checkControlFills = async (accented, theme) => {
    await nav.getByRole('button', { name: 'Appearance', exact: true }).click();
    const field = page.locator('#ui-font-size');
    const toggle = page.locator('#reduce-motion');
    await page.mouse.move(0, 0);
    await page.waitForTimeout(200);
    const expected = async (fill) =>
      page.evaluate((fill) => {
        const probe = document.createElement('span');
        probe.style.backgroundColor = fill;
        document.body.append(probe);
        const colour = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return colour;
      }, fill);
    const background = (element) => element.evaluate((el) => getComputedStyle(el).backgroundColor);
    const rest = await expected(
      accented ? 'var(--explorer-hover)' : 'color-mix(in oklab, var(--border) 50%, transparent)',
    );
    assert.equal(await background(field), rest);
    assert.equal(await background(page.getByRole('combobox').first()), rest);
    assert.equal(
      await background(toggle.locator('span').first()),
      await expected(accented ? 'var(--explorer-hover)' : 'var(--border)'),
    );
    await page.screenshot({
      path: screenshotPath(`puddle-controls-${accented ? 'accent' : 'default'}-${theme}.png`),
    });
    await field.hover();
    await page.waitForTimeout(200);
    assert.equal(
      await background(field),
      await expected(
        accented
          ? 'color-mix(in oklab, var(--explorer-selection) 50%, transparent)'
          : 'color-mix(in oklab, var(--border) 80%, transparent)',
      ),
    );
    await toggle.click();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(200);
    assert.equal(await background(toggle.locator('span').first()), await expected('var(--action)'));
    await toggle.click();
    await nav.getByRole('button', { name: 'Appearance', exact: true }).click();
  };
  for (const theme of ['light', 'dark']) {
    await page.evaluate(async (theme) => {
      const { applyTheme } = await import('/src/lib/appearance/theme.ts');
      applyTheme(theme);
    }, theme);
    await swatches.getByRole('button', { name: 'Default colour' }).click();
    await page.waitForFunction(() => !document.documentElement.dataset.hostColour);
    const defaults = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return ['--bg-surface', '--bg-pane', '--bg-elevated', '--bg-tray', '--border'].map((key) =>
        style.getPropertyValue(key).trim(),
      );
    });
    assert.deepEqual(
      defaults,
      theme === 'light'
        ? ['#f7f7f7', '#ffffff', '#efefef', '#f7f7f7', '#e5e5e5']
        : ['#00132b', '#000a14', '#001c3d', '#001c3d', '#163c6b'],
      `${theme} default surfaces retain their original colours`,
    );
    await checkControlFills(false, theme);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await nav.waitFor({ state: 'hidden' });
    await page.screenshot({ path: screenshotPath(`puddle-islands-default-${theme}.png`) });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await nav.getByRole('button', { name: 'Appearance', exact: true }).click();
    const held = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return Object.fromEntries(
        [
          '--identity-default',
          '--identity-navy',
          '--identity-gold',
          '--ansi-blue',
          '--ansi-green',
          '--status-running',
          '--status-waiting',
          '--paper',
          '--bg-base',
          '--text-primary',
          '--text-secondary',
          '--text-muted',
          '--text-gold',
          '--explorer-foreground',
          '--explorer-folder',
          '--border',
          '--action',
          '--action-hover',
          '--action-ink',
          '--nav-selection-ink',
        ].map((key) => [key, style.getPropertyValue(key)]),
      );
    });
    for (const colour of [
      'navy',
      'gold',
      'blue',
      'green',
      'red',
      'violet',
      'cyan',
      '#000000',
      '#ffffff',
      '#ff00ff',
      '#12a6bc',
      '#157a50',
      '#f2fff9',
      '#040d09',
    ]) {
      if (colour.startsWith('#')) {
        await swatches.locator('input[type="color"]').evaluate((input, colour) => {
          input.value = colour;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }, colour);
      } else {
        await swatches.getByRole('button', { name: colour, exact: true }).click();
      }
      await page.waitForFunction(
        (colour) => document.documentElement.dataset.hostColour === colour,
        colour,
      );
      await page.waitForTimeout(250);
      const unchanged = await page.evaluate((keys) => {
        const style = getComputedStyle(document.documentElement);
        return Object.fromEntries(keys.map((key) => [key, style.getPropertyValue(key)]));
      }, Object.keys(held));
      assert.deepEqual(
        unchanged,
        held,
        'Default text, borders, actions, identity, status, ANSI and document colours stay independent',
      );
      const styles = await page.evaluate(async () => {
        const marker = document.querySelector(
          '[aria-label="Settings sections"] .control-tray-selection',
        );
        const selected = document.querySelector(
          '[aria-label="Settings sections"] [aria-current="page"]',
        );
        const identity = document.querySelector('header .host-identity');
        const backdrop = document.querySelector('[data-workspace-chrome]');
        const activeTab = document.querySelector('[data-pane-tab][aria-current="true"]');
        const activeLabel = getComputedStyle(activeTab.querySelector('.font-bold'));
        const { xtermThemeFromCss } = await import('/src/lib/appearance/theme.ts');
        return {
          surfaceOverrides: ['--bg-base', '--bg-pane'].map((key) =>
            document.documentElement.style.getPropertyValue(key),
          ),
          terminal: xtermThemeFromCss().background,
          pane: getComputedStyle(document.querySelector('.workspace-pane')).backgroundColor,
          sidebar: getComputedStyle(document.querySelector('.canvas-tool')).backgroundColor,
          strip: getComputedStyle(
            document.querySelector('[data-pane-drag-handle]:not([data-pane-single-edge])'),
          ).backgroundColor,
          activeTab: getComputedStyle(activeTab).backgroundColor,
          activeLabel: { colour: activeLabel.color, weight: activeLabel.fontWeight },
          accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
          editor: getComputedStyle(document.querySelector('.monaco-editor-background'))
            .backgroundColor,
          palette: Object.fromEntries(
            [
              '--text-primary',
              '--text-secondary',
              '--text-muted',
              '--bg-base',
              '--bg-surface',
              '--bg-pane',
              '--bg-elevated',
              '--bg-tray',
              '--border',
              '--action',
              '--action-ink',
            ].map((key) => [
              key,
              getComputedStyle(document.documentElement).getPropertyValue(key).trim(),
            ]),
          ),
          selection: getComputedStyle(marker).backgroundColor,
          ink: getComputedStyle(selected).color,
          host: getComputedStyle(identity).color,
          surface: getComputedStyle(backdrop).backgroundColor,
        };
      });
      assert.deepEqual(
        rgb(styles.editor),
        rgb(styles.palette['--bg-base']),
        `${theme}/${colour} Monaco follows the host palette`,
      );
      assert.deepEqual(
        styles.surfaceOverrides,
        ['', ''],
        `${theme}/${colour} accents preserve shared surface aliases and reading backgrounds`,
      );
      assert.equal(
        styles.palette['--bg-pane'],
        styles.palette['--bg-base'],
        `${theme}/${colour} pane frames match sidebar surfaces`,
      );
      for (const [foreground, floor] of [
        ['--text-primary', 4.5],
        ['--text-secondary', 4.5],
        ['--text-muted', 3],
      ]) {
        for (const background of [
          '--bg-base',
          '--bg-surface',
          '--bg-pane',
          '--bg-elevated',
          '--bg-tray',
        ]) {
          assert.ok(
            ratio(styles.palette[foreground], styles.palette[background]) >= floor,
            `${theme}/${colour} ${foreground} on ${background}`,
          );
        }
      }
      assert.deepEqual(
        rgb(styles.editor),
        rgb(held['--bg-base']),
        `${theme}/${colour} reading surface keeps the default theme`,
      );
      assert.deepEqual(rgb(styles.terminal), rgb(held['--bg-base']));
      assert.equal(styles.strip, 'rgba(0, 0, 0, 0)');
      assert.equal(styles.activeTab, styles.strip);
      assert.equal(styles.activeLabel.weight, '700');
      assert.deepEqual(rgb(styles.activeLabel.colour), rgb(styles.accent));
      assert.deepEqual(rgb(styles.pane), rgb(styles.sidebar));
      const baseLight = luminance(rgb(styles.palette['--bg-base']));
      const surfaceLight = luminance(rgb(styles.palette['--bg-surface']));
      const trayLight = luminance(rgb(styles.palette['--bg-tray']));
      assert.ok(
        theme === 'dark'
          ? baseLight < surfaceLight && surfaceLight < trayLight
          : baseLight > surfaceLight && surfaceLight > trayLight,
        `${theme}/${colour} islands and nested trays step away from the reading surface`,
      );
      assert.ok(ratio(styles.palette['--action'], styles.palette['--action-ink']) >= 4.5);
      assert.ok(
        ratio(styles.selection, styles.ink) >= 4.5,
        `${theme}/${colour} selection contrast ${JSON.stringify(styles)}`,
      );
      assert.ok(
        ratio(styles.host, styles.surface) >= 4.5,
        `${theme}/${colour} host label contrast`,
      );
    }
    await swatches.getByRole('button', { name: 'green', exact: true }).click();
    await checkControlFills(true, theme);
    await swatches.getByRole('button', { name: 'blue', exact: true }).click();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await nav.waitFor({ state: 'hidden' });
    await page.screenshot({ path: screenshotPath(`puddle-islands-${theme}.png`) });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await nav.getByRole('button', { name: 'Appearance', exact: true }).click();
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
  await swatches.getByRole('button', { name: 'Default colour' }).click();
  await page.waitForFunction(() => !document.documentElement.dataset.hostColour);
  assert.equal(
    await page.evaluate(() => document.documentElement.style.getPropertyValue('--bg-base')),
    '',
  );
  await swatches.getByRole('button', { name: 'blue', exact: true }).click();
  const hostPicker = swatches.locator('input[type="color"]');
  const hostTrigger = swatches.getByRole('button', { name: 'Custom host accent', exact: true });
  await page.locator('.host-background-settings summary').click();
  await hostTrigger.evaluate((button) => button.scrollIntoView({ block: 'center' }));
  assert.deepEqual(await hostPicker.boundingBox(), await hostTrigger.boundingBox());
  await page.locator('.host-background-settings summary').click();
  await hostPicker.evaluate((input) => {
    input.click = () => {
      input.dataset.opened = 'true';
    };
  });
  await hostTrigger.focus();
  await hostTrigger.press('Enter');
  const selectedBlue = await page.evaluate(() => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--ansi-blue').trim();
    return raw.toLowerCase();
  });
  assert.equal(await hostPicker.inputValue(), selectedBlue);
  assert.equal(await hostPicker.getAttribute('data-opened'), 'true');
  await hostPicker.evaluate((input) => {
    input.value = '#12a6bc';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => document.documentElement.dataset.hostColour === '#12a6bc');
  await swatches.getByRole('button', { name: 'Custom host accent', exact: true }).click();
  assert.equal(await hostPicker.inputValue(), '#12a6bc');
  await nav.getByRole('button', { name: 'Profile', exact: true }).click();
  const profileColours = page.getByRole('group', { name: 'Icon colour', exact: true });
  await profileColours.getByRole('button', { name: 'green', exact: true }).click();
  const profilePicker = profileColours.locator('input[type="color"]');
  await profilePicker.evaluate((input) => {
    input.click = () => {};
  });
  await profileColours.getByRole('button', { name: 'Custom icon colour', exact: true }).click();
  const selectedGreen = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--ansi-green').trim(),
  );
  assert.equal(await profilePicker.inputValue(), selectedGreen);
  await profilePicker.evaluate((input) => {
    input.value = '#ad3768';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(
    () => document.querySelector('.profile-trigger svg')?.style.color === 'rgb(173, 55, 104)',
  );
  await profileColours.getByRole('button', { name: 'Custom icon colour', exact: true }).click();
  assert.equal(await profilePicker.inputValue(), '#ad3768');
  await nav.getByRole('button', { name: 'Appearance', exact: true }).click();
  await swatches.getByRole('button', { name: 'violet', exact: true }).click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: '/tmp/puddle-host-appearance.png' });
  for (const [role, name, property] of [
    ['UI', 'Lora', '--font-sans'],
    ['Terminal', 'JetBrains Mono', '--terminal-font'],
    ['Editor', 'Inconsolata', '--editor-font'],
  ]) {
    const select = page.getByRole('combobox', { name: role + ' font', exact: true });
    const size = page.getByRole('spinbutton', { name: role + ' font size', exact: true });
    assert.equal((await select.boundingBox()).y, (await size.boundingBox()).y);
    await select.click();
    const options = page.getByRole('option');
    for (const option of await options.all()) {
      const preview = await option.evaluate((row) => ({
        label: row.querySelector('[id]').textContent,
        font: getComputedStyle(row).fontFamily,
        sample: row.lastElementChild.textContent,
      }));
      const family =
        preview.label === 'System' ? (role === 'UI' ? 'system-ui' : 'ui-monospace') : preview.label;
      assert.ok(preview.font.includes(family), preview.label);
      assert.equal(preview.sample, role === 'UI' ? 'Aa 012' : '0O 1lI');
    }
    const loaded = await page.evaluate(
      async (names) =>
        Promise.all(
          names.map(async (family) =>
            (await document.fonts.load('16px "' + family + '"')).some(
              (face) => face.status === 'loaded',
            ),
          ),
        ),
      role === 'UI'
        ? ['EB Garamond', 'Lora', 'Lato', 'Source Sans 3']
        : ['Inconsolata', 'JetBrains Mono'],
    );
    assert.ok(loaded.every(Boolean));
    await page.getByRole('option', { name, exact: true }).click();
    assert.match(
      await page.evaluate(
        (property) => document.documentElement.style.getPropertyValue(property),
        property,
      ),
      new RegExp(name),
    );
  }
  await page.waitForFunction(async () => {
    const { monaco } = await import('/src/features/editor/monaco/monaco-setup.ts');
    return monaco.editor
      .getEditors()
      .some((editor) =>
        editor.getOption(monaco.editor.EditorOption.fontFamily).includes('Inconsolata'),
      );
  });
  const details = page.locator('.host-background-settings');
  assert.equal(await details.evaluate((element) => element.open), true);
  const patterns = page.getByRole('group', { name: 'Background patterns' });
  assert.deepEqual(await patterns.getByRole('heading').allTextContents(), [
    'Abstract',
    'Places',
    'Life',
    'Custom',
  ]);
  const places = patterns.getByRole('region', { name: 'Places', exact: true });
  await places.getByRole('button', { name: 'Show all (8)' }).click();
  assert.equal(await places.locator('.wallpaper-collection').getAttribute('data-expanded'), 'true');
  await places.getByRole('button', { name: 'Show less' }).click();
  const readPatterns = () =>
    patterns
      .locator('[data-host-background]')
      .evaluateAll((items) => items.map((item) => getComputedStyle(item).backgroundImage));
  const lightPatterns = await readPatterns();
  assert.equal(new Set(lightPatterns).size, 17);
  assert.ok(lightPatterns.every((image) => image.includes('gradient(')));
  assert.equal(
    lightPatterns[0],
    await page
      .locator('[data-workspace-chrome]')
      .evaluate((el) => getComputedStyle(el).backgroundImage),
  );
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  const darkPatterns = await readPatterns();
  assert.ok(
    darkPatterns.every((image, i) => image !== lightPatterns[i] && image.includes('gradient(')),
  );
  await patterns.screenshot({ path: '/private/tmp/puddle-background-patterns-dark.png' });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
  await patterns.screenshot({ path: '/private/tmp/puddle-background-patterns-light.png' });
  const paints = (art) =>
    art
      .locator('stop')
      .evaluateAll((stops) => stops.map((stop) => getComputedStyle(stop).stopColor));
  const wallpaper = page.locator('[data-workspace-chrome] > .workspace-wallpaper');
  const landscapes = [
    ['Victoria Harbour', 'hong-kong', 'green'],
    ['Vaughan Library', 'vaughan-library', 'blue'],
    ['Club Room', 'club-room', 'green'],
    ['Bay Bridge', 'san-francisco', 'blue'],
    ['Half Moon Bay', 'half-moon-bay', 'green'],
    ['Southwest Face', 'alpamayo', 'violet'],
    ['Zhangjiajie', 'zhangjiajie', 'green'],
    ['Trail Camp', 'trail-camp', 'blue'],
    ["Man O' War", 'man-o-war', 'violet'],
    ['Alpine Marmot', 'alpine-marmot', 'green'],
    ['Capra Ibex', 'capra-ibex', 'violet'],
  ];
  assert.deepEqual(
    (await patterns.locator('button[aria-pressed]').allTextContents()).slice(-landscapes.length),
    landscapes.map(([name]) => name),
  );
  for (const [name, pattern, accent] of landscapes) {
    const choice = patterns.getByRole('button', { name, exact: true });
    await choice.click();
    await page
      .locator(`[data-workspace-chrome][data-host-background="${pattern}"] > .workspace-wallpaper`)
      .waitFor();
    const initialPaint = await paints(wallpaper);
    assert.deepEqual(initialPaint, await paints(choice));
    await swatches.getByRole('button', { name: accent, exact: true }).click();
    await page.waitForFunction(
      (accent) => document.documentElement.dataset.hostColour === accent,
      accent,
    );
    const newPaint = await paints(wallpaper);
    assert.notDeepEqual(newPaint, initialPaint);
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
    });
    assert.notDeepEqual(await paints(wallpaper), newPaint);
    assert.deepEqual(await paints(wallpaper), await paints(choice));
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
  }
  const currentLine = pane.locator('.view-overlays .current-line').first();
  const headerActions = page.locator('.canvas-tool .sidebar-target-actions');
  const solidLine = await fill(currentLine);
  const solidActions = await fill(headerActions);
  await panels.click();
  for (const element of [currentLine, headerActions]) {
    assert.match(await fill(element), / \/ 0\.\d+\)/);
  }
  assert.equal(
    await headerActions.evaluate((el) => getComputedStyle(el).backdropFilter),
    'blur(4px)',
  );
  await panels.click();
  assert.equal(await fill(currentLine), solidLine);
  assert.equal(await fill(headerActions), solidActions);
  await patterns.getByRole('button', { name: 'Prism', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('[data-workspace-chrome]').dataset.hostBackground === 'diagonal',
  );
  await wallpaper.waitFor({ state: 'detached' });
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 750;
    canvas.height = 1000;
    const context = canvas.getContext('2d');
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByLabel('Background image file', { exact: true }).setInputFiles({
    name: 'background.png',
    mimeType: 'image/png',
    buffer: Buffer.from(image, 'base64'),
  });
  const crop = page.getByRole('dialog', { name: 'Crop background image' });
  const resize = crop.getByRole('button', { name: 'Resize crop area' });
  const move = crop.getByRole('button', { name: 'Move crop area' });
  await resize.scrollIntoViewIfNeeded();
  const drag = async (locator, dx, dy) => {
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 5 });
    await page.mouse.up();
  };
  const checkCropAspect = () =>
    page.waitForFunction(() => {
      const box = document.querySelector('.host-crop-selection')?.getBoundingClientRect();
      const workspace = document.querySelector('[data-workspace-chrome]').getBoundingClientRect();
      return (
        box?.height && Math.abs(box.width - (box.height * workspace.width) / workspace.height) < 1
      );
    });
  await checkCropAspect();
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 920, height: 1050 });
  await checkCropAspect();
  await page.setViewportSize(viewport);
  await checkCropAspect();
  const beforeKey = await move.boundingBox();
  await resize.press('Shift+ArrowUp');
  assert.ok((await move.boundingBox()).height < beforeKey.height);
  await checkCropAspect();
  await crop.getByRole('button', { name: 'Reset crop' }).click();
  await checkCropAspect();
  const original = await move.boundingBox();
  await drag(resize, -120, 0);
  await checkCropAspect();
  const cropped = await move.boundingBox();
  assert.ok(cropped.width < original.width - 80);
  await drag(move, 55, 40);
  assert.ok((await move.boundingBox()).x > cropped.x + 30);
  const cropRectangle = () => move.evaluate((button) => button.parentElement.getAttribute('style'));
  const savedCrop = await cropRectangle();
  await crop.getByRole('button', { name: 'Use background' }).click();
  await crop.waitFor({ state: 'detached' });
  const imageApplied = () =>
    page.waitForFunction(() => {
      const chrome = document.querySelector('[data-workspace-chrome]');
      return chrome && getComputedStyle(chrome).backgroundImage.includes('blob:');
    });
  await imageApplied();
  await page.evaluate(async () => {
    const shell = document.querySelector('[data-workspace-chrome]');
    const url = shell.style.getPropertyValue('--host-background-image').match(/blob:[^")]+/)[0];
    const image = await createImageBitmap(await (await fetch(url)).blob());
    const { width, height } = shell.getBoundingClientRect();
    try {
      if (Math.abs(image.width - (image.height * width) / height) > 2)
        throw new Error('Saved crop has the wrong aspect ratio');
    } finally {
      image.close();
    }
  });
  await page.reload();
  await imageApplied();
  assert.equal(await page.locator('html').getAttribute('data-translucent-panels'), 'false');
  const dismiss = page.getByRole('button', { name: 'Close', exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await nav.getByRole('button', { name: 'Appearance', exact: true }).click();
  assert.equal(
    await page.getByRole('combobox', { name: 'UI font', exact: true }).innerText(),
    'Lora',
  );
  await page.getByRole('button', { name: 'background.png', exact: true }).hover();
  await page.getByRole('button', { name: 'Edit crop for background.png' }).click();
  await move.waitFor();
  assert.equal(await cropRectangle(), savedCrop);
  await crop.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Choose a host icon' }).click();
  await page.getByRole('button', { name: 'origami', exact: true }).click();
  await swatches.getByRole('button', { name: 'violet', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.hostColour === 'violet');
  await page.getByRole('button', { name: 'Restore to defaults' }).click();
  assert.equal(await panels.isChecked(), true);
  await imageApplied();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.hostColour), 'violet');
  await page.locator('header .lucide-origami').waitFor();
  assert.equal(
    await page.getByRole('combobox', { name: 'UI font', exact: true }).innerText(),
    'Verdana',
  );
  await page.getByRole('button', { name: 'background.png', exact: true }).hover();
  await page.getByRole('button', { name: 'Edit crop for background.png' }).click();
  assert.equal(await cropRectangle(), savedCrop);
  await crop.getByRole('button', { name: 'Cancel', exact: true }).click();
  const custom = patterns.getByRole('region', { name: 'Custom', exact: true });
  await page.getByLabel('Background image file', { exact: true }).setInputFiles({
    name: 'second.png',
    mimeType: 'image/png',
    buffer: Buffer.from(image, 'base64'),
  });
  await crop.getByRole('button', { name: 'Use background' }).click();
  await crop.waitFor({ state: 'detached' });
  const first = custom.getByRole('button', { name: 'background.png', exact: true });
  const second = custom.getByRole('button', { name: 'second.png', exact: true });
  assert.equal(await second.getAttribute('aria-pressed'), 'true');
  await first.hover();
  await custom.getByRole('button', { name: 'Remove background.png' }).click();
  await first.waitFor({ state: 'detached' });
  assert.equal(await second.getAttribute('aria-pressed'), 'true');
  await second.hover();
  await custom.getByRole('button', { name: 'Remove second.png' }).click();
  await second.waitFor({ state: 'detached' });
  assert.equal(
    await patterns
      .getByRole('button', { name: 'Soft wash', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  );
  console.log(
    'Font choices, six gradients, all eleven illustrated wallpapers, crop drag, persistent image and appearance reset pass.',
  );
  // Exercise the native macOS header branch, including its traffic-light inset.
  const mac = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await mac.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    window.puddleDesktop = {
      raiseWindow() {},
      isFullScreen: async () => false,
      setWorkspaceHeaderHeight: async (height) => {
        window.previewHeaderHeight = height;
      },
      onFullScreenChange(callback) {
        window.setPreviewFullScreen = callback;
        return () => {};
      },
    };
  });
  await mac.goto(process.env.PREVIEW_URL ?? 'http://localhost:5174/');
  await closeReleaseNotes(mac);
  const macHeader = mac.locator('header.host-header');
  const checkMacHeaderCentre = async () => {
    const header = await macHeader.boundingBox();
    const workspace = await mac.locator('.workspace-layout').boundingBox();
    assert.equal(header.height, 33.75);
    assert.equal(workspace.y, header.y + header.height);
    assert.equal(
      await mac.locator('.workspace-layout').evaluate((el) => getComputedStyle(el).paddingTop),
      '0px',
    );
    for (const selector of [
      '.host-identity svg',
      '.shell-project-mark',
      '.shell-command',
      '.shell-header-actions button',
    ]) {
      const box = await macHeader.locator(selector).first().boundingBox();
      assert.ok(Math.abs(box.y + box.height / 2 - (header.y + header.height / 2)) <= 1);
    }
  };
  await checkMacHeaderCentre();
  await mac.waitForFunction(() => window.previewHeaderHeight === 33.75);
  assert.equal(await macHeader.evaluate((el) => getComputedStyle(el).paddingLeft), '92px');
  assert.equal(await macHeader.evaluate((el) => getComputedStyle(el).paddingRight), '5.625px');
  assert.ok(await macHeader.locator('.lucide-server').isVisible());
  await mac.getByRole('button', { name: 'Settings', exact: true }).click();
  await mac
    .getByRole('group', { name: 'Settings sections' })
    .getByRole('button', { name: 'Appearance', exact: true })
    .click();
  await mac.getByRole('combobox').filter({ hasText: 'Compact' }).click();
  await mac.getByRole('option', { name: 'Comfortable', exact: true }).click();
  await mac.waitForFunction(() => window.previewHeaderHeight === 37.5);
  await mac.getByRole('combobox').filter({ hasText: 'Comfortable' }).click();
  await mac.getByRole('option', { name: 'Compact', exact: true }).click();
  await mac.waitForFunction(() => window.previewHeaderHeight === 33.75);
  await mac.getByRole('button', { name: 'Choose a host icon' }).click();
  await mac.getByRole('button', { name: 'origami', exact: true }).click();
  await mac.getByRole('button', { name: 'Close', exact: true }).click();
  assert.ok(await macHeader.locator('.lucide-origami').isVisible());
  await mac.evaluate(() => window.setPreviewFullScreen(true));
  await mac.waitForFunction(
    () => getComputedStyle(document.querySelector('header.host-header')).paddingLeft === '0px',
  );
  assert.ok(await macHeader.locator('.lucide-origami').isVisible());
  await checkMacHeaderCentre();
  await mac.close();
  assert.deepEqual(errors, []);
  console.log(
    'Host icon selection, accent propagation, reset, and all palette contrast checks passed.',
  );
} finally {
  await browser.close();
}
