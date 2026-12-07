import type { PromptAnswer, PromptAnswerTarget } from '../adapter.js';

/**
 * The screen check behind chat prompt answers (roadmap chat-mode 3.10, package
 * C24). The runtime owner reads the agent's visible screen inside its serial
 * command queue and asks this function for the key to type. It answers only
 * when the dialog at the bottom of the screen is the prompt the user saw: its
 * title names the same tool, the text inside the dialog shows the prompt's
 * fingerprint (the command, first path, URL or pattern the prompt hook sent),
 * and its options hold a plain "Yes" (approve) or an option starting "No"
 * (deny). It never picks "Yes, and don't ask again", which saves a lasting rule.
 *
 * Unconfirmed, fact R9, nothing here was checked against a real Claude Code
 * session and no version is pinned: the option lines and their order, that a
 * lone digit picks an option without Enter, that the highlighted option uses
 * `❯`, the dialog titles in `TITLES`, that the dialog sits under a top border
 * or a plain rule, and how it shows a long command or a path (whole, relative to
 * the worktree, or only by name). The shapes come from Claude Code's
 * documentation and the plan's survey. Until R9 runs, every doubt refuses: the
 * browser then offers Answer in terminal.
 *
 * Refusals: `not_on_screen` when no dialog is at the bottom (the idle composer
 * is there, or nothing option-shaped), `other_dialog` when a dialog is there but
 * it is not provably this prompt, and `unchecked` when the screen or the prompt
 * gives nothing to check.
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

/** `form` appears in `text` starting a word, so `src/a.ts` never matches `/x/src/a.ts`. */
function shows(text: string, form: string): boolean {
  for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + 1))
    if (at === 0 || text[at - 1] === ' ') return true;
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
  if (!squash(target.fingerprint) || !target.toolName || !screen.trim())
    return { refused: 'unchecked' };
  const lines = screen.split('\n').map(inner);
  const raw = screen.split('\n');

  // The bottom of the screen: past blank and border lines, at most a few hints,
  // then the dialog's last option. The idle composer there means no dialog.
  let last = -1;
  let footer = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (EDGE_ONLY.test(raw[index]!) || line === '') continue;
    if (OPTION.test(line)) {
      last = index;
      break;
    }
    if (COMPOSER.test(line) || ++footer > FOOTER_LINES) return { refused: 'not_on_screen' };
  }
  if (last < 0) return { refused: 'not_on_screen' };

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
  const body = lines.slice(top + 1, first).filter((line) => line !== '');
  const title = body[0];
  if (title === undefined || !titleMatches(title, target.toolName))
    return { refused: 'other_dialog' };
  const text = squash(body.join(' '));
  if (!shownForms(target.fingerprint, target.cwd).some((form) => shows(text, form)))
    return { refused: 'other_dialog' };

  const wanted = options.filter((option) =>
    choice === 'approve' ? option.label === 'Yes' : /^No\b/.test(option.label),
  );
  if (wanted.length !== 1) return { refused: 'other_dialog' };
  return { keys: String(wanted[0]!.digit) };
}
