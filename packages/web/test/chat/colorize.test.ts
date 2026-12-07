import { describe, expect, it } from 'vitest';
import {
  CODE_COLOUR_LIMITS,
  codeSource,
  codeTone,
  colourSegments,
  fenceLanguage,
  resolveCodeLanguage,
  withinColourLimits,
  type CodeLanguageInfo,
  type CodeToken,
} from '../../src/features/chat/colorize';

// A few of Monaco's registered languages, in the shape `monaco.languages.getLanguages()` gives.
const languages: CodeLanguageInfo[] = [
  { id: 'plaintext', aliases: ['Plain Text', 'text'], extensions: ['.txt'] },
  { id: 'typescript', aliases: ['TypeScript', 'ts', 'typescript'], extensions: ['.ts', '.tsx'] },
  { id: 'javascript', aliases: ['JavaScript', 'javascript', 'js'], extensions: ['.js', '.mjs'] },
  { id: 'python', aliases: ['Python', 'py'], extensions: ['.py'] },
  { id: 'shell', aliases: ['Shell', 'sh'], extensions: ['.sh', '.bash'] },
  { id: 'powershell', aliases: ['PowerShell', 'powershell', 'ps', 'ps1'], extensions: ['.ps1'] },
  { id: 'cpp', aliases: ['C++', 'Cpp', 'cpp'], extensions: ['.cpp', '.cc', '.h'] },
];

/** The text of the segments in order, which must be the source exactly. */
const joined = (segments: { text: string }[] | null) =>
  segments === null ? null : segments.map((segment) => segment.text).join('');

describe('chat code colouring', () => {
  it('reads the fence language from the class markdown-it writes', () => {
    expect(fenceLanguage('language-ts')).toBe('ts');
    expect(fenceLanguage('foo language-TypeScript')).toBe('TypeScript');
    expect(fenceLanguage('language-c++')).toBe('c++');
    expect(fenceLanguage('')).toBeNull();
    expect(fenceLanguage('language-')).toBeNull();
  });

  it('resolves a fence name by id, alias or extension, ignoring case', () => {
    expect(resolveCodeLanguage('typescript', languages)).toBe('typescript');
    expect(resolveCodeLanguage('TypeScript', languages)).toBe('typescript');
    expect(resolveCodeLanguage('ts', languages)).toBe('typescript');
    expect(resolveCodeLanguage('tsx', languages)).toBe('typescript');
    expect(resolveCodeLanguage('mjs', languages)).toBe('javascript');
    expect(resolveCodeLanguage('bash', languages)).toBe('shell');
    expect(resolveCodeLanguage('zsh', languages)).toBe('shell');
    expect(resolveCodeLanguage('ps1', languages)).toBe('powershell');
    expect(resolveCodeLanguage('C++', languages)).toBe('cpp');
  });

  it('keeps an unknown, missing or plain-text language plain', () => {
    expect(resolveCodeLanguage('not-a-language', languages)).toBeNull();
    expect(resolveCodeLanguage(null, languages)).toBeNull();
    expect(resolveCodeLanguage('', languages)).toBeNull();
    // Plain text is registered, but colouring it would only cost time.
    expect(resolveCodeLanguage('text', languages)).toBeNull();
    expect(resolveCodeLanguage('txt', languages)).toBeNull();
    expect(resolveCodeLanguage('plaintext', languages)).toBeNull();
    expect(resolveCodeLanguage('console', languages)).toBeNull();
    // A name that only looks like an extension of something else is not guessed.
    expect(resolveCodeLanguage('.ts', languages)).toBeNull();
  });

  it('keeps blocks over 2,000 lines or 200 KiB plain', () => {
    expect(CODE_COLOUR_LIMITS).toEqual({ lines: 2000, bytes: 200 * 1024 });
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `x${i}`).join('\n');
    expect(withinColourLimits(lines(2000))).toBe(true);
    expect(withinColourLimits(lines(2001))).toBe(false);
    expect(withinColourLimits(`${lines(2000)}\n`)).toBe(false);
    expect(withinColourLimits('a'.repeat(200 * 1024))).toBe(true);
    expect(withinColourLimits('a'.repeat(200 * 1024 + 1))).toBe(false);
    // Bytes, not characters: 70,000 three-byte characters are over 200 KiB.
    expect(withinColourLimits('€'.repeat(70000))).toBe(false);
    expect(withinColourLimits('€'.repeat(68000))).toBe(true);
  });

  it('drops only the one newline markdown-it adds after the code', () => {
    expect(codeSource('const a = 1;\n')).toBe('const a = 1;');
    expect(codeSource('a\n\n')).toBe('a\n');
    expect(codeSource('no newline')).toBe('no newline');
    expect(codeSource('')).toBe('');
  });

  it('maps token types to the editor theme rules by their first part', () => {
    expect(codeTone('keyword.ts')).toBe('keyword');
    expect(codeTone('keyword.flow.ts')).toBe('keyword');
    expect(codeTone('string.escape.ts')).toBe('string');
    expect(codeTone('type.identifier.ts')).toBe('type');
    expect(codeTone('comment.doc.ts')).toBe('comment');
    expect(codeTone('number.hex')).toBe('number');
    expect(codeTone('number')).toBe('number');
    expect(codeTone('function')).toBe('function');
    expect(codeTone('identifier.ts')).toBeNull();
    expect(codeTone('delimiter.bracket.ts')).toBeNull();
    expect(codeTone('keywords.ts')).toBeNull();
    expect(codeTone('')).toBeNull();
  });

  it('builds coloured segments whose plain text equals the source', () => {
    const source = "const a = 'x';\r\n\tif (a) {}\n\n// done 🎉\rend";
    const tokens: CodeToken[][] = [
      [
        { offset: 0, type: 'keyword.ts' },
        { offset: 5, type: '' },
        { offset: 10, type: 'string.ts' },
        { offset: 13, type: 'delimiter.ts' },
      ],
      [
        { offset: 0, type: '' },
        { offset: 1, type: 'keyword.ts' },
        { offset: 3, type: '' },
      ],
      [],
      [{ offset: 0, type: 'comment.ts' }],
      [{ offset: 0, type: 'identifier.ts' }],
    ];
    const segments = colourSegments(source, tokens);
    expect(joined(segments)).toBe(source);
    expect(segments).toEqual([
      { text: 'const', tone: 'keyword' },
      { text: ' a = ', tone: null },
      { text: "'x'", tone: 'string' },
      { text: ';\r\n\t', tone: null },
      { text: 'if', tone: 'keyword' },
      { text: ' (a) {}\n\n', tone: null },
      { text: '// done 🎉', tone: 'comment' },
      { text: '\rend', tone: null },
    ]);
  });

  it('keeps a trailing newline and empty source as they are', () => {
    expect(joined(colourSegments('a\n', [[{ offset: 0, type: 'keyword' }], []]))).toBe('a\n');
    expect(colourSegments('', [[]])).toEqual([]);
  });

  it('gives no segments when the tokens do not fit the source, so the block stays plain', () => {
    // Another number of lines than the source has.
    expect(colourSegments('a\nb', [[{ offset: 0, type: 'keyword' }]])).toBeNull();
    // An offset past the end of its line.
    expect(colourSegments('ab', [[{ offset: 3, type: 'keyword' }]])).toBeNull();
    // Offsets that go backwards.
    expect(
      colourSegments('abcd', [
        [
          { offset: 2, type: 'keyword' },
          { offset: 1, type: 'string' },
        ],
      ]),
    ).toBeNull();
    // A first token that does not start the line leaves its start plain.
    expect(colourSegments('abcd', [[{ offset: 2, type: 'keyword' }]])).toEqual([
      { text: 'ab', tone: null },
      { text: 'cd', tone: 'keyword' },
    ]);
  });
});
