import type { PromptAnswer, PromptAnswerTarget } from '../adapter.js';

/**
 * The screen check behind chat prompt answers (roadmap chat-mode 3.10, package
 * C24). The runtime owner reads the agent's visible screen inside its serial
 * command queue and asks this function for the key to type. It answers only
 * when the dialog at the bottom of the screen is provably the prompt the user
 * saw, and refuses at every doubt. The rules:
 *
 * - Only a tool whose dialog title is pinned in `TITLES` is answered. Every
 *   other tool refuses before the screen is read. A title that more than one
 *   tool's pattern accepts proves no tool, so it refuses: Edit and MultiEdit
 *   share "Edit file" and are answered in the terminal until R9.
 * - A fingerprint (the command, first path, URL or pattern the prompt hook
 *   sent) of `FINGERPRINT_CHARS` code points or more may have been cut by the
 *   hook, which adds no marker. A cut fingerprint can only ever equal some
 *   other, shorter command, so it refuses before the screen is read.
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
 * - Only a boxed dialog loses side borders: exactly one `│` at each end of each
 *   row, the left one in the column of its `╭`. A row without them refuses.
 *   Under a plain rule nothing is removed, so a `|` or `│` that ends a command
 *   line stays part of the command.
 * - Its first non-blank line is the tool's pinned title. Its last non-blank
 *   line is the question, which must begin "Do you want to", end with a
 *   question mark and hold no shell punctuation.
 * - Everything between the title and the question, without the blank lines at
 *   its start and end, must be exactly one line, equal to the one-line
 *   fingerprint. Spaces inside it are never collapsed. It must sit at the
 *   dialog's own inset, two columns right of the title, and may not start or
 *   end with `|`, `│` or `┃`. A command of several lines refuses even when
 *   every line is equal: it cannot be told from a shorter command with a
 *   description below it, and the model writes both.
 * - Only the path tools may show a one-line path relative to the worktree, and
 *   only when the rest neither is empty nor starts with a separator.
 * - Options must run 1, 2, 3 from the top. Approve types the option labelled
 *   exactly "Yes", deny the one option starting "No". It never picks "Yes, and
 *   don't ask again", which saves a lasting rule.
 *
 * Unconfirmed, fact R9, nothing here was checked against a real Claude Code
 * session and no version is pinned: the option lines and their order, that a
 * lone digit picks an option without Enter, that the highlighted option uses
 * `❯`, the dialog titles in `TITLES`, the question's wording, that the dialog
 * sits under a top border or a plain rule at the first column (a boxed row's
 * `│` under its `╭`), that the command sits two columns right of the title on
 * every row including wrapped ones, and how it shows a long command or a path
 * (whole, relative to the worktree, or only by name). A dialog that draws a
 * description between the command and the question refuses: until R9 shows how
 * a description is drawn, and the hook sends it, that dialog is answered in the
 * terminal. A command long enough to push the real top of its dialog off the
 * captured rows also stays open for R9: the column rule assumes a command row
 * below the first captured row never starts at the first column, which holds
 * only while Claude never draws one there itself. That case needs no lost
 * signal: a subagent's dialog sends no open (the hook drops requests with an
 * `agent_id`), and a prompt approved in the terminal stays open until its tool
 * closes. The shapes come from Claude Code's documentation and the plan's
 * survey. Until R9 runs, every doubt refuses: the browser then offers Answer in
 * terminal.
 *
 * Refusals: `not_on_screen` only when the idle composer is at the bottom,
 * `other_dialog` when a dialog is there but it is not provably this prompt, and
 * `unchecked` when the screen or the prompt gives nothing to check, including a
 * bottom of the screen this parser cannot read. Only `not_on_screen` lets the
 * owner end the prompt.
 */

/**
 * The dialog title Claude shows for each tool (R9, unconfirmed). Every other
 * tool refuses until R9 pins its title: a bare tool name proves nothing, since
 * a model-written dialog can show one too.
 */
const TITLES: Readonly<Record<string, RegExp>> = {
  Bash: /^Bash command\b/,
  PowerShell: /^PowerShell command\b/,
  Edit: /^Edit file\b/,
  MultiEdit: /^Edit file\b/,
  Write: /^(?:Create|Write|Overwrite) file\b/,
  NotebookEdit: /^Edit notebook\b/,
  Read: /^Read file\b/,
  WebFetch: /^Fetch\b/,
  WebSearch: /^Web ?search\b/i,
};

/**
 * The prompt hook cuts a fingerprint at this many code points with no marker
 * (`chars(..., 120)` in the hook source in prompt-hooks.ts). Keep the two equal.
 */
export const FINGERPRINT_CHARS = 120;

/** Tools whose fingerprint is a path the dialog may show relative to the worktree. */
const PATH_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Read']);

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
 * The fingerprint as the dialog may show it, line by line: whole, or for a
 * one-line path tool fingerprint, relative to the worktree.
 */
function shownForms(target: PromptAnswerTarget): string[][] {
  const whole = inset(target.fingerprint.split('\n').map(edge));
  const forms = [whole];
  if (!PATH_TOOLS.has(target.toolName) || whole.length !== 1) return forms;
  const path = whole[0]!;
  const base = target.cwd.replace(/[\\/]+$/, '');
  if (!base || !path.startsWith(base)) return forms;
  const separator = path[base.length];
  const rest = path.slice(base.length + 1);
  if ((separator === '/' || separator === '\\') && rest && !/^[\\/]/.test(rest)) forms.push([rest]);
  return forms;
}

const sameLines = (a: string[], b: string[]) =>
  a.length === b.length && a.every((line, index) => line === b[index]);

/**
 * The idle composer: a prompt-marked line that is the first line of its own box,
 * straight under a top edge. A dialog's highlighted option always has the
 * dialog's title and question above it, so it never reads as the composer.
 */
function composerAt(raw: string[], lines: string[], index: number): boolean {
  if (!COMPOSER.test(lines[index]!)) return false;
  for (let above = index - 1; above >= 0; above--) {
    if (TOP_EDGE.test(raw[above]!)) return true;
    if (!EDGE_ONLY.test(raw[above]!)) return false;
  }
  return false;
}

const pinned = (toolName: string) => Object.prototype.hasOwnProperty.call(TITLES, toolName);

/**
 * Whether the fingerprint holds whitespace or escapes whose meaning the screen
 * cannot show: whitespace at the start of any line but the first or at the end
 * of any line but the last, a line ending in a backslash or a backtick, or a
 * heredoc or here-string in a command of more than one line.
 */
function invisibleMeaning(fingerprint: string): boolean {
  // Any whitespace but a space, a tab or a line break, such as a carriage
  // return or a no-break space, may not show and is not a shell separator.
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

/** Leading spaces and tabs of a line, in characters. */
const indent = (line: string) => /^[ \t]*/.exec(line)![0].length;

/**
 * Whether a title line is one that more than one tool's pattern accepts. Such a
 * dialog cannot prove which tool it is for (Edit and MultiEdit share "Edit
 * file" until R9 shows otherwise), so it answers no tool's prompt.
 */
const sharedTitle = (title: string) =>
  Object.values(TITLES).filter((pattern) => pattern.test(title)).length > 1;

/**
 * The dialog's body rows without its own side borders, untrimmed. A dialog
 * under a plain rule has none, so nothing is removed. A boxed dialog's rows
 * must each start with `│` in the column of its `╭` and end with `│`: only
 * those two characters go. Null when a row lacks them.
 */
function bodyRows(raw: string[], top: number, first: number): string[] | null {
  const rows = raw.slice(top + 1, first);
  const corner = raw[top]!.indexOf('╭');
  if (corner < 0 || raw[top]!.slice(0, corner).trim() !== '') return rows;
  const stripped: string[] = [];
  for (const row of rows) {
    const match = /^(\s*)│(.*)│\s*$/.exec(row);
    if (!match || match[1]!.length !== corner) return null;
    stripped.push(match[2]!.trimEnd());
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
  if (titleAt < 0 || !TITLES[target.toolName]!.test(title) || sharedTitle(title))
    return { refused: 'other_dialog' };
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
    !shownForms(target).some((form) => sameLines(form, shown))
  )
    return { refused: 'other_dialog' };

  const wanted = options.filter((option) =>
    choice === 'approve' ? option.label === 'Yes' : /^No\b/.test(option.label),
  );
  if (wanted.length !== 1) return { refused: 'other_dialog' };
  return { keys: String(wanted[0]!.digit) };
}
