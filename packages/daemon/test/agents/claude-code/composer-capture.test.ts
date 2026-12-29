import { afterEach, describe, expect, it } from 'vitest';
import {
  claudeComposerEmpty,
  claudeComposerHolds,
  claudeComposerReady,
} from '../../../src/agents/claude-code/composer-screen.js';
import type { LogStore } from '../../../src/logs/log-store.js';
import { PtyManager } from '../../../src/pty/pty-manager.js';
import { TerminalScreenStateStore } from '../../../src/pty/terminal-screen-state.js';
import { agentScreenObservers } from '../../../src/runtime/execution/screen-observers.js';

/**
 * Claude Code's composer read through the daemon's own capture (peer agents
 * X49). The byte stream is written by hand in the shape a replay of real run
 * 2's terminal logs showed for Claude Code 2.1.303 on Windows at 120x32: on the
 * alternate screen the upper rule fills all 120 columns and the composer row
 * follows with no line break, so the emulator flags that row soft-wrapped, and
 * the prompt mark is followed by U+00A0. Every text below is made up.
 */
const COLS = 120;
const ROWS = 32;
const RULE = '─'.repeat(COLS);
const at = (row: number) => `\u001b[${row};1H`;

/** The bottom of an idle screen, with `composer` as the text after the mark. */
function frame(composer: string, lastFooter = '  ⏵⏵ auto mode on (shift+tab to cycle)'): string {
  const hint = 'A made-up hint';
  return [
    '\u001b[?1049h\u001b[2J\u001b[H',
    '● A made-up earlier reply.',
    at(27),
    `${' '.repeat(COLS - hint.length)}${hint}`,
    at(28),
    // No line break: the composer row wraps on from the full-width rule.
    `${RULE}❯\u00a0${composer}`,
    at(30),
    RULE,
    at(31),
    '  example-model  ctx 3%',
    at(32),
    lastFooter,
    '\u001b[29;3H',
  ].join('');
}

const stores: Array<{ closeAll(): Promise<void> }> = [];
const managers: PtyManager[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.closeAll();
  for (const manager of managers.splice(0)) await manager.closeTerminalStates();
});

function storeWith(data: string): TerminalScreenStateStore {
  const store = new TerminalScreenStateStore();
  stores.push(store);
  store.resize('stream', 'agent', COLS, ROWS);
  store.write('stream', 'agent', data);
  return store;
}

/** A real manager with no PTY: the bytes go straight into its agent screen. */
function managerWith(data: string): PtyManager {
  const manager = new PtyManager({} as LogStore);
  managers.push(manager);
  const screens = (manager as unknown as { screens: TerminalScreenStateStore }).screens;
  screens.resize('stream', 'agent', COLS, ROWS);
  screens.write('stream', 'agent', data);
  return manager;
}

describe('the agent control reads the screen rows as drawn (X49)', () => {
  it('joins the wrapped composer row onto the rule by default, and keeps it apart when asked', async () => {
    const store = storeWith(frame('Try "explain this file"'));
    const joined = await store.textTail('stream', 'agent', true);
    const drawn = await store.textTail('stream', 'agent', true, 'drawn');
    expect(joined).toContain(`${RULE}❯\u00a0Try`);
    expect(drawn.split('\n')).toContain(RULE);
    expect(drawn.split('\n')).toContain('❯\u00a0Try "explain this file"');
    expect(drawn.split('\n')).toHaveLength(ROWS);
    expect(claudeComposerReady(joined)).toBe(false);
    expect(claudeComposerReady(drawn)).toBe(true);
  });

  it('gives the manager statusOutput joined and statusRows as drawn', async () => {
    const manager = managerWith(frame(''));
    const joined = await manager.statusOutput('stream');
    const drawn = await manager.statusRows('stream');
    expect(claudeComposerReady(joined)).toBe(false);
    expect(drawn.split('\n')).toContain('❯\u00a0');
    expect(claudeComposerReady(drawn)).toBe(true);
  });

  it('holds the recorded placeholder only in the rows as drawn', async () => {
    const manager = managerWith(frame('[Pasted text #1 +21 lines]', '  paste again to expand'));
    const line = '[puddle-turn:00000000-0000-4000-8000-000000000000]';
    expect(claudeComposerHolds(await manager.statusOutput('stream'), line, 21)).toBe(false);
    const drawn = await manager.statusRows('stream');
    expect(claudeComposerHolds(drawn, line, 21)).toBe(true);
    expect(claudeComposerHolds(drawn, line, 20)).toBe(false);
    expect(claudeComposerReady(drawn)).toBe(false);
  });

  it('reads the empty composer, a draft and a collapsed paste through the capture (X52)', async () => {
    expect(claudeComposerEmpty(await managerWith(frame('')).statusRows('stream'))).toBe(true);
    const draft = await managerWith(frame('half a thought')).statusRows('stream');
    expect(claudeComposerReady(draft)).toBe(true);
    expect(claudeComposerEmpty(draft)).toBe(false);
    const paste = await managerWith(
      frame('[Pasted text #1 +21 lines]', '  paste again to expand'),
    ).statusRows('stream');
    expect(claudeComposerEmpty(paste)).toBe(false);
    // The joined read never proves an empty composer.
    expect(claudeComposerEmpty(await managerWith(frame('')).statusOutput('stream'))).toBe(false);
  });

  it('gives the owner the joined screen for its status detector and the rows for the control', async () => {
    const manager = managerWith(frame(''));
    const observers = agentScreenObservers(manager, 'stream');
    expect(await observers.screen()).toBe(await manager.statusOutput('stream'));
    const rows = await observers.screenRows();
    expect(rows).toBe(await manager.statusRows('stream'));
    expect(claudeComposerReady(rows)).toBe(true);
    // No PTY is live, so the manager offers no revision and no control may check a write.
    expect(observers.screenRevision()).toBeNull();
  });
});
