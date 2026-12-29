import type { ComposerRules } from '../interactive/input-gate.js';
import { claudeOptionLine } from './prompt-dialog.js';

/**
 * Claude Code's composer rules for the shared interactive control (peer agents
 * X43, D32). Pure functions over the owner's screen capture: the last 32
 * visible rows as plain text, each row without the spaces at its end, and each
 * row as drawn, never joined to the row above (`PtyManager.statusRows`). A peer
 * child's terminal starts at 120x32 (`pty/pty-manager.ts`), so the capture is
 * its whole screen.
 *
 * Two facts from replaying real run 2's terminal logs, confirmed in real run 3
 * on Claude Code 2.1.303 on Windows (X49, XF25). The upper rule fills the whole
 * width and the composer row follows with no line break, so the emulator flags
 * that row soft-wrapped and a joined read sees one line of rule and prompt mark.
 * And the prompt mark is followed by U+00A0, not a space, for an empty composer,
 * greyed suggestion text and the placeholder alike. So the mark may be followed
 * by a space or U+00A0, and nothing else.
 *
 * Recorded on Claude Code 2.1.303 on Windows in real run 2 (XF25): the bottom
 * of the screen is an upper rule, the composer, a lower rule, a status row with
 * the model name and a last row with the mode line, such as "auto mode on". A
 * paste of about 1,270 characters and 21 line feeds was drawn in full at
 * start-up, with the ask's marker as the composer's last line, and as the one
 * line `❯ [Pasted text #1 +21 lines]` (with U+00A0 after the mark) in an idle chat, with the hint `paste
 * again to expand` in place of the mode line. These two forms are the only ones
 * `holds` accepts. Any other form refuses, so an unknown drawing leaves the ask
 * unsent or unsubmitted, never sent blind.
 *
 * The rules follow the web's `features/terminal/ripple/tui-draft.ts` and
 * `agent-layout.ts`, but read text only: the daemon screen has no cell
 * attributes and cannot tell the CLI's greyed suggestion text from a draft. A
 * typed draft is covered by the control's `dirty` flag instead. The rows below
 * the lower rule, and the start-up dialogues, are provisional until XF28.
 */

/** Footer lines allowed below the lower rule. Real run 2 showed two. Provisional until XF28. */
export const COMPOSER_FOOTER_LINES = 3;

/** One of the composer's rules: at least three `─` from the first column. */
const RULE = /^─{3,}\s*$/;
/** Any horizontal rule, indented or of another weight. Never a footer line. */
const RULE_LIKE = /^\s*[─━═]{3,}\s*$/;
/** A row that starts or ends with a box edge. */
const BOX_EDGE = /^\s*[╭╰│┃]|[╮╯│┃]\s*$/;
/**
 * The composer's first line: the prompt mark at the first column, then a space,
 * U+00A0 (as 2.1.303 draws it, X49) or nothing.
 */
const PROMPT = /^[❯>](?:[ \u00a0]|$)/;
/** What only an earlier unsent paste leaves in the composer. */
const PLACEHOLDER = /\[Pasted text\b/;
const MARKER = '[puddle-turn:';
/** The collapsed paste XF25 recorded, as the composer's only line, with one separator after the mark. */
const PLACEHOLDER_LINE = /^[❯>][ \u00a0]\[Pasted text #[1-9]\d* \+(\d+) lines\]$/;

const blank = (row: string) => row.trim() === '';

/** A non-blank row that is not a rule, a box edge or a numbered option line. */
const footerLine = (row: string) =>
  !RULE_LIKE.test(row) && !BOX_EDGE.test(row) && !claudeOptionLine(row);

/**
 * The lower rule: the first rule from the bottom with only blank rows and at
 * most `COMPOSER_FOOTER_LINES` footer lines below it. -1 when any other row
 * comes first, a fourth footer line included.
 */
function lowerRule(rows: string[]): number {
  let footer = 0;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (blank(row)) continue;
    if (RULE.test(row)) return index;
    if (!footerLine(row) || ++footer > COMPOSER_FOOTER_LINES) return -1;
  }
  return -1;
}

/** The nearest rule above the lower rule, or -1 when it is outside the capture. */
function upperRule(rows: string[], lower: number): number {
  for (let index = lower - 1; index >= 0; index--) if (RULE.test(rows[index]!)) return index;
  return -1;
}

/**
 * The bottom of the screen is an idle composer, so a paste may land in it. It
 * refuses with no lower rule, no upper rule inside the capture, a first line
 * between the rules that is not the prompt mark, or any line between the rules
 * that is a numbered option line, a box edge, a paste placeholder or a
 * `[puddle-turn:` marker, which only an earlier unsent paste leaves. Lines
 * above the upper rule never refuse, so an earlier reply with a numbered list
 * or a notice box above the composer does not refuse by itself.
 */
export function claudeComposerReady(screen: string): boolean {
  const rows = screen.split('\n');
  const lower = lowerRule(rows);
  if (lower < 0) return false;
  const upper = upperRule(rows, lower);
  if (upper < 0) return false;
  const inside = rows.slice(upper + 1, lower);
  if (inside.length === 0 || !PROMPT.test(inside[0]!)) return false;
  return inside.every(
    (row) =>
      blank(row) ||
      !(
        claudeOptionLine(row) ||
        BOX_EDGE.test(row) ||
        RULE_LIKE.test(row) ||
        PLACEHOLDER.test(row) ||
        row.includes(MARKER)
      ),
  );
}

/**
 * The composer holds the ask's own paste. Read from the bottom, so the full
 * form does not need the upper rule, which a long paste pushes out of the
 * capture: true when the lower rule is found, only blank rows and footer lines
 * lie below it, and the last text line above it ends with `line`. Lines of the
 * composer above that line are the ask's own text and never refuse. Also true
 * for the placeholder form: both rules inside the capture and the only text
 * between them one line, the prompt mark and `[Pasted text #<n> +<k> lines]`,
 * with `<k>` equal to `lineFeeds`. Anything else refuses, a marker wrapped
 * across two rows and a placeholder with another count or other text included.
 */
export function claudeComposerHolds(screen: string, line: string, lineFeeds: number): boolean {
  if (blank(line)) return false;
  const rows = screen.split('\n');
  const lower = lowerRule(rows);
  if (lower < 0) return false;
  let last = lower - 1;
  while (last >= 0 && blank(rows[last]!)) last--;
  if (last >= 0 && !RULE.test(rows[last]!) && rows[last]!.trimEnd().endsWith(line)) return true;
  const upper = upperRule(rows, lower);
  if (upper < 0) return false;
  const inside = rows.slice(upper + 1, lower).filter((row) => !blank(row));
  if (inside.length !== 1) return false;
  const placeholder = PLACEHOLDER_LINE.exec(inside[0]!);
  return placeholder !== null && Number(placeholder[1]) === lineFeeds;
}

/** The composer's only row when it holds nothing: the prompt mark alone. */
const EMPTY_ROW = /^[❯>][ \u00a0]*$/;

/**
 * The composer is ready and holds nothing (peer agents X52, D39): exactly one
 * row between the rules, the prompt mark alone with only a space or U+00A0
 * after it. It reuses the ready rule's reading of the composer. A draft, a
 * blank line typed after the mark and a collapsed paste are not empty. The
 * capture has no cell attributes, so the dim hint Claude Code may draw in an
 * empty composer reads as text and is not empty either: the draft guard then
 * stays until a native turn starts, as before.
 */
export function claudeComposerEmpty(screen: string): boolean {
  if (!claudeComposerReady(screen)) return false;
  const rows = screen.split('\n');
  const lower = lowerRule(rows);
  const inside = rows.slice(upperRule(rows, lower) + 1, lower);
  return inside.length === 1 && EMPTY_ROW.test(inside[0]!);
}

/** The rules the Claude Code control and adapter pass on (X43, and X45 for the capability). */
export const CLAUDE_COMPOSER_RULES: ComposerRules = Object.freeze({
  ready: claudeComposerReady,
  holds: claudeComposerHolds,
  empty: claudeComposerEmpty,
});
