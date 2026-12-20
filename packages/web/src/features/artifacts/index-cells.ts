/**
 * Cells of `artifacts/INDEX.md` (artifacts and schedules A1, roadmap 3.2).
 * Splitting a table line into cells, and reading the link and local file
 * cells. Pure and bounded by the line it is given.
 */
import { artifactLinkOf, type ArtifactLink } from '@puddle/shared';

/** One table line split into cells, the outer pipes removed. */
export interface SplitLine {
  cells: string[];
  /** True when the line held at least one unescaped pipe outside code spans. */
  piped: boolean;
}

/** The length of the run of backticks starting at `at`. */
function backticks(line: string, at: number): number {
  let end = at;
  while (line[end] === '`') end += 1;
  return end - at;
}

/** Where the code span opened by `n` backticks at `from` ends, or -1. */
function codeSpanEnd(line: string, from: number, n: number): number {
  let at = from;
  while (at < line.length) {
    if (line[at] !== '`') {
      at += 1;
      continue;
    }
    const run = backticks(line, at);
    if (run === n) return at + run;
    at += run;
  }
  return -1;
}

/**
 * Splits on unescaped pipes outside code spans, and turns `\|` into `|`
 * everywhere, code spans included, as phase 3's cell rule writes it. A
 * backtick run with no closing run is plain text, so a pipe after it splits.
 */
export function splitTableLine(line: string): SplitLine {
  const text = line.trim();
  const cells: string[] = [];
  let cell = '';
  let boundaries = 0;
  let endedOnPipe = false;
  let at = 0;
  while (at < text.length) {
    const char = text[at]!;
    endedOnPipe = false;
    if (char === '\\' && text[at + 1] === '|') {
      cell += '|';
      at += 2;
    } else if (char === '`') {
      const run = backticks(text, at);
      const end = codeSpanEnd(text, at + run, run);
      const span = end === -1 ? text.slice(at, at + run) : text.slice(at, end);
      cell += span.replace(/\\\|/g, '|');
      at += span.length;
    } else if (char === '|') {
      cells.push(cell);
      cell = '';
      boundaries += 1;
      endedOnPipe = true;
      at += 1;
    } else {
      cell += char;
      at += 1;
    }
  }
  cells.push(cell);
  if (text.startsWith('|')) cells.shift();
  if (endedOnPipe && cells.length > 0) cells.pop();
  return { cells: cells.map((value) => value.trim()), piped: boundaries > 0 };
}

const DELIMITER_CELL = /^:?-+:?$/;

/** True for a table's delimiter row, such as `| --- | :-: |`. */
export function isDelimiterRow(split: SplitLine): boolean {
  return split.cells.length > 0 && split.cells.every((cell) => DELIMITER_CELL.test(cell));
}

/** The text inside one code span that is the whole cell, else the cell. */
function unwrapCode(cell: string): string {
  const match = /^(`+)([^`]|[^`][\s\S]*?[^`])\1$/.exec(cell);
  // `a` and `b` is two spans, not one wrapping the cell.
  if (!match || match[2]!.includes(match[1]!)) return cell;
  return match[2]!.trim();
}

/** A link cell as read. `null` stands for an empty cell: not published. */
export interface RowLink {
  /** The cell as written. */
  written: string;
  /** The address the cell holds, or null when it holds no single address. */
  url: string | null;
  /** The artifact the address names, or null: "Not an artifact link". */
  artifact: ArtifactLink | null;
  /** What opening the link may open: the canonical artifact address or an https address. */
  opens: string | null;
}

const MARKDOWN_LINK =
  /^\[[^\]]*\]\(\s*(?:<([^<>]*)>|([^\s()<>]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)$/;
const ANGLE_LINK = /^<([^<>\s]+)>$/;

function httpsAddress(url: string): string | null {
  if (!/^https:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname === '') return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** The destination of a `[text](url)` or `<url>` form, or null when the text is neither. */
function linkDestination(inner: string): string | null {
  const markdown = MARKDOWN_LINK.exec(inner);
  if (markdown) return (markdown[1] ?? markdown[2] ?? '').trim();
  return ANGLE_LINK.exec(inner)?.[1] ?? null;
}

/** Reads a bare URL, `[text](url)` or `<url>`, each optionally in a code span. */
export function readLinkCell(cell: string): RowLink | null {
  const written = cell.trim();
  if (written === '') return null;
  const inner = unwrapCode(written);
  const url = linkDestination(inner) ?? (/^\S+$/.test(inner) ? inner : '');
  if (url === '') return { written, url: null, artifact: null, opens: null };
  const artifact = artifactLinkOf(url);
  return { written, url, artifact, opens: artifact ? artifact.url : httpsAddress(url) };
}

/** Why a local file cell cannot be opened: outside the project, or naming no file. */
export type LocalFileProblem = 'escapes' | 'absolute' | 'not-a-file';

/** A local file cell as read. `null` stands for an empty cell: no local copy. */
export interface LocalFile {
  /** The cell as written. */
  written: string;
  /** Forward slashes, relative to the project root, with `.` and `..` resolved. */
  path: string;
  /** Set when the file must never be opened. */
  problem: LocalFileProblem | null;
}

/** A drive letter, a URL scheme, a POSIX or UNC root, or a home directory. */
const ABSOLUTE = /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/|~)/;

/**
 * Reads a local file cell relative to the project root, in the same plain,
 * `[text](path)` and `<path>` forms as a link cell. Backslashes become slashes.
 */
export function readLocalFileCell(cell: string): LocalFile | null {
  const written = cell.trim();
  if (written === '') return null;
  const inner = unwrapCode(written);
  const slashed = (linkDestination(inner) ?? inner).replace(/\\/g, '/');
  if (slashed === '') return null;
  if (ABSOLUTE.test(slashed)) return { written, path: slashed, problem: 'absolute' };
  const parts: string[] = [];
  for (const segment of slashed.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') parts.push(segment);
    else if (parts.length === 0) return { written, path: slashed, problem: 'escapes' };
    else parts.pop();
  }
  if (parts.length === 0) return { written, path: slashed, problem: 'not-a-file' };
  return { written, path: parts.join('/'), problem: null };
}
