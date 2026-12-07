import type { PromptAnswer, PromptAnswerTarget } from '../adapter.js';

/**
 * The screen check behind chat prompt answers (roadmap chat-mode 3.10, package
 * C24). The runtime owner reads the agent's visible screen inside its serial
 * command queue and asks this function for the key to type. It answers only
 * when the dialog at the bottom of the screen is the prompt the user saw: its
 * title names the same tool, the block of lines under the title (up to the next
 * blank line) equals the prompt's fingerprint (the command, first path, URL or
 * pattern the prompt hook sent) as a whole, and its options hold a plain "Yes"
 * (approve) or an option starting "No" (deny). It never picks "Yes, and don't
 * ask again", which saves a lasting rule.
 *
 * Unconfirmed, fact R9, nothing here was checked against a real Claude Code
 * session and no version is pinned: the option lines and their order, that a
 * lone digit picks an option without Enter, that the highlighted option uses
 * `❯`, the dialog titles in `TITLES`, that the dialog sits under a top border
 * or a plain rule, that the command or path stands alone with a blank line
 * below it, and how it shows a long command or a path (whole, relative to the
 * worktree, or only by name). If Claude draws a description directly below the
 * command, it cannot be told from a second command line, so every answer to
 * that dialog refuses until R9 shows how to tell them apart. A fingerprint is
 * cut at 120 characters, so a longer command never matches either. The shapes
 * come from Claude Code's documentation and the plan's survey. Until R9 runs,
 * every doubt refuses: the browser then offers Answer in terminal.
 *
 * A command can draw a rule, a title and another command as its own text. The
 * nearest edge above the options is then not the dialog's top, so the check
 * refuses whenever a dialog title also heads an edge further up the visible
 * screen. One case stays open for R9: a command long enough to push the real
 * top of its dialog off the visible rows. It needs the owner to hold an older
 * prompt whose close and whose successor's open were both lost.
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

/** One screen line without the dialog's side borders. */
function inner(line: string): string {
  return line
    .replace(/^\s*[│┃|]\s?/, '')
    .replace(/\s*[│┃|]\s*$/, '')
    .trim();
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The fingerprint as the dialog may show it: whole, or relative to the worktree. */
function shownForms(fingerprint: string, cwd: string): string[] {
  const whole = squash(fingerprint);
  const forms = [whole];
  const base = cwd.replace(/[\\/]+$/, '');
  if (base && whole.length > base.length + 1 && whole.startsWith(base)) {
    const separator = whole[base.length];
    if (separator === '/' || separator === '\\') forms.push(whole.slice(base.length + 1));
  }
  return forms;
}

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

/** Whether a line reads as the title of any permission dialog, or of this tool's. */
function dialogTitle(line: string, toolName: string): boolean {
  return Object.values(TITLES).some((title) => title.test(line)) || titleMatches(line, toolName);
}

export function claudePromptAnswer(
  screen: string,
  target: PromptAnswerTarget,
  choice: 'approve' | 'deny',
): PromptAnswer {
  if (!squash(target.fingerprint) || !target.toolName || !screen.trim())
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
  // A command can carry its own rule, title and text, which then stand inside
  // another dialog's body. If a dialog title also heads an edge further up the
  // screen, the nearest edge is not provably this dialog's top.
  for (let index = top - 1; index >= 0; index--) {
    if (!TOP_EDGE.test(raw[index]!)) continue;
    const heading = lines.slice(index + 1, top).find((line) => line !== '');
    if (heading !== undefined && dialogTitle(heading, target.toolName))
      return { refused: 'unchecked' };
  }
  const body = lines.slice(top + 1, first);
  const titleAt = body.findIndex((line) => line !== '');
  if (titleAt < 0 || !titleMatches(body[titleAt]!, target.toolName))
    return { refused: 'other_dialog' };
  // The command or path block: the lines after the title up to the next blank
  // line. It must equal the fingerprint as a whole, so a longer command, a
  // second command line or a description below never matches a shorter one.
  let start = titleAt + 1;
  while (start < body.length && body[start] === '') start++;
  let end = start;
  while (end < body.length && body[end] !== '') end++;
  const block = squash(body.slice(start, end).join(' '));
  if (!block || !shownForms(target.fingerprint, target.cwd).includes(block))
    return { refused: 'other_dialog' };

  const wanted = options.filter((option) =>
    choice === 'approve' ? option.label === 'Yes' : /^No\b/.test(option.label),
  );
  if (wanted.length !== 1) return { refused: 'other_dialog' };
  return { keys: String(wanted[0]!.digit) };
}
