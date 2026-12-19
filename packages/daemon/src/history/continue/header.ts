/**
 * The lines of a chat file before `## Messages`, fed to `ArchiveHeaderStream`
 * (memory and history M15a, brief sections 3 and 4). Each line is held only
 * as far as the stream wants it, so the whole title of `## Full title` is
 * never buffered and a row line is held up to `CONTINUE_ROW_LINE_BYTES`.
 */
import { HistoryError } from '../errors.js';
import { ArchiveHeaderStream } from '../archive/header-stream.js';
import type { ArchiveTableRow } from '../archive/header.js';
import type { StreamedKind } from './walker.js';

const MESSAGES = Buffer.from('## Messages', 'utf8');

export interface HeaderHandlers {
  row(row: ArchiveTableRow): void;
  note(row: number, text: string): void;
  /** `## Messages` was reached. */
  end(): void;
}

export class HeaderReader {
  private readonly stream: ArchiveHeaderStream;
  private pieces: Uint8Array[] = [];
  private length = 0;
  private limit = 0;
  private cut = false;

  constructor(private readonly handlers: HeaderHandlers) {
    this.stream = new ArchiveHeaderStream({
      onRow: (row) => handlers.row(row),
      onNote: (row, text) => handlers.note(row, text),
    });
  }

  begin(kind: StreamedKind): void {
    if (kind !== 'text') throw new HistoryError('history_archive_changed');
    this.pieces = [];
    this.length = 0;
    this.cut = false;
    this.limit = Math.max(this.stream.lineLimit(), MESSAGES.length + 1);
  }

  data(bytes: Uint8Array): void {
    const take = Math.min(bytes.length, this.limit - this.length);
    if (take < bytes.length) this.cut = true;
    if (take > 0) {
      this.pieces.push(bytes.slice(0, take));
      this.length += take;
    }
  }

  /** Ends a line. True when it was `## Messages`, which ends the header. */
  end(): boolean {
    const line = Buffer.concat(this.pieces, this.length);
    this.pieces = [];
    if (!this.cut && line.equals(MESSAGES)) {
      this.stream.end();
      this.handlers.end();
      return true;
    }
    this.stream.line(line, this.cut);
    return false;
  }
}
