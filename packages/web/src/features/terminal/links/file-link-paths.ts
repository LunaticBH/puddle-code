/** One path-shaped token found in a line, with offsets into the logical text. */
export interface PathCandidate {
  path: string;
  line?: number;
  column?: number;
  /** Inclusive start offset in the assembled logical line. */
  start: number;
  /** Exclusive end offset — the underline spans `[start, end)`. */
  end: number;
}

// These boundaries distinguish unquoted paths from terminal prose. They are
// not a filesystem character whitelist: explicit references can contain them.
const BOUNDARY = String.raw`(?:^|[\s"'\x60([<])`;
const SHELL_ESCAPE = String.raw`\\[ \t!"'#$&()*,:;<>?[\]\\\x60{|}]`;
const WORD = String.raw`(?:${SHELL_ESCAPE}|[^/\\\s\p{Cc}"'\x60()[\]<>:|;,])+`;
const SEGMENT = String.raw`${WORD}(?:[ \t]+${WORD})*`;
const PREFIX = String.raw`(?:~?\/|\.{1,2}\/)`;
const EXTENSION = String.raw`\.[\p{L}][\p{L}\p{M}\p{N}_-]*`;
const POSITION = String.raw`(?::(\d{1,6})(?::(\d{1,6}))?)?`;
const PATH_RE = new RegExp(
  String.raw`${BOUNDARY}((?:${PREFIX}(?:${WORD}\/)*${WORD}|(?:${WORD}\/)+(?:${WORD})?|${WORD}${EXTENSION}))${POSITION}`,
  'dgu',
);
const SPACED_DIRECTORY_RE = new RegExp(
  String.raw`${BOUNDARY}((?:${PREFIX}|${WORD}\/)(?:${SEGMENT}\/)*${WORD})${POSITION}`,
  'dgu',
);
// A structured path gives an unquoted filename a start, and its extension
// gives it an end. Retain shorter alternatives for ambiguous terminal prose.
const SPACED_FILE_RE = new RegExp(
  String.raw`${BOUNDARY}((?:${PREFIX}|${WORD}\/)(?:${SEGMENT}\/)*${SEGMENT}${EXTENSION})(?![\p{L}\p{M}\p{N}_/-])${POSITION}`,
  'dgu',
);
const MARKED_PATH_RE = new RegExp(String.raw`${BOUNDARY}@[ \t]+([^()[\]<>"'\x60\p{Cc}]+)`, 'dgu');
const FILE_EXTENSION = new RegExp(`${EXTENSION}$`, 'u');
const SHELL_ESCAPES = new RegExp(SHELL_ESCAPE, 'gu');

// Enclosures give filenames containing spaces a definite end, including an
// optional position inside the enclosure. The ordinary tokens remain fallbacks.
const ENCLOSED_PATH_RE =
  /"([^"\r\n]+)"|'([^'\r\n]+)'|`([^`\r\n]+)`|\(([^()"'`\r\n]+)\)|\[([^\]["'`\r\n]+)\]/dg;

const TRAILING_PUNCT = new Set(['.', ',', ';', ':', ')', ']', "'", '"']);

/**
 * Extracts every path-shaped candidate from one logical terminal line. Pure and
 * exported for unit tests. Offsets are into `text` so a caller can translate
 * them back to per-row buffer coordinates.
 */
export function findPathCandidates(text: string): PathCandidate[] {
  const out: PathCandidate[] = [];
  const addReference = (value: string, start: number, marked = false) => {
    const marker = /^@[ \t]*/.exec(value)?.[0] ?? '';
    const parsed = /^(.+?)(?::(\d{1,6})(?::(\d{1,6}))?)?$/u.exec(value.slice(marker.length));
    if (!parsed) return;
    const [full, path, line, column] = parsed;
    if (!path || path.includes('\0')) return;
    if (!marked && !marker && !path.includes('/') && !FILE_EXTENSION.test(path)) return;
    start += marker.length;
    out.push({
      path,
      line: line === undefined ? undefined : Number(line),
      column: column === undefined ? undefined : Number(column),
      start,
      end: start + full.length,
    });
  };
  for (const match of text.matchAll(ENCLOSED_PATH_RE)) {
    const group = match.slice(1).findIndex((value) => value !== undefined) + 1;
    const marked = /(?:^|[\s([])@[ \t]*$/u.test(text.slice(0, match.index));
    addReference(match[group]!, match.indices![group]![0], marked);
  }
  for (const match of text.matchAll(MARKED_PATH_RE)) {
    const value = match[1]!.trimEnd();
    addReference(value, match.indices![1]![0], true);
  }
  for (const pattern of [SPACED_FILE_RE, SPACED_DIRECTORY_RE, PATH_RE]) {
    const re = new RegExp(pattern.source, pattern.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const indices = m.indices;
      const captured = m[1];
      if (!indices?.[1] || captured === undefined) continue;
      let pathStart = indices[1][0];
      let pathEnd = indices[1][1];
      let path = captured;
      // Claude Code prints file references as `@path` (`@~/notes.md`); the `@` is
      // not part of the path, so drop it and move the underline start past it.
      if (path.startsWith('@')) {
        path = path.slice(1);
        pathStart++;
      }
      // Defensive: strip trailing punctuation the regex already excludes, so a
      // future tweak to the character class cannot start underlining a stray `)`.
      while (TRAILING_PUNCT.has(path.at(-1) ?? '') && path.at(-2) !== '\\') {
        path = path.slice(0, -1);
        pathEnd--;
      }
      if (path.length === 0) continue;

      const line = m[2] !== undefined ? Number.parseInt(m[2], 10) : undefined;
      const column = m[3] !== undefined ? Number.parseInt(m[3], 10) : undefined;
      // Underline the whole `path:line:col` token, not just the path.
      const end =
        column !== undefined && indices[3]
          ? indices[3][1]
          : line !== undefined && indices[2]
            ? indices[2][1]
            : pathEnd;

      out.push({
        path: path.replace(SHELL_ESCAPES, (escape) => escape.slice(1)),
        line,
        column,
        start: pathStart,
        end,
      });
      // A zero-width guard is unnecessary — every match consumes a non-empty path.
    }
  }
  const seen = new Set<string>();
  return out
    .filter((candidate) => {
      const key = `${candidate.start}:${candidate.end}:${candidate.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);
}
