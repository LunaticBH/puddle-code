/**
 * Synthetic Claude Code permission dialogues, shared by the prompt answer check
 * (`claude-code/prompt-dialog.test.ts`, chat-mode C24) and the composer rules
 * (`claude-code/composer-screen.test.ts`, peer agents X43). They are guesses at
 * the layout built from Claude Code's documentation (fact R9, unconfirmed), so
 * they pin the matchers' rules, not Claude's drawing.
 */

/** A boxed dialogue with a title, body lines, the question and its options. */
export function boxed(
  title: string,
  body: string[],
  options: string[],
  above: string[] = [],
): string {
  const width = 70;
  const row = (text: string) => `│ ${text.padEnd(width - 4)} │`;
  return [
    ...above,
    '',
    `╭${'─'.repeat(width - 2)}╮`,
    row(title),
    row(''),
    ...body.map((line) => row(`  ${line}`)),
    row(''),
    row('Do you want to proceed?'),
    ...options.map((option, index) => row(`${index === 0 ? '❯' : ' '} ${option}`)),
    `╰${'─'.repeat(width - 2)}╯`,
    '',
  ].join('\n');
}

/** The same dialogue under a plain rule, with no side borders. */
export function ruled(title: string, body: string[]): string {
  return [
    '',
    '─'.repeat(70),
    ` ${title}`,
    '',
    ...body.map((line) => `   ${line}`),
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No, and tell Claude what to do differently (esc)',
  ].join('\n');
}

export const BASH_OPTIONS = [
  '1. Yes',
  "2. Yes, and don't ask again for npm run commands in /work/project",
  '3. No, and tell Claude what to do differently (esc)',
];
