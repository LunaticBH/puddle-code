import type { PromptAnswer, PromptAnswerTarget } from '../adapter.js';

/**
 * The screen check behind chat prompt answers (roadmap chat-mode 3.10, package
 * C24). The runtime owner reads the agent's visible screen inside its serial
 * command queue and asks this function for the key to type. It answers only
 * when the dialog at the bottom of the screen is provably the prompt the user
 * saw, and refuses at every doubt. The rules:
 *
 * - A fingerprint (the command, first path, URL or pattern the prompt hook
 *   sent) of `FINGERPRINT_CHARS` code points or more may have been cut by the
 *   hook, which adds no marker. A cut fingerprint can only ever equal some
 *   other, shorter command, so it refuses before the screen is read.
 * - The dialog is the text between the nearest top edge (a `╭` border or a
 *   plain rule) above the options and the first option. If any edge further up
 *   the visible screen has a non-blank line between it and that top, the top is
 *   not provably the dialog's own, so the check refuses.
 * - Its first non-blank line is a title naming the same tool. Its last
 *   non-blank line is the question, which must begin "Do you want to", end
 *   with a question mark and hold no shell punctuation.
 * - Everything between the title and the question, without the blank lines at
 *   its start and end, must equal the fingerprint line by line: the same number
 *   of lines, each exactly equal once its ends are trimmed, blank lines in
 *   their place. Spaces inside a line are never collapsed.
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
 * sits under a top border or a plain rule, and how it shows a long command or
 * a path (whole, relative to the worktree, or only by name). A dialog that
 * draws a description between the command and the question refuses: until R9
 * shows how a description is drawn, and the hook sends it, that dialog is
 * answered in the terminal. A command long enough to push the real top of its
 * dialog off the visible rows also stays open for R9: the nearest edge is then
 * one the command drew itself. It needs the owner to hold an older prompt whose
 * close and whose successor's open were both lost. The shapes come from Claude
 * Code's documentation and the plan's survey. Until R9 runs, every doubt
 * refuses: the browser then offers Answer in terminal.
 *
 * Refusals: `not_on_screen` only when the idle composer is at the bottom,
 * `other_dialog` when a dialog is there but it is not provably this prompt, and
 * `unchecked` when the screen or the prompt gives nothing to check, including a
 * bottom of the screen this parser cannot read. Only `not_on_screen` lets the
 * owner end the prompt.
 */

/** The dialog title Claude shows for each tool (R9, unconfirmed). Others use the tool's name. */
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
const EDGE_ONLY = /^[\s╭╮╰╯─━│┃|]*$/;
const TOP_EDGE = /^\s*(?:╭|[─━]{8,}\s*$)/;
/** The dialog's question (R9, unconfirmed wording), with no shell punctuation in it. */
const QUESTION = /^Do you want to[^$`();&|<>]*\?$/;

/** One screen line without the dialog's side borders. */
function inner(line: string): string {
  return line
    .replace(/^\s*[│┃|]\s?/, '')
    .replace(/\s*[│┃|]\s*$/, '')
    .trim();
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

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
  const whole = inset(target.fingerprint.split('\n').map((line) => line.trim()));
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

function titleMatches(title: string, toolName: string): boolean {
  const known = TITLES[toolName];
  if (known) return known.test(title);
  const escaped = toolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^A-Za-z0-9_])${escaped}(?:$|[^A-Za-z0-9_])`).test(title);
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
  // A command, or another dialog's body, can draw a rule and text of its own.
  // If any edge further up has text between it and the chosen top, that top is
  // not provably this dialog's, whatever the text says.
  for (let index = top - 1; index >= 0; index--)
    if (TOP_EDGE.test(raw[index]!) && lines.slice(index + 1, top).some((line) => line !== ''))
      return { refused: 'unchecked' };

  const body = lines.slice(top + 1, first);
  const titleAt = body.findIndex((line) => line !== '');
  if (titleAt < 0 || !titleMatches(body[titleAt]!, target.toolName))
    return { refused: 'other_dialog' };
  // The question is the last non-blank line above the options.
  let questionAt = body.length - 1;
  while (questionAt > titleAt && body[questionAt] === '') questionAt--;
  if (questionAt <= titleAt || !QUESTION.test(body[questionAt]!)) return { refused: 'unchecked' };
  // Everything between the title and the question is the command or path. It
  // must equal the fingerprint line by line, so a longer command, a second
  // command line or a description never matches.
  const shown = inset(body.slice(titleAt + 1, questionAt));
  if (shown.length === 0 || !shownForms(target).some((form) => sameLines(form, shown)))
    return { refused: 'other_dialog' };

  const wanted = options.filter((option) =>
    choice === 'approve' ? option.label === 'Yes' : /^No\b/.test(option.label),
  );
  if (wanted.length !== 1) return { refused: 'other_dialog' };
  return { keys: String(wanted[0]!.digit) };
}
