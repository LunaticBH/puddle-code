/**
 * The artifacts list of a continued chat, cut into `history/artifacts.md`,
 * `history/artifacts-2.md` and so on by the part limits (memory and history
 * M15a, brief section 2, V12). Every file opens with its own start lines
 * and, while rows remain, the table head. A row is never split. Notes from
 * the import follow the table after their heading, and go on in the next
 * file, which opens with its start lines and the heading, when they do not
 * fit.
 */
import { HistoryError } from '../errors.js';
import { CONTINUE_PART_LIMITS } from './limits.js';
import {
  ARTIFACTS_TABLE_HEAD,
  artifactsStartLines,
  codePoints,
  NO_ARTIFACTS_LINE,
  NOTES_HEADING,
  noteLine,
} from './lines.js';

const encoder = new TextEncoder();

export interface TableOutput {
  line(file: number, line: Uint8Array): void;
  end(file: number): void;
}

export class ArtifactsPacker {
  private file = 0;
  private open = false;
  private bytes = 0;
  private lines = 0;
  private rows = 0;
  private notes = 0;
  private section: 'table' | 'notes' | null = null;

  constructor(private readonly out: TableOutput) {}

  get files(): number {
    return this.file;
  }

  row(line: string): void {
    const bytes = encoder.encode(line);
    const head = ARTIFACTS_TABLE_HEAD.map((text) => encoder.encode(text));
    if (!this.open || !this.fits(this.section === 'table' ? [bytes] : [...head, bytes])) {
      this.close();
      this.start();
    }
    if (this.section !== 'table') {
      this.section = 'table';
      for (const text of head) this.write(text);
    }
    this.write(bytes);
    this.rows++;
  }

  note(row: number, text: string): void {
    const line = noteLine(row, text);
    if (codePoints(line) > CONTINUE_PART_LIMITS.lineCodePoints) {
      throw new HistoryError('history_archive_changed');
    }
    const bytes = encoder.encode(line);
    const heading = NOTES_HEADING.map((head) => encoder.encode(head));
    if (this.section === 'notes' && this.fits([bytes])) {
      this.write(bytes);
    } else if (this.section === 'table' && this.fits([encoder.encode(''), ...heading, bytes])) {
      this.write(encoder.encode(''));
      for (const head of heading) this.write(head);
      this.write(bytes);
    } else {
      this.close();
      this.start();
      for (const head of heading) this.write(head);
      this.write(bytes);
    }
    this.section = 'notes';
    this.notes++;
  }

  /** The table has ended. */
  end(): void {
    if (this.rows === 0) {
      this.start();
      this.write(encoder.encode(NO_ARTIFACTS_LINE));
    }
    this.close();
  }

  private fits(lines: Uint8Array[]): boolean {
    let bytes = 0;
    for (const line of lines) bytes += line.length + 1;
    return (
      this.bytes + bytes <= CONTINUE_PART_LIMITS.bytes &&
      this.lines + lines.length <= CONTINUE_PART_LIMITS.lines
    );
  }

  private start(): void {
    this.file++;
    this.open = true;
    this.bytes = 0;
    this.lines = 0;
    this.section = null;
    for (const line of artifactsStartLines(this.file)) this.write(encoder.encode(line));
  }

  private close(): void {
    if (!this.open) return;
    this.open = false;
    this.out.end(this.file);
  }

  private write(line: Uint8Array): void {
    this.out.line(this.file, line);
    this.bytes += line.length + 1;
    this.lines++;
  }
}
