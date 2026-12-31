import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { until, websocket } from '../../cli/e2e/helpers';
import type { mobileFixture } from './mobile-fixture';

export async function holdAndDrag(
  page: Page,
  surface: Locator,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  const bounds = (await surface.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: bounds.x + from.x, y: bounds.y + from.y, id: 1 }],
    });
    await page.waitForTimeout(600);
    for (let step = 1; step <= 8; step++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            x: bounds.x + from.x + ((to.x - from.x) * step) / 8,
            y: bounds.y + from.y + ((to.y - from.y) * step) / 8,
            id: 1,
          },
        ],
      });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}

export async function checkTerminalSelection(
  page: Page,
  fixture: Awaited<ReturnType<typeof mobileFixture>>,
  testInfo: TestInfo,
) {
  await page
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: fixture.appOrigin });
  const terminal = page.locator('.phone-terminal:not([hidden]) .xterm');
  const rows = terminal.locator('.xterm-rows');
  const viewer = await websocket(fixture.local.origin, fixture.local.credential);
  const session = fixture.session.id;
  viewer.send({ t: 'attach', session, term: 'agent', cols: 80, rows: 24 });
  await until(() => viewer.messages.some((message) => message.t === 'replay'), Boolean);
  const send = (data: string) => viewer.send({ t: 'stdin', session, term: 'agent', data });
  try {
    for (const mode of ['normal', 'mouse', 'alternate']) {
      // The real fake-agent PTY echoes these control bytes into the browser terminal.
      const sequence =
        mode === 'mouse'
          ? '\x1b[?1000h\x1b[?1006h'
          : mode === 'alternate'
            ? '\x1b[?1000l\x1b[?1006l\x1b[?1049h'
            : '';
      const ready = `SELECTION_READY_${mode}`;
      send(
        `${sequence}\x1b[2J\x1b[HSELECT_ALPHA SELECT_BETA 日本語\nSELECT_SECOND end\n${ready}\n`,
      );
      // Repeated text from the preceding mode cannot prove this screen is ready.
      await expect(rows).toContainText(ready);
      await terminal.locator('textarea').evaluate((element) => element.blur());
      const row = (await rows.locator(':scope > div').first().boundingBox())!;
      const screen = terminal.locator('.xterm-screen');
      await page.evaluate(() => navigator.clipboard.writeText('Unchanged clipboard'));
      const first = { x: 1, y: row.height / 2 };
      // Start reversed drags on text, and include the complete echoed line at
      // the current terminal font size rather than assuming a fixed cell width.
      const end = await rows
        .locator(':scope > div')
        .nth(1)
        .evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect().right;
        });
      const second = { x: end - (await screen.boundingBox())!.x - 1, y: row.height * 1.5 };
      await holdAndDrag(
        page,
        screen,
        mode === 'mouse' ? second : first,
        mode === 'mouse' ? first : second,
      );
      const actions = page.getByRole('toolbar', { name: 'Selected terminal text' });
      await expect(actions).toBeVisible();
      await expect(terminal.locator('textarea')).not.toBeFocused();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Unchanged clipboard');
      await page.screenshot({
        path: testInfo.outputPath(`phone-terminal-selection-${mode}.png`),
      });
      await actions.getByRole('button', { name: 'Copy', exact: true }).tap();
      await expect(actions).toHaveCount(0);
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toContain('SELECT_ALPHA SELECT_BETA 日本語');
      expect(copied).toContain('SELECT_SECOND');
    }
    send('\x1b[?1049l\x1b[?1000l\x1b[?1006l\x1b[?2004hSELECTION COMPLETE\n');
    await expect(rows).toContainText('SELECTION COMPLETE');
    // An empty cell must offer Paste too, without overwriting the clipboard or submitting.
    const screen = terminal.locator('.xterm-screen');
    const bounds = (await screen.boundingBox())!;
    const blank = { x: bounds.width - 10, y: bounds.height - 10 };
    await page.evaluate(() => navigator.clipboard.writeText('PASTE 日本語 🌊'));
    await holdAndDrag(page, screen, blank, blank);
    const actions = page.getByRole('toolbar', { name: 'Selected terminal text' });
    await expect(actions).toBeVisible();
    await expect(actions.getByRole('button', { name: 'Copy', exact: true })).toBeDisabled();
    await expect(actions.getByRole('button', { name: 'Paste', exact: true })).toBeEnabled();
    await actions.getByRole('button', { name: 'Paste', exact: true }).tap();
    await expect(actions).toHaveCount(0);
    const output = () =>
      viewer.messages
        .filter((message) => message.t === 'output')
        .map((message) => ('data' in message ? message.data : ''))
        .join('');
    const pasted = 'INPUT:\x1b[200~PASTE 日本語 🌊\x1b[201~';
    expect(output()).not.toContain(pasted);
    await expect(terminal.locator('textarea')).toBeFocused();
    await page.getByRole('button', { name: 'Enter', exact: true }).tap();
    await until(output, (text) => text.includes(pasted));
    expect(output().split(pasted).length - 1).toBe(1);
    send('\x1b[?2004lPASTE COMPLETE\n');
    await expect(rows).toContainText('PASTE COMPLETE');
  } finally {
    viewer.close();
  }
}
