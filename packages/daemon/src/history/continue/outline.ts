/**
 * The outline of a continued chat (memory and history M15a, brief section
 * 2): one line per message, in files cut by the part limits (C5). Each entry
 * names the parts that hold the message, the artifact rows it first
 * mentions, and the start of its first line of text.
 */
import { unescapeProse } from '../archive/fences.js';
import {
  CONTINUE_MARK_ROWS,
  CONTINUE_OUTLINE_ROWS,
  CONTINUE_OUTLINE_TEXT,
  CONTINUE_PART_LIMITS,
} from './limits.js';
import { cutCodePoints, NO_MESSAGES_LINE, outlineStartLines, outlineRows } from './lines.js';

const encoder = new TextEncoder();

/**
 * Bytes of a line kept for its outline text. M15a choice: the text comes
 * from the first 4,096 bytes of the line, enough for 100 code points after
 * any run of spaces a writer would make.
 */
const OUTLINE_HOLD = 4096;

/** Collects the start of a message's first line of text. */
export class OutlineText {
  private held = new Uint8Array(OUTLINE_HOLD);
  private length = 0;

  push(bytes: Uint8Array): void {
    const take = Math.min(bytes.length, OUTLINE_HOLD - this.length);
    this.held.set(bytes.subarray(0, take), this.length);
    this.length += take;
  }

  /** The text, unescaped, cleaned and cut, or null when the line is blank. */
  text(): string | null {
    const raw = Buffer.from(this.held.subarray(0, this.length)).toString('utf8');
    const cleaned = unescapeProse(raw)
      .replace(/[\p{Cc}\u0085\u2028\u2029]/gu, ' ')
      .replace(/ {2,}/g, ' ')
      .trim()
      .replace(/"/g, "'");
    if (cleaned === '') return null;
    return cutCodePoints(cleaned, CONTINUE_OUTLINE_TEXT);
  }
}

/** Row numbers and first messages, for the `Artifacts:` field, up to `CONTINUE_MARK_ROWS`. */
export class ArtifactMarks {
  private rows = new Uint32Array(256);
  private messages = new Uint32Array(256);
  private count = 0;
  private seen = 0;
  private dropped = false;
  private order: Uint32Array | null = null;
  private next = 0;

  add(row: number, message: number | null): void {
    if (this.dropped) return;
    if (++this.seen > CONTINUE_MARK_ROWS) {
      this.dropped = true;
      this.rows = new Uint32Array(0);
      this.messages = new Uint32Array(0);
      return;
    }
    if (message === null) return;
    if (this.count === this.rows.length) {
      const grow = (from: Uint32Array) => {
        const to = new Uint32Array(Math.min(from.length * 2, CONTINUE_MARK_ROWS));
        to.set(from);
        return to;
      };
      this.rows = grow(this.rows);
      this.messages = grow(this.messages);
    }
    this.rows[this.count] = row;
    this.messages[this.count] = message;
    this.count++;
  }

  /** Whether marks are listed (the table has at most `CONTINUE_MARK_ROWS` rows). */
  get listed(): boolean {
    return !this.dropped;
  }

  /** Sorts by message, then row, once the table has ended. */
  seal(): void {
    if (this.dropped) return;
    const order = new Uint32Array(this.count);
    for (let i = 0; i < this.count; i++) order[i] = i;
    order.sort((a, b) => this.messages[a]! - this.messages[b]! || this.rows[a]! - this.rows[b]!);
    this.order = order;
  }

  /** The `Artifacts:` field of message `m`. Messages are asked in order. */
  field(m: number): string {
    if (this.dropped || this.order === null) return outlineRows(null, 0);
    const order = this.order;
    while (this.next < order.length && this.messages[order[this.next]!]! < m) this.next++;
    const rows: number[] = [];
    let more = 0;
    while (this.next < order.length && this.messages[order[this.next]!]! === m) {
      if (rows.length < CONTINUE_OUTLINE_ROWS) rows.push(this.rows[order[this.next]!]!);
      else more++;
      this.next++;
    }
    return outlineRows(rows, more);
  }
}

export interface OutlineOutput {
  line(file: number, line: Uint8Array): void;
  end(file: number): void;
}

/** Outline entries packed into files by the part limits. */
export class OutlinePacker {
  private file = 0;
  private open = false;
  private bytes = 0;
  private lines = 0;

  constructor(
    private readonly out: OutlineOutput,
    /** The last artifacts file, when artifact rows are not listed. */
    private readonly lastArtifactsFile: number | undefined,
  ) {}

  get files(): number {
    return this.file;
  }

  entry(text: string): void {
    const line = encoder.encode(text);
    if (
      !this.open ||
      this.bytes + line.length + 1 > CONTINUE_PART_LIMITS.bytes ||
      this.lines + 1 > CONTINUE_PART_LIMITS.lines
    ) {
      this.finish();
      this.start();
    }
    this.write(line);
  }

  /** A chat with no messages: one file with its start lines and the fixed sentence. */
  empty(): void {
    this.start();
    this.write(encoder.encode(NO_MESSAGES_LINE));
    this.finish();
  }

  finish(): void {
    if (!this.open) return;
    this.open = false;
    this.out.end(this.file);
  }

  private start(): void {
    this.file++;
    this.open = true;
    this.bytes = 0;
    this.lines = 0;
    for (const line of outlineStartLines(this.file, this.lastArtifactsFile)) {
      this.write(encoder.encode(line));
    }
  }

  private write(line: Uint8Array): void {
    this.out.line(this.file, line);
    this.bytes += line.length + 1;
    this.lines++;
  }
}
