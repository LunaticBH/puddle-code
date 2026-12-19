/**
 * A chat's header read back for the reader (memory and history M6): the front
 * matter and the artifact table, from at most `HEADER_BYTES` at the start of
 * the file, before its first message.
 *
 * The table is the one `format.ts` writes: a row per claude.ai link and per
 * recovered artifact, each cell written by its `cell` (one line, `|` as
 * `\|`). A row that does not read as such a row, and rows past the cap or
 * past the bytes read, set `entries_cut`, never a guess.
 */
import {
  HISTORY_ARCHIVE_ENTRY_KINDS,
  HISTORY_ARCHIVE_LIMITS,
  type HistoryArchiveHeader,
} from '@puddle/shared';
import { parseFrontMatter } from './front-matter.js';
import { cutTitle } from './title.js';

/** Bytes of a chat file read for its header. */
export const HEADER_BYTES = 256 * 1024;

const TABLE_HEADING = '\n## Artifacts and claude.ai links\n';
const MESSAGES_HEADING = '\n## Messages\n';
/** Written after the table when the title was cut (format 2): the table ends there. */
const FULL_TITLE_HEADING = '\n## Full title\n';
/** A line that starts like a table row. The continue builder's header stream uses it too. */
export const ROW = /^\| ([1-9][0-9]{0,8}) \|/;
const MENTION = /^message ([1-9][0-9]{0,8})$/;

type Entry = HistoryArchiveHeader['entries'][number];

/**
 * One row of the artifact table, read strictly: seven cells, a row number, a
 * known kind and an empty or `message <n>` first mention. `url` is null for an
 * empty Link cell, so a link row is exactly one whose `url` is not null.
 * `copy` is the Local copy cell as written.
 */
export interface ArchiveTableRow {
  number: number;
  kind: (typeof HISTORY_ARCHIVE_ENTRY_KINDS)[number];
  type: string;
  title: string;
  url: string | null;
  message: number | null;
  copy: string;
}

/** The cells of one table row, split on `|` not written as `\|`, each unescaped. */
export function rowCells(line: string): string[] | null {
  if (!line.startsWith('| ') || !line.endsWith(' |')) return null;
  const cells: string[] = [];
  let current = '';
  for (let i = 1; i < line.length; i++) {
    const c = line[i]!;
    if (c === '|' && line[i - 1] !== '\\') {
      cells.push(current);
      current = '';
    } else {
      current += c;
    }
  }
  if (current !== '') return null;
  // Each cell is written as ` value `.
  return cells.map((cell) => {
    if (!cell.startsWith(' ') || !cell.endsWith(' ') || cell.length < 2) return '\u0000';
    return cell.slice(1, -1).replace(/\\\|/g, '|');
  });
}

/** The strict seven-cell parse of one table row line, or undefined. */
export function parseTableRow(line: string): ArchiveTableRow | undefined {
  const cells = rowCells(line);
  if (!cells || cells.length !== 7 || cells.includes('\u0000')) return undefined;
  const [number, kind, type, title, url, mentioned, copy] = cells as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (!/^[1-9][0-9]{0,8}$/.test(number)) return undefined;
  if (!(HISTORY_ARCHIVE_ENTRY_KINDS as readonly string[]).includes(kind)) return undefined;
  const mention = MENTION.exec(mentioned);
  if (mentioned !== '' && !mention) return undefined;
  return {
    number: Number(number),
    kind: kind as ArchiveTableRow['kind'],
    type,
    title,
    url: url === '' ? null : url,
    message: mention ? Number(mention[1]) : null,
    copy,
  };
}

function entryOf(line: string): Entry | null {
  const row = parseTableRow(line);
  if (!row) return null;
  const { copy, ...entry } = row;
  return { ...entry, recovered: copy === 'recovered from the chat' };
}

/**
 * The header of chat `uuid` from the first bytes of its file. `complete`
 * says the bytes reach the first message. Null when the front matter does
 * not read.
 */
export function parseChatHeader(
  uuid: string,
  head: Buffer,
  complete: boolean,
): HistoryArchiveHeader | null {
  const fields = parseFrontMatter(head);
  if (!fields) return null;
  let text = head.toString('utf8');
  // An incomplete read may end inside a line, even inside a character.
  if (!complete) text = text.slice(0, text.lastIndexOf('\n') + 1);
  const entries: Entry[] = [];
  let cut = false;
  const table = text.indexOf(TABLE_HEADING);
  const full = table === -1 ? -1 : text.indexOf(FULL_TITLE_HEADING, table);
  const messages = full !== -1 ? full : text.indexOf(MESSAGES_HEADING);
  if (table !== -1) {
    const end = messages === -1 ? text.length : messages;
    if (messages === -1) cut = true;
    for (const line of text.slice(table + TABLE_HEADING.length, end).split('\n')) {
      if (!ROW.test(line)) continue;
      if (entries.length >= HISTORY_ARCHIVE_LIMITS.entries) {
        cut = true;
        break;
      }
      const entry = entryOf(line);
      if (entry) entries.push(entry);
      else cut = true;
    }
  } else if (!complete) {
    cut = true;
  }
  const title = cutTitle(fields.title ?? 'Untitled chat');
  return {
    uuid,
    title: title.title,
    title_cut: title.cut || fields.title_cut === 1,
    created: fields.created ?? null,
    updated: fields.updated ?? null,
    messages: fields.messages,
    artifacts: fields.artifacts ?? 0,
    account: fields.account ?? null,
    archive_format: Math.max(1, fields.puddle_archive),
    entries,
    entries_cut: cut,
  };
}
