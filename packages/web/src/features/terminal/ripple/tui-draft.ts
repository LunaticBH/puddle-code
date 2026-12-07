import type { IBufferCell, Terminal } from '@xterm/xterm';
import { rippleInputBorder, rippleInputMarker } from './agent-layout';

/**
 * The fail-closed guard in front of chat sends (roadmap C16a, section 3.8).
 *
 * It answers `idle` only when the live screen positively shows Claude's
 * composer: a marker line between two composer borders near the bottom of the
 * screen, holding no text but dim placeholder text. `draft` means that
 * composer holds typed text. Everything else, including a dialog, a picker,
 * the trust dialog, another composer mode and an empty buffer, is `unknown`.
 *
 * Unconfirmed (facts R9 and R19): the composer's exact drawing, that its
 * placeholder is dim (SGR 2) with the first character under an inverse drawn
 * cursor, and that dialogs highlight a numbered option with `❯`. The layouts
 * here follow Ripple's composer rule and the documented shapes, not a checked
 * Claude Code version. A wrong guess fails closed: Send stays blocked.
 *
 * The browser's xterm can lag the PTY, and typing from another window inside
 * the settle gap is not seen (Review notes, not settled 1).
 */

export type TuiDraft = { state: 'idle' } | { state: 'draft'; text: string } | { state: 'unknown' };

export const TUI_DRAFT_LIMITS = Object.freeze({
  /** The screen must not have changed for this long before it is read. */
  settleMs: 200,
  /** The longest wait for a settled screen before answering `unknown`. */
  maxWaitMs: 1_000,
  pollMs: 50,
  /** Rows allowed below the composer's lower border (Claude's footer). */
  footerRows: 4,
});

const UNKNOWN: TuiDraft = Object.freeze({ state: 'unknown' });
const IDLE: TuiDraft = Object.freeze({ state: 'idle' });

/** A dialog's highlighted option, or an option line inside the composer. */
const HIGHLIGHTED_OPTION = /❯\s*\d+[.)]\s/;
const OPTION_LINE = /^\s*[❯>]?\s*\d+[.)]\s/;
const MARKER = /^\s*[❯>](?:\s|$)/;

/** One screen row: its text, and the same text with dim cells blanked. */
interface ScreenRow {
  text: string;
  bright: string;
}

function readRow(terminal: Terminal, y: number, cell: IBufferCell): ScreenRow {
  const line = terminal.buffer.active.getLine(y);
  if (!line) return { text: '', bright: '' };
  const cells: Array<{ chars: string; dim: boolean; inverse: boolean }> = [];
  for (let x = 0; x < line.length; x += 1) {
    const current = line.getCell(x, cell);
    if (!current || current.getWidth() === 0) continue;
    cells.push({
      chars: current.getChars() || ' ',
      dim: current.isDim() !== 0,
      inverse: current.isInverse() !== 0,
    });
  }
  let text = '';
  let bright = '';
  cells.forEach((current, index) => {
    const next = cells[index + 1];
    // A drawn cursor over the placeholder's first character reads as part of
    // the placeholder, not as typed text (R19, unconfirmed).
    const placeholder =
      current.dim || (current.inverse && !!next && next.dim && next.chars.trim() !== '');
    text += current.chars;
    bright += placeholder ? ' '.repeat(current.chars.length) : current.chars;
  });
  return { text, bright };
}

/** Classifies Claude's live screen rows (oldest first). */
export function classifyClaudeScreen(rows: ScreenRow[]): TuiDraft {
  let end = rows.length;
  while (end > 0 && rows[end - 1]!.text.trim() === '') end -= 1;
  if (end === 0) return UNKNOWN;
  const screen = rows.slice(0, end);
  if (screen.some((row) => HIGHLIGHTED_OPTION.test(row.text))) return UNKNOWN;
  let lower = -1;
  for (let index = end - 1; index >= end - 1 - TUI_DRAFT_LIMITS.footerRows; index -= 1) {
    if (index < 0) break;
    if (rippleInputBorder(screen[index]!.text, 'claude-code')) {
      lower = index;
      break;
    }
  }
  if (lower < 1) return UNKNOWN;
  let upper = -1;
  for (let index = lower - 1; index >= 0; index -= 1) {
    if (rippleInputBorder(screen[index]!.text, 'claude-code')) {
      upper = index;
      break;
    }
  }
  if (upper < 0 || lower - upper < 2) return UNKNOWN;
  const composer = screen.slice(upper + 1, lower);
  const first = composer[0]!;
  if (!rippleInputMarker(first.text, 'claude-code')) return UNKNOWN;
  const marker = MARKER.exec(first.text);
  if (!marker) return UNKNOWN;
  if (composer.some((row) => OPTION_LINE.test(row.text))) return UNKNOWN;
  const lines = [
    first.bright.slice(marker[0].length).trimEnd(),
    ...composer.slice(1).map((row) => row.bright.trim()),
  ];
  const text = lines.join('\n').trim();
  return text ? { state: 'draft', text } : IDLE;
}

/**
 * Reads the live screen (the bottom of the buffer, never the scrolled
 * viewport). Only Claude Code's composer is known: any other agent is
 * `unknown`.
 */
export function readTuiDraft(terminal: Terminal, agentType: string | undefined): TuiDraft {
  if (agentType !== 'claude-code') return UNKNOWN;
  const buffer = terminal.buffer.active;
  const cell = buffer.getNullCell();
  const rows: ScreenRow[] = [];
  for (let row = 0; row < terminal.rows; row += 1)
    rows.push(readRow(terminal, buffer.baseY + row, cell));
  return classifyClaudeScreen(rows);
}

/** What the settle wait needs from a registered terminal. */
export interface TuiDraftSource {
  /** The registration is ready: attached, its replay drawn, the socket open. */
  ready(): boolean;
  read(): TuiDraft;
  /** When the screen last changed, on the clock's time line. */
  changedAt(): number;
}

export interface TuiDraftClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const TUI_DRAFT_CLOCK: TuiDraftClock = Object.freeze({
  now: () => performance.now(),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
});

/**
 * Reads once the terminal is ready and its screen has been still for
 * `settleMs`, waiting at most `maxWaitMs`. A screen that never settles, a
 * terminal that never becomes ready, or a change during the read is `unknown`.
 */
export async function settleTuiDraft(
  source: TuiDraftSource,
  clock: TuiDraftClock = TUI_DRAFT_CLOCK,
  limits: { settleMs: number; maxWaitMs: number; pollMs: number } = TUI_DRAFT_LIMITS,
): Promise<TuiDraft> {
  const started = clock.now();
  for (;;) {
    if (source.ready()) {
      const changed = source.changedAt();
      if (clock.now() - changed >= limits.settleMs) {
        const draft = source.read();
        if (source.ready() && source.changedAt() === changed) return draft;
      }
    }
    if (clock.now() - started >= limits.maxWaitMs) return UNKNOWN;
    await clock.sleep(limits.pollMs);
  }
}
