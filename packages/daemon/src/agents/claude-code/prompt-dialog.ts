import type { PromptAnswer, PromptAnswerTarget } from '../adapter.js';

/**
 * The screen check behind chat prompt answers (roadmap chat-mode 3.10, package
 * C24). The runtime owner reads the agent's visible screen inside its serial
 * command queue and asks this function for the key to type. It answers only
 * when the dialog at the bottom of the screen is provably the prompt the user
 * saw, and refuses at every doubt.
 *
 * Precondition. The screen alone cannot prove which call a dialog belongs to:
 * the emulator has already consumed any control characters a command held, and
 * a path line carries no file content. So the owner keeps a prompt answerable
 * only while its own record is unambiguous: an open becomes answerable only
 * when nothing else is held, an open that arrives beside another is held as a
 * notice that no close ends (closes are matched by tool and input digest, and
 * two calls can share one) until a turn boundary, a subagent's request is held
 * the same way, and any input written to the agent terminal retires the prompt
 * before it is written. An open becomes answerable only when its fingerprint
 * is the field its card shows, code point for code point. That is not the
 * text the user saw when the field holds a bidi or other format character,
 * which reorders or hides what is drawn, or a strong right-to-left letter,
 * which reorders the neutral characters around it, so such a fingerprint
 * refuses below. Every tool process of the agent holds the signal nonce and could send signals of
 * its own, so the record cannot prove a signal came from the hook. This check
 * is the second line of defence, for a signal that was lost, not the first.
 *
 * The rules:
 *
 * - Only a tool whose dialog title is pinned in `TITLES` is answered: Bash,
 *   PowerShell, Read, WebFetch and WebSearch, and only when the dialog's title
 *   line is exactly that title. The shown line binds only the command, URL,
 *   query or path. The prompt hook sends no fingerprint for a shell call with
 *   any input but `command`, `description` and `timeout` (a sandbox or
 *   background flag, for example), so that call refuses as `unchecked`. A
 *   shell's current directory, left by an earlier `cd`, is not bound either.
 *   Every other tool refuses as `unchecked` before the screen is read. Write,
 *   NotebookEdit, Edit and MultiEdit refuse because their dialog shows a path,
 *   which does not carry the content being written, and the hook's input
 *   digest never reaches the dialog. They are answered in the terminal.
 * - A fingerprint (the command, first path, URL or pattern the prompt hook
 *   sent) of `FINGERPRINT_CHARS` code points or more may have been cut by the
 *   hook, which adds no marker. A cut fingerprint can only ever equal some
 *   other, shorter command, so it refuses before the screen is read.
 * - A fingerprint holding U+FFFD refuses before the screen is read. The hook
 *   writes that character for every control character, a carriage return
 *   included (a command keeps only its tabs and line feeds), and a command
 *   with control characters can move the cursor and redraw its own dialog row.
 * - A fingerprint holding a format character (category Cf: a bidi override or
 *   isolate, a zero-width space or joiner, a soft hyphen), a line or paragraph
 *   separator, or any other default-ignorable character refuses before the
 *   screen is read. Such a character draws nothing of its own, and a bidi
 *   control makes the card show the text in another order than the shell
 *   reads it. xterm keeps it on the cell before it, so the captured row can
 *   still equal the fingerprint.
 * - A fingerprint holding a strong right-to-left letter (Hebrew, Arabic and
 *   the other right-to-left scripts, `RIGHT_TO_LEFT`) refuses before the
 *   screen is read. The card applies the browser's bidi rules with no format
 *   character needed: a neutral such as `>` between two such letters takes
 *   their direction and is mirrored, so `cat א>ב` shows as `cat ב<א`. xterm
 *   draws no bidi, so the dialog still equals the fingerprint.
 * - A screen does not show whitespace at the end of a line, and a shell reads
 *   whitespace at the start of one (an indented heredoc terminator is data).
 *   So a fingerprint refuses before the screen is read when it holds any
 *   whitespace but a space, a tab or a line break (a no-break space is not a
 *   shell separator), when any line but the first starts with whitespace, any
 *   line but the last ends with it, any line ends in a backslash or a
 *   backtick, or a command of several lines holds a heredoc or here-string
 *   (`<<`, `@'`, `@"`). Only spaces and tabs are trimmed at a line's ends.
 * - The dialog is the text between the nearest top edge (a `╭` border or a
 *   plain rule) above the options and the first option. That edge must start
 *   at the first column: a command row carries the dialog's inset, so an
 *   indented edge may be one a command drew after the real top scrolled off.
 *   It may not be the first captured row either: the owner passes the last 32
 *   emulator rows with wrapped rows joined, not the whole visible screen, and
 *   a command row soft-wrapped by the emulator can start that window at the
 *   first column. A real dialog whose top sits exactly there is answered in
 *   the terminal. If any edge further up the captured rows has a non-blank
 *   line between it and that top, the top is not provably the dialog's own, so
 *   it refuses.
 * - Only a boxed dialog loses side borders. Its top edge must end in a `╮`,
 *   and each body row must start with `│` in the column of its `╭` and have
 *   its last `│` in the column of its `╮`, with only spaces after it. Anything
 *   else refuses as `unchecked`. The right-border rule is a partial guard
 *   only: a command whose control characters move the cursor back leaves its
 *   bar out of place, but a cursor-forward sequence can restore the column.
 *   The real defence is the owner's rules above. Under a plain rule nothing is
 *   removed, so a `|` or `│` that ends a command line stays part of the
 *   command.
 * - Its first non-blank line is exactly the tool's pinned title. Its last non-blank
 *   line is the question, which must begin "Do you want to", end with a
 *   question mark and hold no shell punctuation.
 * - Everything between the title and the question, without the blank lines at
 *   its start and end, must be exactly one line, equal to the one-line
 *   fingerprint. Spaces inside it are never collapsed. It must sit at the
 *   dialog's own inset, two columns right of the title, and may not start or
 *   end with `|`, `│` or `┃`. A command of several lines refuses even when
 *   every line is equal: it cannot be told from a shorter command with a
 *   description below it, and the model writes both.
 * - A path is matched whole only, never relative to a folder or by its name.
 * - Options must run 1, 2, 3 from the top. Approve types the option labelled
 *   exactly "Yes", deny the one option starting "No". It never picks "Yes, and
 *   don't ask again", which saves a lasting rule.
 *
 * Unconfirmed, fact R9, nothing here was checked against a real Claude Code
 * session and no version is pinned: the option lines and their order, that a
 * lone digit picks an option without Enter, that the highlighted option uses
 * `❯`, the dialog titles in `TITLES`, the question's wording, that the dialog
 * sits under a top border or a plain rule at the first column (a boxed row's
 * `│` under its `╭` and its last `│` under its `╮`), that the command sits two
 * columns right of the title on every row including wrapped ones, how it shows
 * a long command or a path (whole, relative to some folder, or only by name),
 * which folder a relative path is measured from (it may not be the worktree
 * after a `cd`, so the relative form is never accepted), and whether Claude
 * draws a command's control characters raw, so that the emulator acts on them
 * and leaves no trace in the captured text. A dialog that draws a description
 * between the command and the question refuses: until R9 shows how a
 * description is drawn, and the hook sends it, that dialog is answered in the
 * terminal. A command long enough to push the real top of its dialog off the
 * captured rows also stays open for R9: the column rule assumes a command row
 * below the first captured row never starts at the first column, which holds
 * only while Claude never draws one there itself. The owner's precondition
 * narrows when that matters: a subagent's dialog or a dialog after a key typed
 * in the terminal no longer leaves an answerable prompt behind. The shapes
 * come from Claude Code's documentation and the plan's survey. Until R9 runs,
 * every doubt refuses: the browser then offers Answer in terminal.
 *
 * Refusals: `not_on_screen` only when the idle composer is at the bottom, in a
 * complete box at the first column whose edges line up, with at most two hint
 * lines below it (`composerAt`). Its layout is part of R9 too: a composer
 * drawn without that box never proves a dialog gone, and the prompt stays.
 * `other_dialog` when a dialog is there but it is not provably this prompt, and
 * `unchecked` when the screen or the prompt gives nothing to check, including a
 * bottom of the screen this parser cannot read. Only `not_on_screen` lets the
 * owner end the prompt.
 */

/**
 * The dialog title Claude shows for each tool (R9, unconfirmed), matched as the
 * whole title line: a suffix such as a sandbox note may mark a call the
 * fingerprint does not bind. Only a tool whose one shown line is its command,
 * URL, query or path is here. The prompt hook sends no fingerprint for a shell
 * call with any other input than `command`, `description` and `timeout`, so
 * such a call refuses before the screen is read. Every other tool refuses
 * there too: a bare tool name proves nothing, since a model-written dialog can
 * show one too, and a path line does not carry the content Write,
 * NotebookEdit, Edit or MultiEdit would write. No two patterns accept the same
 * title.
 */
const TITLES: Readonly<Record<string, RegExp>> = {
  Bash: /^Bash command$/,
  PowerShell: /^PowerShell command$/,
  Read: /^Read file$/,
  WebFetch: /^Fetch$/,
  WebSearch: /^Web ?search$/i,
};

/**
 * The prompt hook cuts a fingerprint at this many code points with no marker
 * (`chars(..., 120)` in the hook source in prompt-hooks.ts). Keep the two equal.
 */
export const FINGERPRINT_CHARS = 120;

/**
 * The character the prompt hook writes for every control character (`clean`
 * in the hook source in prompt-hooks.ts).
 */
const CONTROL_MARK = '�';

/** How far above its options a dialog's top edge may be. */
const DIALOG_LINES = 24;
/** Hint lines a dialog may carry below its options, such as "Esc to cancel". */
const FOOTER_LINES = 2;
/** Wrapped label lines allowed between two options. */
const OPTION_GAP = 2;

const OPTION = /^(?:[❯›>]\s*)?([1-9])\.\s+(.+)$/;
const COMPOSER = /^[❯›>](?!\s*[1-9]\.\s)/;
const EDGE_ONLY = /^[\s╭╮╰╯─━│┃]*$/;
const TOP_EDGE = /^\s*(?:╭|[─━]{8,}\s*$)/;
/** The dialog's question (R9, unconfirmed wording), with no shell punctuation in it. */
const QUESTION = /^Do you want to[^$`();&|<>]*\?$/;

/**
 * One screen line without box side borders, for finding the options and the
 * composer only. The dialog's own text is taken by `bodyRows`, which removes
 * borders only from a boxed dialog.
 */
function inner(line: string): string {
  return line
    .replace(/^\s*[│┃]\s?/, '')
    .replace(/\s*[│┃]\s*$/, '')
    .trim();
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * A line without the spaces and tabs at its ends. Only those two are trimmed
 * for the comparison: a shell does not separate words at any other whitespace
 * character, so a no-break space at an edge is part of the command.
 */
const edge = (line: string) => line.replace(/^[ \t]+|[ \t]+$/g, '');

/** Lines with the blank ones at the start and the end dropped. */
function inset(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start] === '') start++;
  while (end > start && lines[end - 1] === '') end--;
  return lines.slice(start, end);
}

/**
 * The fingerprint as the dialog must show it, line by line. A path is matched
 * whole only: which folder Claude measures a relative path from is
 * unconfirmed (R9), and after a `cd` it may not be the worktree.
 */
const shownForm = (target: PromptAnswerTarget): string[] =>
  inset(target.fingerprint.split('\n').map(edge));

const sameLines = (a: string[], b: string[]) =>
  a.length === b.length && a.every((line, index) => line === b[index]);

/**
 * The idle composer: a prompt-marked line that is the first line of Claude's
 * own complete box at the first column. Its top edge `╭─…─╮` and its bottom
 * edge `╰─…─╯` start at the first column, every row between them is `│ … │`
 * with both bars at the corners' columns, only empty box rows sit between the
 * top and the prompt line, and below the bottom edge there are only blank rows
 * and at most `FOOTER_LINES` hint lines. A dialog's highlighted option always
 * has the dialog's title and question above it, a command row carries the
 * dialog's inset and a transcript box is indented, so none of them reads as
 * the composer. A box half redrawn, not yet closed, or closed out of line is
 * not the composer either, and an unreadable bottom keeps the prompt.
 */
function composerAt(raw: string[], lines: string[], index: number): boolean {
  if (!COMPOSER.test(lines[index]!)) return false;
  let top = -1;
  for (let above = index - 1; above >= 0; above--) {
    if (/^╭─*╮\s*$/.test(raw[above]!)) {
      top = above;
      break;
    }
    if (!/^│\s*│\s*$/.test(raw[above]!)) return false;
  }
  if (top < 0) return false;
  const right = raw[top]!.lastIndexOf('╮');
  const boxRow = (row: string) => /^│.*│\s*$/.test(row) && row.lastIndexOf('│') === right;
  for (let row = top + 1; row < raw.length; row++) {
    const text = raw[row]!;
    if (/^╰─*╯\s*$/.test(text)) {
      if (text.lastIndexOf('╯') !== right) return false;
      const after = raw.slice(row + 1).filter((line) => line.trim() !== '');
      return after.length <= FOOTER_LINES && after.every((line) => !EDGE_ONLY.test(line));
    }
    if (!boxRow(text)) return false;
  }
  return false;
}

const pinned = (toolName: string) => Object.prototype.hasOwnProperty.call(TITLES, toolName);

/**
 * Whether the fingerprint holds characters, whitespace or escapes whose meaning
 * the screen or the card cannot show: a format or other default-ignorable
 * character, a strong right-to-left letter, whitespace at the start of any line but the first or at the end
 * of any line but the last, a line ending in a backslash or a backtick, or a
 * heredoc or here-string in a command of more than one line.
 */
function invisibleMeaning(fingerprint: string): boolean {
  // A format character (a bidi override or isolate, a zero-width character)
  // or any other default-ignorable one draws nothing of its own, and a bidi
  // control reorders the text the card shows. xterm keeps it on the cell
  // before it, so the captured row would still equal the fingerprint.
  if (/[\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(fingerprint)) return true;
  // A right-to-left letter reorders the card with no format character: a
  // neutral such as `>` between two takes their direction and is mirrored.
  // xterm draws no bidi, so the dialog still equals the fingerprint.
  if (RIGHT_TO_LEFT.test(fingerprint)) return true;
  // Any whitespace but a space, a tab or a line break, such as a no-break
  // space, may not show and is not a shell separator. The prompt hook sends a
  // carriage return as the control mark, which refuses above.
  if (/[^\S \t\n]/.test(fingerprint)) return true;
  const lines = fingerprint.split('\n');
  const first = lines.findIndex((line) => line.trim() !== '');
  let last = lines.length - 1;
  while (last > first && lines[last]!.trim() === '') last--;
  for (let index = first; index <= last; index++) {
    const line = lines[index]!;
    if (index > first && line !== line.trimStart()) return true;
    if (index < last && line !== line.trimEnd()) return true;
    if (/[\\`]$/.test(line.trimEnd())) return true;
  }
  return last > first && /<<|@['"]/.test(fingerprint);
}

/**
 * The blocks that hold Unicode's strong right-to-left letters (bidi classes R
 * and AL): Hebrew to Arabic Extended-A, the Hebrew and Arabic presentation
 * forms, and the right-to-left ranges beyond the BMP. JavaScript has no bidi
 * class escape. The blocks also hold marks and Arabic digits, which refuse too.
 */
const RIGHT_TO_LEFT =
  /[\u{590}-\u{8ff}\u{fb1d}-\u{fdff}\u{fe70}-\u{feff}\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/** Leading spaces and tabs of a line, in characters. */
const indent = (line: string) => /^[ \t]*/.exec(line)![0].length;

/**
 * The dialog's body rows without its own side borders, untrimmed. A dialog
 * under a plain rule has none, so nothing is removed. A boxed dialog's top edge
 * must end in its `╮`, and each row must start with `│` in the column of its
 * `╭` and have its last `│` in the column of its `╮`, with only spaces after
 * it: only those two characters go. Null when the top or a row breaks this.
 */
function bodyRows(raw: string[], top: number, first: number): string[] | null {
  const rows = raw.slice(top + 1, first);
  const edgeRow = raw[top]!;
  const corner = edgeRow.indexOf('╭');
  if (corner < 0 || edgeRow.slice(0, corner).trim() !== '') return rows;
  const right = edgeRow.lastIndexOf('╮');
  if (right <= corner || edgeRow.slice(right + 1).trim() !== '') return null;
  const stripped: string[] = [];
  for (const row of rows) {
    const match = /^(\s*)│(.*)│\s*$/.exec(row);
    if (!match || match[1]!.length !== corner) return null;
    // A control sequence in a command can move the cursor and leave its row's
    // bar elsewhere. Cursor-forward can restore the column, so this is only a
    // partial guard: the owner's rules are the real defence.
    if (row.lastIndexOf('│') !== right || row.slice(right + 1).trim() !== '') return null;
    stripped.push(row.slice(corner + 1, right).trimEnd());
  }
  return stripped;
}

export function claudePromptAnswer(
  screen: string,
  target: PromptAnswerTarget,
  choice: 'approve' | 'deny',
): PromptAnswer {
  if (
    !squash(target.fingerprint) ||
    Array.from(target.fingerprint).length >= FINGERPRINT_CHARS ||
    !target.toolName ||
    !pinned(target.toolName) ||
    target.fingerprint.includes(CONTROL_MARK) ||
    invisibleMeaning(target.fingerprint) ||
    !screen.trim()
  )
    return { refused: 'unchecked' };
  const lines = screen.split('\n').map(inner);
  const raw = screen.split('\n');

  // The bottom of the screen: past blank and border lines, at most a few hints,
  // then the dialog's last option. Only the idle composer there proves that no
  // dialog is up. Anything else unreadable keeps the prompt: a dialog laid out
  // differently, or half redrawn, must never read as gone.
  let last = -1;
  let footer = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (EDGE_ONLY.test(raw[index]!) || line === '') continue;
    if (OPTION.test(line)) {
      last = index;
      break;
    }
    if (composerAt(raw, lines, index)) return { refused: 'not_on_screen' };
    if (++footer > FOOTER_LINES) return { refused: 'unchecked' };
  }
  if (last < 0) return { refused: 'unchecked' };

  // The option block, upward, allowing a wrapped label between two options.
  const options: Array<{ index: number; digit: number; label: string }> = [];
  let gap = 0;
  for (let index = last; index >= 0; index--) {
    const match = OPTION.exec(lines[index]!);
    if (match) {
      options.unshift({ index, digit: Number(match[1]), label: squash(match[2]!) });
      gap = 0;
    } else if (++gap > OPTION_GAP) break;
  }
  if (options.length < 2 || options.some((option, at) => option.digit !== at + 1))
    return { refused: 'unchecked' };

  // The dialog's own text: from its top edge down to its first option.
  const first = options[0]!.index;
  let top = -1;
  for (let index = first - 1; index >= Math.max(0, first - DIALOG_LINES); index--)
    if (TOP_EDGE.test(raw[index]!)) {
      top = index;
      break;
    }
  if (top < 0) return { refused: 'unchecked' };
  // A dialog's own top edge starts at the first column. Every command row
  // carries the dialog's inset, so an indented edge may be one a command drew
  // after the dialog's real top scrolled off the visible rows.
  if (indent(raw[top]!) > 0) return { refused: 'unchecked' };
  // The first captured row may be the column-0 continuation of a soft-wrapped
  // command row whose start lies above the captured window (the emulator joins
  // a wrapped row to the one before it only inside the window), so it never
  // proves a top.
  if (top === 0) return { refused: 'unchecked' };
  // A command, or another dialog's body, can draw a rule and text of its own.
  // If any edge further up has text between it and the chosen top, that top is
  // not provably this dialog's, whatever the text says.
  for (let index = top - 1; index >= 0; index--)
    if (TOP_EDGE.test(raw[index]!) && raw.slice(index + 1, top).some((line) => line.trim() !== ''))
      return { refused: 'unchecked' };

  const rows = bodyRows(raw, top, first);
  if (!rows) return { refused: 'unchecked' };
  const body = rows.map((row) => row.trim());
  const titleAt = body.findIndex((line) => line !== '');
  const title = body[titleAt] ?? '';
  if (titleAt < 0 || !TITLES[target.toolName]!.test(title)) return { refused: 'other_dialog' };
  // The question is the last non-blank line above the options.
  let questionAt = body.length - 1;
  while (questionAt > titleAt && body[questionAt] === '') questionAt--;
  if (questionAt <= titleAt || !QUESTION.test(body[questionAt]!)) return { refused: 'unchecked' };
  // Everything between the title and the question is the command or path. It
  // must be one line and equal the fingerprint, so a longer command, a second
  // command line or a description never matches. A command of several lines
  // cannot be told from a shorter command with a description below it, so it
  // refuses even when every line is equal. Every line sits at the dialog's own
  // inset, two columns right of its title, and no line starts or ends with a
  // bar that a border could hide.
  const shownRows = rows.slice(titleAt + 1, questionAt);
  const shown = inset(shownRows.map(edge));
  const written = shownRows.filter((row) => edge(row) !== '');
  const inside = indent(rows[titleAt]!) + 2;
  if (
    shown.length !== 1 ||
    written.some((row) => indent(row) !== inside) ||
    shown.some((line) => /^[│┃|]|[│┃|]$/.test(line)) ||
    !sameLines(shownForm(target), shown)
  )
    return { refused: 'other_dialog' };

  const wanted = options.filter((option) =>
    choice === 'approve' ? option.label === 'Yes' : /^No\b/.test(option.label),
  );
  if (wanted.length !== 1) return { refused: 'other_dialog' };
  return { keys: String(wanted[0]!.digit) };
}
