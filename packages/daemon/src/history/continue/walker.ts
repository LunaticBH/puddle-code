/**
 * Whole lines of an archive file over `ArchiveLines` (memory and history
 * M15a, brief section 4, "Byte handling"). `ArchiveLines` is the archive's
 * one line classifier: it reports a line only when its newline arrives, with
 * offsets and nothing else. The walker gives the consumer the line's bytes
 * with it, holding no more than `ArchiveLines` itself holds: a count of the
 * leading backticks and at most `LINE_PREFIX_BYTES` after them.
 *
 * A longer line can be neither a marker, an opener nor a closer: outside a
 * fence it is text, inside one it is content. From then on the walker
 * streams it, the counted backticks first, then the held prefix, then the
 * rest as it arrives, and checks at the newline that `ArchiveLines` agrees.
 * A disagreement is a bug, a plain `Error`.
 */
import {
  ArchiveLines,
  LINE_PREFIX_BYTES,
  type ArchiveLine,
  type FenceInfo,
  type MarkerFields,
} from '../archive/fences.js';

export type StreamedKind = 'text' | 'inside';

/** What a line is, with its bytes. Every call is synchronous. */
export interface LineConsumer {
  /** A marker line: its fields and its whole bytes. */
  marker(fields: MarkerFields, bytes: Uint8Array): void;
  /** A Puddle fence opener: its info and the text after its backticks. */
  opener(info: FenceInfo, text: string): void;
  closer(): void;
  /** A text or fence content line starts: its bytes follow through `data`, then `end`. */
  begin(kind: StreamedKind): void;
  data(bytes: Uint8Array): void;
  end(): void;
}

const TICKS = new Uint8Array(64 * 1024).fill(0x60);

export class ArchiveWalker {
  private readonly lines: ArchiveLines;
  private atStart = true;
  private ticks = 0;
  private readonly held = new Uint8Array(LINE_PREFIX_BYTES);
  private heldLength = 0;
  /** The kind of a line being streamed, or null while it is held. */
  private streaming: StreamedKind | null = null;
  /** Whether the line being read started inside a fence. */
  private lineInFence = false;

  constructor(private readonly consumer: LineConsumer) {
    this.lines = new ArchiveLines((line) => this.classified(line));
  }

  push(chunk: Uint8Array): void {
    let i = 0;
    while (i < chunk.length) {
      const newline = chunk.indexOf(0x0a, i);
      const end = newline === -1 ? chunk.length : newline;
      this.take(chunk, i, end);
      const next = newline === -1 ? chunk.length : newline + 1;
      // The classification of a line arrives here, synchronously, at its newline.
      this.lines.push(chunk.subarray(i, next));
      i = next;
    }
  }

  /** After the last chunk: a last line without a newline is classified. */
  end(): void {
    this.lines.end();
  }

  get insideFence(): boolean {
    return this.lines.insideFence;
  }

  private take(chunk: Uint8Array, from: number, to: number): void {
    if (this.atStart && this.ticks === 0 && this.heldLength === 0 && this.streaming === null) {
      this.lineInFence = this.lines.insideFence;
    }
    let i = from;
    if (this.atStart) {
      while (i < to && chunk[i] === 0x60) {
        this.ticks++;
        i++;
      }
      if (i === to) return;
      this.atStart = false;
    }
    if (this.streaming !== null) {
      if (to > i) this.consumer.data(chunk.subarray(i, to));
      return;
    }
    const room = LINE_PREFIX_BYTES - this.heldLength;
    const keep = Math.min(room, to - i);
    this.held.set(chunk.subarray(i, i + keep), this.heldLength);
    this.heldLength += keep;
    if (to - i > keep) {
      this.streaming = this.lineInFence ? 'inside' : 'text';
      this.consumer.begin(this.streaming);
      this.emitHeld();
      this.consumer.data(chunk.subarray(i + keep, to));
    }
  }

  private emitHeld(): void {
    for (let left = this.ticks; left > 0; left -= TICKS.length) {
      this.consumer.data(TICKS.subarray(0, Math.min(left, TICKS.length)));
    }
    if (this.heldLength > 0) this.consumer.data(this.held.subarray(0, this.heldLength));
  }

  private classified(line: ArchiveLine): void {
    if (this.streaming !== null) {
      if (line.kind !== this.streaming) {
        throw new Error('the continue walker and the archive line reader disagree');
      }
      this.consumer.end();
    } else if (line.kind === 'marker') {
      this.consumer.marker(line.fields, this.held.slice(0, this.heldLength));
    } else if (line.kind === 'opener') {
      this.consumer.opener(
        line.info,
        Buffer.from(this.held.subarray(0, this.heldLength)).toString('utf8'),
      );
    } else if (line.kind === 'closer') {
      this.consumer.closer();
    } else {
      this.consumer.begin(line.kind);
      this.emitHeld();
      this.consumer.end();
    }
    this.atStart = true;
    this.ticks = 0;
    this.heldLength = 0;
    this.streaming = null;
  }
}
