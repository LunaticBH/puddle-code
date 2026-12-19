/**
 * The artifact table and the recovered-contents notes of a chat file, read as
 * a stream of lines (memory and history M15a). `parseChatHeader` stops at
 * 256 KiB or 1,000 rows and skips the notes, which is right for a page and
 * wrong for the continue builder, which needs every row.
 *
 * It is fed the text lines before `## Messages`, one call per line, and holds
 * one bit per row (link row or not) and nothing else: each row and each note
 * goes to its callback at once. `lineLimit` says how many bytes of the next
 * line it wants, so the caller never buffers a line it will skip, the whole
 * title of `## Full title` included.
 *
 * Anything it does not expect throws `history_archive_changed`: a row line
 * over `CONTINUE_ROW_LINE_BYTES` or that does not parse, rows out of order
 * (they are 1, 2, 3 and so on), a note over `CONTINUE_NOTES_BYTES`, a note
 * naming a row that is not a recovered one, and any other non-blank line in a
 * state that does not expect it.
 */
import { HistoryError } from '../errors.js';
import { CONTINUE_NOTES_BYTES, CONTINUE_ROW_LINE_BYTES } from '../continue/limits.js';
import { parseTableRow, ROW, type ArchiveTableRow } from './header.js';

const SECTION = '## Artifacts and claude.ai links';
const TABLE_HEAD = '| # | Kind | Type | Title | Link | First mentioned | Local copy |';
const TABLE_RULE = '| --- | --- | --- | --- | --- | --- | --- |';
const EMPTY = 'No artifacts or claude.ai links were found in this chat.';
const NOTES = 'Recovered contents:';
const FULL_TITLE = '## Full title';
const NOTE = /^- ([1-9][0-9]{0,8}): ([^]*)$/;
/** Bytes enough to tell any of the fixed lines above apart. */
const SHORT_LINE = 128;

type State = 'before' | 'table' | 'empty' | 'notes' | 'full';

export interface ArchiveHeaderStreamHandlers {
  onRow(row: ArchiveTableRow): void;
  onNote(row: number, text: string): void;
}

function changed(): HistoryError {
  return new HistoryError('history_archive_changed');
}

export class ArchiveHeaderStream {
  private state: State = 'before';
  private rows = 0;
  private headSeen = false;
  private links = new Uint8Array(64);

  constructor(private readonly handlers: ArchiveHeaderStreamHandlers) {}

  /** Rows read so far. */
  get rowCount(): number {
    return this.rows;
  }

  /** Bytes of the next line wanted. A longer line is passed cut, with `cut` set. */
  lineLimit(): number {
    if (this.state === 'table') return CONTINUE_ROW_LINE_BYTES + 1;
    if (this.state === 'notes') return CONTINUE_NOTES_BYTES + 1;
    return SHORT_LINE;
  }

  /** One line without its newline. `cut` says bytes past `lineLimit()` were left out. */
  line(bytes: Uint8Array, cut = false): void {
    if (this.state === 'before' || this.state === 'full') {
      if (this.state === 'before' && !cut && text(bytes) === SECTION) this.state = 'table';
      return;
    }
    if (bytes.length === 0 && !cut) return;
    const value = text(bytes);
    if (this.state === 'table') return this.tableLine(bytes, value, cut);
    if (this.state === 'empty') {
      if (!cut && value === FULL_TITLE) this.state = 'full';
      else throw changed();
      return;
    }
    // Notes.
    if (!cut && value === FULL_TITLE) {
      this.state = 'full';
      return;
    }
    if (cut || bytes.length > CONTINUE_NOTES_BYTES) throw changed();
    const note = NOTE.exec(value);
    if (!note) throw changed();
    const row = Number(note[1]);
    if (row > this.rows || this.isLink(row)) throw changed();
    this.handlers.onNote(row, note[2]!);
  }

  /** Checks the header held what a chat file's header holds. */
  end(): void {
    if (this.state === 'before') throw changed();
    if (this.state === 'table' && this.rows === 0) throw changed();
  }

  private tableLine(bytes: Uint8Array, value: string, cut: boolean): void {
    if (ROW.test(value)) {
      if (cut || bytes.length > CONTINUE_ROW_LINE_BYTES) throw changed();
      const row = parseTableRow(value);
      if (!row || row.number !== this.rows + 1) throw changed();
      this.rows++;
      if (row.url !== null) this.markLink(row.number);
      this.handlers.onRow(row);
      return;
    }
    if (cut) throw changed();
    if (this.rows === 0 && !this.headSeen && value === TABLE_HEAD) {
      this.headSeen = true;
      return;
    }
    if (this.rows === 0 && this.headSeen && value === TABLE_RULE) return;
    if (this.rows === 0 && !this.headSeen && value === EMPTY) {
      this.state = 'empty';
      return;
    }
    if (this.rows > 0 && value === NOTES) {
      this.state = 'notes';
      return;
    }
    if (this.rows > 0 && value === FULL_TITLE) {
      this.state = 'full';
      return;
    }
    throw changed();
  }

  private markLink(row: number): void {
    const index = row >>> 3;
    if (index >= this.links.length) {
      const grown = new Uint8Array(Math.max(this.links.length * 2, index + 1));
      grown.set(this.links);
      this.links = grown;
    }
    this.links[index] = (this.links[index] ?? 0) | (1 << (row & 7));
  }

  private isLink(row: number): boolean {
    const index = row >>> 3;
    return index < this.links.length && (this.links[index]! & (1 << (row & 7))) !== 0;
  }
}

function text(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
}
