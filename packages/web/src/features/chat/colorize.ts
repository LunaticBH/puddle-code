/**
 * Colouring for code blocks in the chat (chat-mode C14, roadmap 3.7). A block
 * renders as plain text at once and is coloured later by Monaco's own
 * tokenisers, loaded with the editor's chunk only when a block with a known
 * language comes near the screen. No other highlighter.
 *
 * Monaco's `colorize` HTML rewrites whitespace and special characters, so its
 * markup is never shown. Its tokens only mark where each coloured run starts,
 * and every run's text is cut from the source itself, so the coloured block
 * reads and copies exactly as the plain one. The runs take the editor theme's
 * rules (`monacoThemeFrom` in `lib/appearance/theme.ts`) as CSS classes in
 * `chat.css`, so the colours follow the theme tokens with no new palette.
 *
 * Everything but `colourCode` is pure, so it is tested without a DOM.
 */

/** Blocks larger than this stay plain: colouring them would hold up the page. */
export const CODE_COLOUR_LIMITS = { lines: 2000, bytes: 200 * 1024 } as const;

/** A language as `monaco.languages.getLanguages()` lists it. */
export interface CodeLanguageInfo {
  id: string;
  aliases?: string[];
  extensions?: string[];
}

/** Where one token starts in its line, and its type, as `monaco.editor.tokenize` gives it. */
export interface CodeToken {
  offset: number;
  type: string;
}

/** The editor theme's rules, the only token types the chat colours. */
export type CodeTone = 'comment' | 'string' | 'number' | 'keyword' | 'type' | 'function';

/** One run of a coloured block. The runs' texts joined are the source exactly. */
export interface CodeSegment {
  text: string;
  tone: CodeTone | null;
}

const TONES: ReadonlySet<string> = new Set<CodeTone>([
  'comment',
  'string',
  'number',
  'keyword',
  'type',
  'function',
]);

// Names models write for output or prose. Colouring them would only cost time.
const PLAIN_NAMES: ReadonlySet<string> = new Set([
  'text',
  'txt',
  'plain',
  'plaintext',
  'console',
  'output',
  'terminal',
]);

// Common fence names Monaco lists under no id, alias or extension.
const EXTRA_NAMES: Readonly<Record<string, string>> = {
  zsh: 'shell',
  golang: 'go',
  objc: 'objective-c',
};

const LINE_BREAK = /\r\n|\r|\n/g;

/** The fence's language from the `language-<name>` class markdown-it writes, or null. */
export function fenceLanguage(className: string): string | null {
  for (const name of className.split(/\s+/)) {
    if (name.startsWith('language-') && name.length > 'language-'.length)
      return name.slice('language-'.length);
  }
  return null;
}

/**
 * The Monaco language a fence names, by id, alias or file extension, ignoring
 * case. Null for no name, plain text and anything Monaco does not know, which
 * then stays plain. Nothing is guessed from the code itself.
 */
export function resolveCodeLanguage(
  name: string | null,
  languages: readonly CodeLanguageInfo[],
): string | null {
  const wanted = name?.trim().toLowerCase() ?? '';
  if (!wanted || wanted.startsWith('.') || PLAIN_NAMES.has(wanted)) return null;
  const known = (id: string | undefined) =>
    id !== undefined && id !== 'plaintext' && languages.some((language) => language.id === id)
      ? id
      : null;
  const lower = (values: string[] | undefined) => (values ?? []).map((v) => v.toLowerCase());
  return (
    known(languages.find((language) => language.id.toLowerCase() === wanted)?.id) ??
    known(languages.find((language) => lower(language.aliases).includes(wanted))?.id) ??
    known(languages.find((language) => lower(language.extensions).includes(`.${wanted}`))?.id) ??
    known(EXTRA_NAMES[wanted])
  );
}

/** Whether a block is small enough to colour: at most 2,000 lines and 200 KiB of UTF-8. */
export function withinColourLimits(source: string): boolean {
  const { lines, bytes } = CODE_COLOUR_LIMITS;
  if (source.length > bytes) return false;
  if (source.length * 3 > bytes && new TextEncoder().encode(source).length > bytes) return false;
  return (source.match(LINE_BREAK)?.length ?? 0) + 1 <= lines;
}

/** The code of a block as written: markdown-it ends a fence's content with one newline. */
export function codeSource(content: string): string {
  return content.endsWith('\n') ? content.slice(0, -1) : content;
}

/** The theme rule a token type takes, matched on its first part as Monaco does, or null. */
export function codeTone(type: string): CodeTone | null {
  const head = type.split('.', 1)[0] ?? '';
  return TONES.has(head) ? (head as CodeTone) : null;
}

/**
 * The coloured runs of `source` from one token list per line, with every text
 * cut from the source. Null when the tokens do not fit the source (another
 * number of lines, an offset outside its line or going backwards), so the
 * block stays plain rather than showing anything but its own text.
 */
export function colourSegments(
  source: string,
  lines: readonly (readonly CodeToken[])[],
): CodeSegment[] | null {
  const parts: { text: string; end: string }[] = [];
  let start = 0;
  for (const match of source.matchAll(LINE_BREAK)) {
    parts.push({ text: source.slice(start, match.index), end: match[0] });
    start = match.index + match[0].length;
  }
  parts.push({ text: source.slice(start), end: '' });
  if (parts.length !== lines.length) return null;

  const segments: CodeSegment[] = [];
  const push = (text: string, tone: CodeTone | null) => {
    if (!text) return;
    const last = segments.at(-1);
    if (last && last.tone === tone) last.text += text;
    else segments.push({ text, tone });
  };
  for (let index = 0; index < parts.length; index += 1) {
    const { text, end } = parts[index]!;
    const tokens = lines[index]!;
    let previous = 0;
    for (const token of tokens) {
      if (!Number.isInteger(token.offset) || token.offset < previous || token.offset > text.length)
        return null;
      previous = token.offset;
    }
    push(text.slice(0, tokens[0]?.offset ?? text.length), null);
    tokens.forEach((token, at) => {
      push(text.slice(token.offset, tokens[at + 1]?.offset ?? text.length), codeTone(token.type));
    });
    push(end, null);
  }
  return segments;
}

// Lines read before tokenising, to load the language's tokeniser and the
// languages it embeds that appear early. Later embedded languages show plain
// until their tokeniser has loaded for another block.
const WARM_UP_LINES = 64;

// One block is coloured at a time, so a page of code blocks never holds up
// the page in one go.
let queue: Promise<unknown> = Promise.resolve();

/**
 * The coloured runs of a block, or null to leave it plain: no language, plain
 * text, a language Monaco does not know, a block over the limits, an aborted
 * request or any failure. Loads the editor's Monaco chunk on first use.
 */
export function colourCode(
  source: string,
  name: string | null,
  signal: AbortSignal,
): Promise<CodeSegment[] | null> {
  const wanted = name?.trim().toLowerCase() ?? '';
  if (!wanted || PLAIN_NAMES.has(wanted) || !withinColourLimits(source))
    return Promise.resolve(null);
  const run = queue.then(async () => {
    if (signal.aborted) return null;
    const { monaco } = await import('../editor/monaco/monaco-setup');
    const id = resolveCodeLanguage(wanted, monaco.languages.getLanguages());
    if (!id || signal.aborted) return null;
    const head = source.split(LINE_BREAK, WARM_UP_LINES).join('\n');
    await monaco.editor.colorize(head, id, {});
    if (signal.aborted) return null;
    return colourSegments(source, monaco.editor.tokenize(source, id));
  });
  const settled = run.catch(() => null);
  queue = settled;
  return settled;
}
