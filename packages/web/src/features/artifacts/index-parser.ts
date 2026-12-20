/**
 * Reads `artifacts/INDEX.md` (artifacts and schedules A1, roadmap 3.2 and D3).
 * A small line parser, not the Markdown renderer: GFM pads a short row and
 * drops a long row's extra cells without a word, and the panel must lose
 * nothing. So every body row of the index table comes back either as an
 * artifact row or as a malformed row with its line and raw text, and every
 * other table comes back as not read. Pure: it reads only the text given.
 */
import {
  isDelimiterRow,
  readLinkCell,
  readLocalFileCell,
  splitTableLine,
  type LocalFile,
  type RowLink,
  type SplitLine,
} from './index-cells.js';

export type { LocalFile, LocalFileProblem, RowLink } from './index-cells.js';

/** Body rows read at most. The file read itself is bounded by the file route. */
export const ARTIFACT_INDEX_ROW_LIMIT = 2000;

/** One valid row of the index table. */
export interface ArtifactRow {
  /** 1-based line in the file. */
  line: number;
  /** The line as written, without its line ending. */
  raw: string;
  title: string;
  /** Null when the cell is empty: "No local copy". */
  file: LocalFile | null;
  /** Null when the cell is empty: "Not published". */
  link: RowLink | null;
  /** The publishing account label as written, empty when the column is absent. */
  account: string;
  /** Published from the Claude app: its label ends in ` (Claude app)` or its link has the app shape. */
  claudeApp: boolean;
  /** Why the row cannot be published from its local file, or null. */
  publishBlocked: string | null;
}

/** The rows that share one local file, oldest first. A row with no local file stands alone. */
export interface Artifact {
  file: string | null;
  rows: ArtifactRow[];
  /** The lowest row, whose link is the current one. */
  current: ArtifactRow;
}

export interface MalformedRow {
  line: number;
  raw: string;
  cells: number;
  reason: string;
}

export interface UnreadTable {
  /** The header line. */
  line: number;
  raw: string;
  reason: string;
}

export interface ArtifactIndex {
  /** The table read, or null when the file holds none with Title and Link columns. */
  table: { line: number; columns: string[] } | null;
  artifacts: Artifact[];
  malformed: MalformedRow[];
  unread: UnreadTable[];
  /** Body rows past the row limit, not read. */
  more: number;
}

type Role = 'title' | 'file' | 'link' | 'account';

const ALIASES: Record<string, Role> = {
  title: 'title',
  name: 'title',
  'local file': 'file',
  file: 'file',
  source: 'file',
  path: 'file',
  link: 'link',
  url: 'link',
  artifact: 'link',
  'publishing account': 'account',
  account: 'account',
  'published by': 'account',
};

const NO_COLUMNS = 'Not read: this table has no Title and Link columns';
const NOT_FIRST = 'Not read: only the first table with Title and Link columns is read';
const NO_LOCAL_COPY = 'No local copy to publish from';
const OUTSIDE = 'The local file is outside the project';
const NO_FILE = 'The local file names no file';
const NOT_PUBLISHABLE = 'Claude Code publishes only HTML and Markdown files';

const PUBLISHABLE = /\.(?:html?|md)$/i;
const CLAUDE_APP_LABEL = /(?:^|\s)\(claude app\)$/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// Lines that start another block and so end a table (GFM tables extension).
const BLOCK_START = /^ {0,3}(?:#{1,6}(?:\s|$)|>|(?:([-*_])(?: *\1){2,} *$))/;

/** Each role's first column, by header alias, case-insensitively. */
function rolesOf(columns: string[]): Partial<Record<Role, number>> {
  const roles: Partial<Record<Role, number>> = {};
  columns.forEach((column, at) => {
    const role = ALIASES[column.toLowerCase().replace(/\s+/g, ' ')];
    if (role !== undefined && roles[role] === undefined) roles[role] = at;
  });
  return roles;
}

function publishBlocked(file: LocalFile | null): string | null {
  if (file === null) return NO_LOCAL_COPY;
  if (file.problem === 'not-a-file') return NO_FILE;
  if (file.problem !== null) return OUTSIDE;
  return PUBLISHABLE.test(file.path) ? null : NOT_PUBLISHABLE;
}

function rowOf(
  line: number,
  raw: string,
  cells: string[],
  roles: Partial<Record<Role, number>>,
): ArtifactRow {
  const cell = (role: Role) => {
    const at = roles[role];
    return at === undefined ? '' : (cells[at] ?? '');
  };
  const file = readLocalFileCell(cell('file'));
  const link = readLinkCell(cell('link'));
  const account = cell('account');
  return {
    line,
    raw,
    title: cell('title'),
    file,
    link,
    account,
    claudeApp: CLAUDE_APP_LABEL.test(account) || link?.artifact?.kind === 'artifact',
    publishBlocked: publishBlocked(file),
  };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function headerHas(columns: string[]): string {
  return `the header has ${plural(columns.length, 'column')}: ${columns.join(', ')}`;
}

/** Groups rows by local file in order of first appearance, newest last. */
function group(rows: ArtifactRow[]): Artifact[] {
  const artifacts: Artifact[] = [];
  const byFile = new Map<string, Artifact>();
  for (const row of rows) {
    const key = row.file?.path ?? null;
    const known = key === null ? undefined : byFile.get(key);
    if (known) {
      known.rows.push(row);
      known.current = row;
      continue;
    }
    const artifact: Artifact = { file: key, rows: [row], current: row };
    artifacts.push(artifact);
    if (key !== null) byFile.set(key, artifact);
  }
  return artifacts;
}

/** Turns the text of `artifacts/INDEX.md` into artifacts, malformed rows and unread tables. */
export function parseArtifactIndex(text: string): ArtifactIndex {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const result: ArtifactIndex = { table: null, artifacts: [], malformed: [], unread: [], more: 0 };
  const rows: ArtifactRow[] = [];
  let fence: string | null = null;
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    const opener = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        line.trim() === opener
      )
        fence = null;
      at += 1;
      continue;
    }
    if (opener) {
      fence = opener;
      at += 1;
      continue;
    }
    const header = splitTableLine(line);
    const next = at + 1 < lines.length ? splitTableLine(lines[at + 1]!) : null;
    if (!header.piped || next === null || !isDelimiterRow(next)) {
      at += 1;
      continue;
    }
    const roles = rolesOf(header.cells);
    const readable = roles.title !== undefined && roles.link !== undefined;
    // GFM reads no table when the separator's cell count differs. An index
    // header over one is still read, judged by the header, so no row is lost.
    const separatorMismatch = next.cells.length !== header.cells.length;
    if (separatorMismatch && !readable) {
      at += 1;
      continue;
    }
    const body: { line: number; raw: string; split: SplitLine }[] = [];
    let end = at + 2;
    for (; end < lines.length; end += 1) {
      const raw = lines[end]!;
      if (raw.trim() === '' || FENCE.test(raw) || BLOCK_START.test(raw)) break;
      body.push({ line: end + 1, raw, split: splitTableLine(raw) });
    }
    if (!readable || result.table !== null) {
      result.unread.push({ line: at + 1, raw: line, reason: readable ? NOT_FIRST : NO_COLUMNS });
    } else {
      const columns = header.cells;
      result.table = { line: at + 1, columns };
      if (separatorMismatch) {
        result.malformed.push({
          line: at + 2,
          raw: lines[at + 1]!,
          cells: next.cells.length,
          reason: `Separator row with ${plural(next.cells.length, 'cell')}, ${headerHas(columns)}`,
        });
      }
      let read = 0;
      for (const { line: number, raw, split } of body) {
        if (isDelimiterRow(split)) continue;
        if (read >= ARTIFACT_INDEX_ROW_LIMIT) {
          result.more += 1;
          continue;
        }
        read += 1;
        if (split.cells.length === columns.length) {
          rows.push(rowOf(number, raw, split.cells, roles));
        } else {
          result.malformed.push({
            line: number,
            raw,
            cells: split.cells.length,
            reason: `${plural(split.cells.length, 'cell')}, ${headerHas(columns)}`,
          });
        }
      }
    }
    at = end;
  }
  result.artifacts = group(rows);
  return result;
}
