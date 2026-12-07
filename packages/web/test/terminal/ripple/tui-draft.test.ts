import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import {
  TUI_DRAFT_LIMITS,
  readTuiDraft,
  settleTuiDraft,
  type TuiDraft,
} from '../../../src/features/terminal/ripple/tui-draft';

/**
 * The fail-closed guard in front of chat sends (roadmap C16a). The screens
 * below are synthetic and shaped after Ripple's Claude composer rule. The
 * permission dialog, the `/model` picker and the trust dialog are guesses
 * until facts R9 and R19 are confirmed on a real Claude session: whatever the
 * real layouts are, anything that is not the idle composer must read
 * `unknown`.
 */

const require = createRequire(new URL('../../../../daemon/package.json', import.meta.url));
const { Terminal: HeadlessTerminal } = require('@xterm/headless');

const terminals: Terminal[] = [];
afterEach(() => {
  for (const terminal of terminals.splice(0)) terminal.dispose();
});

async function screen(lines: string[], cols = 60, rows = 16): Promise<Terminal> {
  const terminal = new HeadlessTerminal({ cols, rows, allowProposedApi: true }) as Terminal;
  terminals.push(terminal);
  await new Promise<void>((resolve) =>
    terminal.write(`\x1b[2J\x1b[H${lines.join('\r\n')}`, resolve),
  );
  return terminal;
}

const RULE = '─'.repeat(58);
const DIM = (text: string) => `\x1b[2m${text}\x1b[22m`;
const INVERSE = (text: string) => `\x1b[7m${text}\x1b[27m`;
const reply = ['⏺ Here is the answer you asked for.', '', '  It has two lines.', ''];
const footer = [DIM('  ? for shortcuts')];

describe('readTuiDraft (Claude composer)', () => {
  it('reads an empty composer at the bottom of the screen as idle', async () => {
    const terminal = await screen([...reply, RULE, '❯ ', RULE, ...footer]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'idle' });
  });

  it('reads the older `>` marker as the composer too', async () => {
    const terminal = await screen([...reply, RULE, '> ', RULE, ...footer]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'idle' });
  });

  it('reads a composer holding typed text as a draft with its text', async () => {
    const terminal = await screen([
      ...reply,
      RULE,
      `❯ fix the failing test${INVERSE(' ')}`,
      '  and then run it again',
      RULE,
      ...footer,
    ]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({
      state: 'draft',
      text: 'fix the failing test\nand then run it again',
    });
  });

  it('reads a composer whose only text is dim placeholder text as idle', async () => {
    const terminal = await screen([
      ...reply,
      RULE,
      `❯ ${INVERSE('T')}${DIM('ry "write a test for the parser"')}`,
      RULE,
      ...footer,
    ]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'idle' });
  });

  it('keeps one typed character under the drawn cursor as a draft', async () => {
    const terminal = await screen([...reply, RULE, `❯ ${INVERSE('x')}`, RULE, ...footer]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'draft', text: 'x' });
  });

  it('reads a permission dialog with a highlighted numbered option as unknown', async () => {
    const terminal = await screen([
      ...reply,
      RULE,
      ' Bash command',
      '',
      '   rm -rf build',
      '   Remove the build folder',
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      "   2. Yes, and don't ask again for rm commands",
      '   3. No, and tell Claude what to do differently (esc)',
    ]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'unknown' });
  });

  it('reads a dialog drawn above an idle-looking composer as unknown', async () => {
    const terminal = await screen([
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      RULE,
      '❯ ',
      RULE,
      ...footer,
    ]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'unknown' });
  });

  it('reads the /model picker as unknown', async () => {
    const terminal = await screen([
      ...reply,
      RULE,
      ' Select model',
      ' Switch between Claude models.',
      '',
      ' ❯ 1. Default (recommended)  ✔',
      '   2. Opus',
      '   3. Haiku',
      '',
      DIM(' Enter to confirm · Esc to exit'),
    ]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'unknown' });
  });

  it('reads the trust dialog as unknown', async () => {
    const terminal = await screen([
      '╭────────────────────────────────────────────────────────╮',
      '│ Do you trust the files in this folder?                 │',
      '│                                                        │',
      '│ /home/user/project                                     │',
      '│                                                        │',
      '│ ❯ 1. Yes, proceed                                      │',
      '│   2. No, exit                                          │',
      '╰────────────────────────────────────────────────────────╯',
      DIM('   Enter to confirm · Esc to exit'),
    ]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'unknown' });
  });

  it('reads an empty buffer as unknown', async () => {
    const terminal = await screen([]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'unknown' });
  });

  it('reads a composer far above the bottom of the screen as unknown', async () => {
    const terminal = await screen([RULE, '❯ ', RULE, '', '', 'output', 'more', 'still more', 'x']);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'unknown' });
  });

  it('reads a numbered option inside the composer borders as unknown', async () => {
    const terminal = await screen([...reply, RULE, '❯ 1. Yes', '  2. No', RULE, ...footer]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'unknown' });
  });

  it('reads a composer in another mode (bash `!`) as unknown', async () => {
    const terminal = await screen([...reply, RULE, '! ls', RULE, ...footer]);
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'unknown' });
  });

  it('reads the live screen, not the scrolled viewport', async () => {
    const terminal = await screen(
      [...Array.from({ length: 30 }, (_, index) => `line ${index}`), RULE, '❯ ', RULE, ...footer],
      60,
      10,
    );
    terminal.scrollToTop();
    expect(readTuiDraft(terminal, 'claude-code')).toEqual({ state: 'idle' });
  });

  it('never reads another agent’s screen as idle', async () => {
    const terminal = await screen([...reply, RULE, '❯ ', RULE, ...footer]);
    expect(readTuiDraft(terminal, 'codex')).toEqual({ state: 'unknown' });
    expect(readTuiDraft(terminal, undefined)).toEqual({ state: 'unknown' });
  });
});

function fakeClock(start = 0) {
  let now = start;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

describe('settleTuiDraft', () => {
  const idle: TuiDraft = { state: 'idle' };

  it('reads at once when the screen has been still for the settle time', async () => {
    const clock = fakeClock(500);
    const result = await settleTuiDraft(
      { ready: () => true, read: () => idle, changedAt: () => 0 },
      clock,
    );
    expect(result).toEqual(idle);
    expect(clock.now()).toBe(500);
  });

  it('waits for the screen to settle before reading', async () => {
    const clock = fakeClock();
    const result = await settleTuiDraft(
      { ready: () => true, read: () => idle, changedAt: () => Math.min(clock.now(), 300) },
      clock,
    );
    expect(result).toEqual(idle);
    expect(clock.now()).toBeGreaterThanOrEqual(300 + TUI_DRAFT_LIMITS.settleMs);
    expect(clock.now()).toBeLessThanOrEqual(TUI_DRAFT_LIMITS.maxWaitMs);
  });

  it('answers unknown for a screen still changing after the longest wait', async () => {
    const clock = fakeClock();
    let reads = 0;
    const result = await settleTuiDraft(
      {
        ready: () => true,
        read: () => {
          reads += 1;
          return idle;
        },
        changedAt: () => clock.now() - 10,
      },
      clock,
    );
    expect(result).toEqual({ state: 'unknown' });
    expect(reads).toBe(0);
    expect(clock.now()).toBeLessThanOrEqual(TUI_DRAFT_LIMITS.maxWaitMs + TUI_DRAFT_LIMITS.pollMs);
  });

  it('answers unknown while the terminal is not ready', async () => {
    const clock = fakeClock(5_000);
    const result = await settleTuiDraft(
      { ready: () => false, read: () => idle, changedAt: () => 0 },
      clock,
    );
    expect(result).toEqual({ state: 'unknown' });
  });

  it('answers unknown when the screen changes while it is being read', async () => {
    const clock = fakeClock(1_000);
    let changed = 0;
    const result = await settleTuiDraft(
      {
        ready: () => true,
        read: () => {
          changed = clock.now();
          return idle;
        },
        changedAt: () => changed,
      },
      clock,
    );
    expect(result).toEqual({ state: 'unknown' });
  });
});
