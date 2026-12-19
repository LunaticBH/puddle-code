/**
 * Messages packed into part files (memory and history M15a, brief section
 * 4, step 4, contract C5). A part's limits count the whole file: its start
 * lines, headings, body and notes, every byte and every newline.
 *
 * A message that fits the current part is appended. One that fits an empty
 * part starts a new one. One that never fits is cut into runs, one per part:
 * a run ends at the last blank line that fits where it already uses more
 * than half its room in bytes or in lines, else at the last unit that fits,
 * always leaving room for its `continues in` line. The room is the part's
 * limits less its start lines and both `continues` lines. A unit (a heading,
 * one line piece, a whole fence block with its cut line) is never split. A
 * part holding a run holds only that run. The planner holds at most one
 * part's worth of a message, never the whole message.
 */
import { CONTINUE_PART_LIMITS } from './limits.js';
import { continuesFrom, continuesIn, partStartLines } from './lines.js';

/** Lines that stay together, without newlines. */
export interface Unit {
  lines: Uint8Array[];
  /** Bytes with one newline per line. */
  bytes: number;
  blank: boolean;
}

export interface PartOutput {
  line(part: number, line: Uint8Array): void;
  end(part: number): void;
}

const encoder = new TextEncoder();

export function unitOf(lines: Uint8Array[], blank = false): Unit {
  let bytes = 0;
  for (const line of lines) bytes += line.length + 1;
  return { lines, bytes, blank };
}

function size(lines: string[]): number {
  let bytes = 0;
  for (const line of lines) bytes += encoder.encode(line).length + 1;
  return bytes;
}

/** Largest bytes of the fixed lines for numbers up to 999,999,999 (nine digits each). */
const START_BYTES = size(partStartLines(999_999_999));
const START_LINES = partStartLines(1).length;
const CONTINUES_BYTES =
  size([continuesIn(999_999_999, 999_999_999)]) + size([continuesFrom(999_999_999, 999_999_999)]);

/** The room of one run: the limits less the start lines and both `continues` lines. */
export const RUN_ROOM = {
  bytes: CONTINUE_PART_LIMITS.bytes - START_BYTES - CONTINUES_BYTES,
  lines: CONTINUE_PART_LIMITS.lines - START_LINES - 2,
};
const EMPTY_ROOM = {
  bytes: CONTINUE_PART_LIMITS.bytes - START_BYTES,
  lines: CONTINUE_PART_LIMITS.lines - START_LINES,
};

export class PartPacker {
  private part = 0;
  private open = false;
  private usedBytes = 0;
  private usedLines = 0;
  private units: Unit[] = [];
  private bytes = 0;
  private lines = 0;
  private splitting = false;
  private m = 0;
  private first = 0;

  constructor(private readonly out: PartOutput) {}

  /** Part files made so far. */
  get parts(): number {
    return this.part;
  }

  beginMessage(m: number): void {
    this.m = m;
    this.units = [];
    this.bytes = 0;
    this.lines = 0;
    this.splitting = false;
    this.first = 0;
  }

  add(unit: Unit): void {
    if (unit.bytes > RUN_ROOM.bytes || unit.lines.length > RUN_ROOM.lines) {
      throw new Error('a continue unit is larger than one part');
    }
    this.units.push(unit);
    this.bytes += unit.bytes;
    this.lines += unit.lines.length;
    if (!this.splitting && (this.bytes > EMPTY_ROOM.bytes || this.lines > EMPTY_ROOM.lines)) {
      this.splitting = true;
      this.closePart();
    }
    if (this.splitting) {
      while (this.bytes > RUN_ROOM.bytes || this.lines > RUN_ROOM.lines) this.run(false);
    }
  }

  /** Ends the message and says which parts hold it. */
  endMessage(): { first: number; last: number } {
    if (this.splitting) {
      if (this.units.length > 0) this.run(true);
      return { first: this.first, last: this.part };
    }
    const fits =
      this.open &&
      this.usedBytes + this.bytes <= CONTINUE_PART_LIMITS.bytes &&
      this.usedLines + this.lines <= CONTINUE_PART_LIMITS.lines;
    if (!fits) {
      this.closePart();
      this.startPart();
    }
    for (const unit of this.units) this.write(unit.lines);
    this.units = [];
    return { first: this.part, last: this.part };
  }

  /** Ends the last part. */
  finish(): void {
    this.closePart();
  }

  private startPart(): void {
    this.part++;
    this.open = true;
    this.usedBytes = 0;
    this.usedLines = 0;
    this.write(partStartLines(this.part).map((line) => encoder.encode(line)));
  }

  private closePart(): void {
    if (!this.open) return;
    this.open = false;
    this.out.end(this.part);
  }

  private write(lines: readonly Uint8Array[]): void {
    for (const line of lines) {
      this.out.line(this.part, line);
      this.usedBytes += line.length + 1;
      this.usedLines++;
    }
  }

  /** Writes one run from the front of the held units into its own part. */
  private run(last: boolean): void {
    let count = this.units.length;
    if (!last) {
      let bytes = 0;
      let lines = 0;
      let fit = 0;
      let blank = 0;
      for (let i = 0; i < this.units.length; i++) {
        const unit = this.units[i]!;
        if (bytes + unit.bytes > RUN_ROOM.bytes || lines + unit.lines.length > RUN_ROOM.lines) {
          break;
        }
        bytes += unit.bytes;
        lines += unit.lines.length;
        fit = i + 1;
        if (unit.blank && (bytes * 2 > RUN_ROOM.bytes || lines * 2 > RUN_ROOM.lines)) blank = i + 1;
      }
      count = blank > 0 ? blank : fit;
    }
    const taken = this.units.splice(0, count);
    this.startPart();
    if (this.first === 0) this.first = this.part;
    else this.write([encoder.encode(continuesFrom(this.m, this.part - 1))]);
    for (const unit of taken) {
      this.write(unit.lines);
      this.bytes -= unit.bytes;
      this.lines -= unit.lines.length;
    }
    if (!last) this.write([encoder.encode(continuesIn(this.m, this.part + 1))]);
    this.closePart();
  }
}
