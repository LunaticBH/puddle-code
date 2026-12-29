import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CLAUDE_COMPOSER_RULES,
  COMPOSER_FOOTER_LINES,
  claudeComposerEmpty,
  claudeComposerHolds,
  claudeComposerReady,
} from '../../../src/agents/claude-code/composer-screen.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { BASH_OPTIONS, boxed, ruled } from '../../helpers/claude-prompt-screens.js';

/**
 * Claude Code's composer rules (peer agents X43, D32). The screens are written
 * by hand in the shape real run 2 recorded for Claude Code 2.1.303 in a 120x32
 * terminal on Windows (XF25): an upper rule, the composer, a lower rule, a
 * status row with the model name and a last row with the mode line, or the hint
 * `paste again to expand` while a paste shows as one placeholder line. Every
 * prompt text, status row and notice below is made up. The capture trims the
 * spaces at the end of each row, so an empty composer may read as the bare
 * mark. Real run 3 showed the mark is followed by U+00A0, not a space, for an
 * empty composer, greyed suggestion text and the placeholder alike (X49), so
 * the fixtures draw U+00A0 and each rule keeps one case with a plain space.
 * Each row is its own line here, as the control reads the rows as drawn.
 */
const WIDTH = 120;
const ROWS = 32;
const RULE = '─'.repeat(WIDTH);
const STATUS = '  example-model · ~/work/project';
const MODE = '  ⏵⏵ auto mode on (shift+tab to cycle)';
const HINT = '  paste again to expand';
const marker = () => `[puddle-turn:${randomUUID()}]`;

/** The bottom of the screen: what lies above, the two rules round `inside`, then the footer. */
function screen(
  inside: string[],
  options: { above?: string[]; footer?: string[]; upper?: boolean } = {},
): string {
  const rows = [
    ...(options.above ?? []),
    ...(options.upper === false ? [] : [RULE]),
    ...inside,
    RULE,
    ...(options.footer ?? [STATUS, MODE]),
  ];
  // The owner reads the last 32 rows, and a short screen starts with blank rows.
  const padded = [...Array<string>(Math.max(0, ROWS - rows.length)).fill(''), ...rows];
  return padded.slice(-ROWS).join('\n');
}

/** A hand-drawn organisation notice above the composer, a box Claude Code may show. */
const NOTICE = [
  `╭${'─'.repeat(60)}╮`,
  `│ ${'Your organisation has set a usage notice for this workspace.'.padEnd(58)} │`,
  `╰${'─'.repeat(60)}╯`,
];

/**
 * SYNTHETIC, not recorded: a guess at Claude Code's folder trust dialogue,
 * until XF28 records the real one. It sits under a plain rule with numbered
 * options and a hint line, as the permission dialogues do.
 */
const SYNTHETIC_TRUST = [
  '',
  RULE,
  ' Accessing workspace:',
  '',
  ' /work/project',
  '',
  ' Is this a project you created or one you trust? Claude Code will be able to read and run files here.',
  '',
  ' ❯ 1. Yes, I trust this folder',
  '   2. No, exit',
  '',
  ' Enter to confirm · Esc to cancel',
].join('\n');

describe('Claude Code composer is ready (X43)', () => {
  it('reads an empty composer as ready, with or without the space after its mark', () => {
    expect(claudeComposerReady(screen(['❯']))).toBe(true);
    // As Claude Code 2.1.303 draws it: the mark and U+00A0 (X49).
    expect(claudeComposerReady(screen(['❯\u00a0']))).toBe(true);
    expect(claudeComposerReady(screen(['>\u00a0']))).toBe(true);
    expect(claudeComposerReady(screen(['❯ ']))).toBe(true);
    expect(claudeComposerReady(screen(['> ']))).toBe(true);
    // Another space-like character after the mark is not the recorded form.
    expect(claudeComposerReady(screen(['❯\tText']))).toBe(false);
    expect(claudeComposerReady(screen(['❯\u2003Text']))).toBe(false);
    // Greyed suggestion text cannot be told from a draft in plain text: the
    // control's dirty flag covers a typed draft.
    expect(claudeComposerReady(screen(['❯\u00a0Try "explain this file"']))).toBe(true);
  });

  it('reads a composer under an organisation notice box as ready', () => {
    expect(claudeComposerReady(screen(['❯'], { above: ['● Done.', '', ...NOTICE, ''] }))).toBe(
      true,
    );
  });

  it('reads a composer under a reply holding a numbered list as ready', () => {
    const above = ['● Two options:', '', '  1. foo', '  2. bar', ''];
    expect(claudeComposerReady(screen(['❯'], { above }))).toBe(true);
    // Unindented and with a cursor mark, still above the upper rule.
    expect(claudeComposerReady(screen(['❯'], { above: ['❯ 1. foo', '  2. bar'] }))).toBe(true);
  });

  it('refuses the permission dialogue fixtures of the prompt answer tests', () => {
    const dialogues = [
      boxed('Bash command', ['npm run deploy-secret-step'], BASH_OPTIONS),
      boxed('Bash command', ['npm test'], BASH_OPTIONS, ['● Running the tests.']),
      ruled('Bash command', ['npm run deploy-secret-step']),
      ruled('Read file', ['/work/project/README.md']),
    ];
    for (const dialogue of dialogues) expect(claudeComposerReady(dialogue)).toBe(false);
    // A composer still drawn above the dialogue is not the bottom block.
    expect(claudeComposerReady(`${screen(['❯'])}\n${ruled('Bash command', ['ls'])}`)).toBe(false);
  });

  it('refuses a trust dialogue (synthetic until XF28)', () => {
    expect(claudeComposerReady(SYNTHETIC_TRUST)).toBe(false);
    const boxedTrust = boxed(
      'Accessing workspace:',
      ['/work/project'],
      ['1. Yes, I trust this folder', '2. No, exit'],
    );
    expect(claudeComposerReady(boxedTrust)).toBe(false);
  });

  it('refuses an option line between the rules, with or without its cursor', () => {
    expect(claudeComposerReady(screen(['❯\u00a01. Yes']))).toBe(false);
    expect(claudeComposerReady(screen(['❯', '  2. No']))).toBe(false);
    expect(claudeComposerReady(screen(['> 1. Yes', '  2. No']))).toBe(false);
  });

  it('refuses a box other than the composer between the rules', () => {
    expect(claudeComposerReady(screen(['❯', ...NOTICE]))).toBe(false);
    expect(claudeComposerReady(screen([...NOTICE, '❯']))).toBe(false);
  });

  it('refuses a block whose first line is not the prompt mark', () => {
    expect(claudeComposerReady(screen(['Some text between two rules']))).toBe(false);
    expect(claudeComposerReady(screen(['  ❯']))).toBe(false);
    expect(claudeComposerReady(screen([]))).toBe(false);
  });

  it('refuses a screen with no lower rule', () => {
    expect(claudeComposerReady(['● Welcome', '', RULE, '❯'].join('\n'))).toBe(false);
    expect(claudeComposerReady(['● Welcome', '', '❯', STATUS].join('\n'))).toBe(false);
    expect(claudeComposerReady('')).toBe(false);
  });

  it('refuses a composer whose upper rule is outside the capture', () => {
    expect(claudeComposerReady(screen(['❯'], { upper: false }))).toBe(false);
  });

  it('refuses a composer still holding a placeholder or a marker line from an earlier paste', () => {
    expect(
      claudeComposerReady(
        screen(['❯\u00a0[Pasted text #1 +21 lines]'], { footer: [STATUS, HINT] }),
      ),
    ).toBe(false);
    expect(claudeComposerReady(screen(['❯\u00a0Question', '', `  ${marker()}`]))).toBe(false);
    expect(claudeComposerReady(screen([`❯\u00a0${marker()}`]))).toBe(false);
  });

  it(`allows at most ${COMPOSER_FOOTER_LINES} footer lines, and only footer lines`, () => {
    expect(COMPOSER_FOOTER_LINES).toBe(3);
    expect(claudeComposerReady(screen(['❯'], { footer: [STATUS, MODE, '  hint'] }))).toBe(true);
    expect(claudeComposerReady(screen(['❯'], { footer: [STATUS, '', MODE, '', ''] }))).toBe(true);
    expect(claudeComposerReady(screen(['❯'], { footer: [STATUS, MODE, '  a', '  b'] }))).toBe(
      false,
    );
    expect(claudeComposerReady(screen(['❯'], { footer: [STATUS, '  ❯ 1. Yes'] }))).toBe(false);
    expect(claudeComposerReady(screen(['❯'], { footer: [STATUS, '  2. No'] }))).toBe(false);
    expect(claudeComposerReady(screen(['❯'], { footer: [STATUS, `╰${'─'.repeat(20)}╯`] }))).toBe(
      false,
    );
    expect(claudeComposerReady(screen(['❯'], { footer: [STATUS, '━━━━━━━━'] }))).toBe(false);
  });
});

describe('Claude Code composer holds the ask (X43)', () => {
  it('is true with the marker as the composer last line', () => {
    const line = marker();
    expect(claudeComposerHolds(screen(['❯ What is two and two?', '', `  ${line}`]), line, 2)).toBe(
      true,
    );
    // The full form does not depend on the line feed count.
    expect(
      claudeComposerHolds(screen(['❯\u00a0What is two and two?', '', `  ${line}`]), line, 7),
    ).toBe(true);
  });

  it('is true for a pasted numbered list ending with the marker', () => {
    const line = marker();
    const inside = ['❯\u00a0Please check:', '  1. foo', '  2. bar', '', `  ${line}`];
    expect(claudeComposerHolds(screen(inside), line, 4)).toBe(true);
  });

  it('is true for a 60-line paste on a 120x32 screen whose upper rule is outside the capture', () => {
    const line = marker();
    const paste = Array.from({ length: 60 }, (_, index) =>
      index === 0 ? `❯\u00a0Line ${index + 1} of the task` : `  Line ${index + 1} of the task`,
    );
    const shown = screen([...paste, '', `  ${line}`]);
    expect(shown.split('\n')).toHaveLength(ROWS);
    expect(shown).not.toContain(`${RULE}\n❯`);
    expect(claudeComposerHolds(shown, line, 61)).toBe(true);
    expect(claudeComposerReady(shown)).toBe(false);
  });

  it('is false with the marker only above the composer, in its middle or wrapped across rows', () => {
    const line = marker();
    const above = ['❯\u00a0What is two and two?', '', `  ${line}`, '', '● Four.', ''];
    expect(claudeComposerHolds(screen(['❯'], { above }), line, 2)).toBe(false);
    expect(
      claudeComposerHolds(screen(['❯\u00a0Question', `  ${line}`, '  more text']), line, 2),
    ).toBe(false);
    const cut = line.length - 12;
    expect(
      claudeComposerHolds(
        screen(['❯\u00a0Question', '', `  ${line.slice(0, cut)}`, line.slice(cut)]),
        line,
        2,
      ),
    ).toBe(false);
  });

  it('is false with an option line or a box between the marker and the lower rule', () => {
    const line = marker();
    expect(
      claudeComposerHolds(screen(['❯\u00a0Question', '', `  ${line}`, '  1. Yes']), line, 2),
    ).toBe(false);
    expect(
      claudeComposerHolds(screen(['❯\u00a0Question', '', `  ${line}`, ...NOTICE]), line, 2),
    ).toBe(false);
  });

  it('is true for the recorded placeholder with the line feed count and the hint on a footer row', () => {
    const shown = screen(['❯ [Pasted text #1 +21 lines]'], { footer: [STATUS, HINT] });
    expect(claudeComposerHolds(shown, marker(), 21)).toBe(true);
    // A later paste of the same chat carries a higher number.
    const later = screen(['❯\u00a0[Pasted text #3 +21 lines]'], { footer: [STATUS, MODE] });
    expect(claudeComposerHolds(later, marker(), 21)).toBe(true);
  });

  it('holds the placeholder drawn with U+00A0 after the mark only for its own count (X49)', () => {
    const shown = screen(['❯\u00a0[Pasted text #1 +21 lines]'], { footer: [STATUS, HINT] });
    expect(claudeComposerHolds(shown, marker(), 21)).toBe(true);
    expect(claudeComposerHolds(shown, marker(), 20)).toBe(false);
    // Two separators, or another space-like character, are another form.
    const doubled = screen(['❯\u00a0 [Pasted text #1 +21 lines]'], { footer: [STATUS, HINT] });
    expect(claudeComposerHolds(doubled, marker(), 21)).toBe(false);
    const tab = screen(['❯\t[Pasted text #1 +21 lines]'], { footer: [STATUS, HINT] });
    expect(claudeComposerHolds(tab, marker(), 21)).toBe(false);
  });

  it('is false for a placeholder in any other form', () => {
    const hold = (inside: string[], lineFeeds = 21, upper = true) =>
      claudeComposerHolds(screen(inside, { footer: [STATUS, HINT], upper }), marker(), lineFeeds);
    expect(hold(['❯\u00a0[Pasted text #1 +21 lines]'], 20)).toBe(false);
    expect(hold(['❯\u00a0Read this [Pasted text #1 +21 lines]'])).toBe(false);
    expect(hold(['❯\u00a0[Pasted text #1 +21 lines] and answer'])).toBe(false);
    expect(hold(['❯\u00a0[Pasted text #1 +21 lines][Pasted text #2 +21 lines]'])).toBe(false);
    expect(hold(['❯\u00a0[Pasted text #1 +21 lines] [Pasted text #2 +21 lines]'])).toBe(false);
    expect(hold(['❯\u00a0[Pasted text #1 +21 lines]', '  second line'])).toBe(false);
    expect(hold(['❯\u00a0[Pasted text #1 +21 lines]', '  1. Yes'])).toBe(false);
    expect(hold(['❯\u00a0[Pasted text #1 +21 lines]'], 21, false)).toBe(false);
    expect(hold(['❯\u00a0[Pasted text +21 lines]'])).toBe(false);
    expect(hold(['  [Pasted text #1 +21 lines]'])).toBe(false);
  });

  it('allows three footer rows in either form and refuses four or an option line below', () => {
    const line = marker();
    const full = ['❯\u00a0Question', '', `  ${line}`];
    const placeholder = ['❯\u00a0[Pasted text #1 +3 lines]'];
    for (const [inside, lineFeeds] of [
      [full, 2],
      [placeholder, 3],
    ] as const) {
      const hold = (footer: string[]) =>
        claudeComposerHolds(screen([...inside], { footer }), line, lineFeeds);
      expect(hold([STATUS, MODE, HINT])).toBe(true);
      expect(hold([STATUS, MODE, HINT, '  more'])).toBe(false);
      expect(hold([STATUS, '  ❯ 1. Yes'])).toBe(false);
      expect(hold([STATUS, '  2. No'])).toBe(false);
    }
  });

  it('is false on a screen with no lower rule or a blank one', () => {
    const line = marker();
    expect(claudeComposerHolds(['❯\u00a0Question', '', `  ${line}`].join('\n'), line, 2)).toBe(
      false,
    );
    expect(claudeComposerHolds('', line, 2)).toBe(false);
  });
});

describe('Claude Code composer is empty (X52)', () => {
  it('reads the prompt mark alone as empty, with or without the space after it', () => {
    expect(claudeComposerEmpty(screen(['❯']))).toBe(true);
    expect(claudeComposerEmpty(screen(['❯\u00a0']))).toBe(true);
    expect(claudeComposerEmpty(screen(['❯ ']))).toBe(true);
    expect(claudeComposerEmpty(screen(['>\u00a0']))).toBe(true);
    expect(claudeComposerEmpty(screen(['❯'], { above: ['● Done.', '', ...NOTICE, ''] }))).toBe(
      true,
    );
  });

  it('reads a draft as not empty', () => {
    expect(claudeComposerEmpty(screen(['❯\u00a0half a thought']))).toBe(false);
    expect(claudeComposerEmpty(screen(['❯\u00a0first line', '  second line']))).toBe(false);
    // A blank line typed after the mark is still the owner's text.
    expect(claudeComposerEmpty(screen(['❯\u00a0', '']))).toBe(false);
  });

  it('reads a dim hint as not empty, since plain text cannot tell it from a draft', () => {
    expect(claudeComposerEmpty(screen(['❯\u00a0Try "explain this file"']))).toBe(false);
  });

  it('reads a collapsed paste as not empty', () => {
    expect(
      claudeComposerEmpty(
        screen(['❯\u00a0[Pasted text #1 +21 lines]'], { footer: [STATUS, HINT] }),
      ),
    ).toBe(false);
  });

  it('refuses whatever the ready rule refuses', () => {
    expect(claudeComposerEmpty(screen(['❯'], { upper: false }))).toBe(false);
    expect(claudeComposerEmpty(ruled('Bash command', ['ls']))).toBe(false);
    expect(claudeComposerEmpty(SYNTHETIC_TRUST)).toBe(false);
    expect(
      claudeComposerEmpty(screen(['❯\u00a0'], { footer: [STATUS, MODE, HINT, '  more'] })),
    ).toBe(false);
    expect(claudeComposerEmpty('')).toBe(false);
  });
});

describe('Claude Code adapter (X43)', () => {
  it('declares the composer rules as composerScreen', () => {
    expect(CLAUDE_COMPOSER_RULES.ready).toBe(claudeComposerReady);
    expect(CLAUDE_COMPOSER_RULES.holds).toBe(claudeComposerHolds);
    expect(CLAUDE_COMPOSER_RULES.empty).toBe(claudeComposerEmpty);
    expect(claudeCode.composerScreen).toBe(CLAUDE_COMPOSER_RULES);
  });
});
