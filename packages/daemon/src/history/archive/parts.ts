/**
 * One archived message split into typed parts (memory and history M6), by
 * the structure rules of `fences.ts` alone: `ArchiveLines` decides what each
 * line is, so the reader and the marker scanner can never disagree.
 *
 * A message runs from its marker to the next one (the offsets file's length).
 * Its first line must be that marker, with the number and uuid the offsets
 * file gave, or the offsets are stale. A heading line follows. After it:
 *
 * - a Puddle fence, from its opener to the line of exactly its length, is one
 *   part of its kind. A fence nested inside it, or a marker line, is content.
 *   Its bytes are those between the opener line and the closer line, without
 *   the newline before the closer, which the writer always adds.
 * - every other run of lines is prose, without the blank lines at either end.
 *   A fenced code block the owner wrote is prose, and adjacent prose blocks
 *   read back as one part. Prose keeps the archive's one escape in the file,
 *   and `prose.ts` removes it from the text a page or a range shows.
 *
 * A layout reads the message from its marker, in calls of at most
 * `TEXT_CALL_BYTES`. It passes over the first `skip` parts unlisted and lists
 * parts until `HISTORY_ARCHIVE_LIMITS.parts` are listed or the caller's
 * `full` says the page is spent. It stops reading where the next part starts
 * and reports that part's index and the bytes from there as `rest`, so the
 * listing can go on from it.
 */
import { HISTORY_ARCHIVE_LIMITS, type HistoryArchivePartType } from '@puddle/shared';
import { ArchiveLines, parseMarkerLine, type ArchiveLine, type FenceInfo } from './fences.js';
import type { MessageOffset } from './format.js';
import { unescapeProseBytes } from './prose.js';
import { TEXT_CALL_BYTES, utf8Boundary, type ArchiveTextFile } from './text-reader.js';

const NEWLINE = 0x0a;

export interface PartSpan {
  type: HistoryArchivePartType;
  name: string | null;
  offset: number;
  length: number;
}

/** Where a listing stopped: the next part's index and the bytes from its start. */
export interface LayoutRest {
  offset: number;
  length: number;
  part: number;
}

export interface MessageLayout {
  number: number;
  sender: string | null;
  time: string | null;
  uuid: string | null;
  /** The index of the first listed part. */
  firstPart: number;
  parts: PartSpan[];
  /** The parts left unlisted, else null. */
  rest: LayoutRest | null;
  /** Why the listing stopped early: the part cap or the caller's `full`. */
  restCause: 'cap' | 'full' | null;
  /**
   * Whether the layout read to the record's end and the last byte was a
   * newline: with the next record's marker found at that end, its end is proven.
   */
  endsLine: boolean;
}

export interface LayoutOptions {
  /** Parts passed over before the listing starts. */
  skip?: number;
  maxParts?: number;
  /** Called after each listed part. True ends the listing there. */
  full?: (span: PartSpan) => boolean;
}

class Layout {
  readonly parts: PartSpan[] = [];
  rest: LayoutRest | null = null;
  closed: 'cap' | 'full' | null = null;
  stale = false;
  sender: string | null = null;
  time: string | null = null;
  uuid: string | null = null;
  private index = 0;
  /** Parts met so far, listed or passed over. */
  private count = 0;
  private proseStart: number | null = null;
  private proseEnd = 0;
  private fence: { info: FenceInfo; contentStart: number } | null = null;
  private lastEnd = 0;

  constructor(
    private readonly record: MessageOffset,
    private readonly skip: number,
    private readonly maxParts: number,
    private readonly full: ((span: PartSpan) => boolean) | undefined,
  ) {}

  get done(): boolean {
    return this.stale || this.rest !== null;
  }

  private get messageEnd(): number {
    return this.record.offset + this.record.length;
  }

  line(line: ArchiveLine): void {
    if (this.done) return;
    const index = this.index++;
    this.lastEnd = line.contentEnd;
    if (index === 0) {
      if (line.kind !== 'marker' || !markerMatches(line, this.record)) {
        this.stale = true;
        return;
      }
      const fields = line.fields;
      this.sender = fields.sender ?? null;
      this.time = fields.time ?? null;
      this.uuid = fields.uuid ?? null;
      return;
    }
    if (line.kind === 'marker') {
      // Another message inside this one's range: the offsets are wrong.
      this.stale = true;
      return;
    }
    if (index === 1 && line.kind === 'text' && line.head?.startsWith('### ')) return;
    if (line.kind === 'text') {
      if (line.contentEnd > line.start) {
        if (this.proseStart === null) {
          if (this.startsRest(line.start)) return;
          this.proseStart = line.start;
        }
        this.proseEnd = line.contentEnd;
      }
    } else if (line.kind === 'opener') {
      this.flushProse();
      if (this.done || this.startsRest(line.start)) return;
      this.fence = { info: line.info, contentStart: line.end };
    } else if (line.kind === 'closer' && this.fence) {
      const start = this.fence.contentStart;
      this.pushFence(start, line.start > start ? line.start - 1 - start : 0);
    }
  }

  finish(): void {
    if (this.done) return;
    if (this.fence) {
      // A fence the message never closed (a hand edit): its content runs to the last line.
      const start = this.fence.contentStart;
      this.pushFence(start, Math.max(0, this.lastEnd - start));
    } else {
      this.flushProse();
    }
  }

  /** A part starting at `start` after the listing closed: the rest begins there. */
  private startsRest(start: number): boolean {
    if (this.closed === null) return false;
    this.rest = { offset: start, length: this.messageEnd - start, part: this.count };
    return true;
  }

  private emit(span: PartSpan): void {
    const index = this.count++;
    if (index < this.skip) return;
    this.parts.push(span);
    if (this.parts.length >= this.maxParts) this.closed = 'cap';
    else if (this.full?.(span)) this.closed = 'full';
  }

  private pushFence(offset: number, length: number): void {
    const info = this.fence!.info;
    this.fence = null;
    this.emit({ type: info.kind, name: info.name, offset, length });
  }

  private flushProse(): void {
    if (this.proseStart === null) return;
    const offset = this.proseStart;
    this.proseStart = null;
    this.emit({ type: 'prose', name: null, offset, length: this.proseEnd - offset });
  }
}

/**
 * The layout of the message `record` describes, or null when its range does
 * not hold exactly that message (stale offsets).
 */
export async function layoutMessage(
  file: ArchiveTextFile,
  record: MessageOffset,
  options: LayoutOptions = {},
): Promise<MessageLayout | null> {
  if (record.length <= 0 || record.offset + record.length > file.size) return null;
  const skip = options.skip ?? 0;
  const layout = new Layout(
    record,
    skip,
    options.maxParts ?? HISTORY_ARCHIVE_LIMITS.parts,
    options.full,
  );
  const lines = new ArchiveLines((line) => layout.line(line), record.offset);
  const end = record.offset + record.length;
  let read = record.offset;
  let last = -1;
  for (let position = record.offset; position < end && !layout.done;) {
    const step = Math.min(TEXT_CALL_BYTES, end - position);
    for await (const chunk of file.chunks(position, step)) {
      lines.push(chunk);
      read += chunk.length;
      if (chunk.length > 0) last = chunk[chunk.length - 1]!;
      if (layout.done) break;
    }
    position += step;
  }
  if (!layout.done) {
    lines.end();
    layout.finish();
  }
  if (layout.stale) return null;
  return {
    endsLine: read === end && last === NEWLINE,
    number: record.number,
    sender: layout.sender,
    time: layout.time,
    uuid: layout.uuid,
    firstPart: skip,
    parts: layout.parts,
    rest: layout.rest,
    restCause: layout.rest ? layout.closed : null,
  };
}

/** More than the longest marker line (`fences.ts`), with its newline. */
const MARKER_LINE_BYTES = 160;

/**
 * Whether `record` ends where a message ends (X1): at the file's end, or
 * right after a newline where the marker of message `number + 1` starts. A
 * record that ends early would show its message cut short with nothing to
 * say so. One read of at most `MARKER_LINE_BYTES + 1` bytes.
 */
export async function recordEndHolds(
  file: ArchiveTextFile,
  record: MessageOffset,
): Promise<boolean> {
  const end = record.offset + record.length;
  if (end === file.size) return true;
  if (end < 1 || end > file.size) return false;
  const bytes = await file.read(end - 1, Math.min(MARKER_LINE_BYTES + 1, file.size - end + 1));
  if (bytes[0] !== NEWLINE) return false;
  const newline = bytes.indexOf(NEWLINE, 1);
  if (newline === -1) return false;
  return parseMarkerLine(bytes.toString('latin1', 1, newline))?.number === record.number + 1;
}

/**
 * The first `allowance` bytes of `span` as text, cut back to a character
 * boundary, with how many file bytes it shows. Prose loses its escape on
 * every line that starts in the text, decided from the whole line's start in
 * the file (`prose.ts`), so a cut inside an escaped line's start is harmless.
 */
export async function partText(
  file: ArchiveTextFile,
  span: PartSpan,
  allowance: number,
): Promise<{ text: string; shown: number }> {
  const wanted = Math.max(0, Math.min(span.length, allowance));
  if (wanted === 0) return { text: '', shown: 0 };
  // Three bytes more show whether the cut falls inside a character.
  const bytes = await file.read(span.offset, Math.min(span.length, wanted + 3));
  const shown = wanted < span.length ? utf8Boundary(bytes, wanted) : span.length;
  if (span.type !== 'prose') return { text: bytes.toString('utf8', 0, shown), shown };
  const end = span.offset + span.length;
  const text = await unescapeProseBytes(
    file,
    bytes.subarray(0, shown),
    span.offset,
    span.offset,
    end,
  );
  return { text: text.toString('utf8'), shown };
}

/** The part a range was found inside: its type and its first byte. */
export interface HoldingPart {
  type: HistoryArchivePartType;
  offset: number;
}

/**
 * Decides whether `[offset, end)` lies inside one part of a message, from its
 * marker on, by the same line rules as `Layout` and with no listing cap. It
 * decides as soon as the lines read prove it, so a range costs the bytes
 * from the marker to the range's end, never the rest of a long part:
 *
 * - inside a fence that opened before `offset`, once a line that starts past
 *   `end` arrives (or the line being read is already longer than the fence's
 *   closer could be), no closer can fall in the range,
 * - inside prose that started before `offset`, once a non-blank line reaches
 *   `end`,
 * - a part that starts after `offset`, or ends inside the range, refuses it.
 */
class RangeProbe {
  verdict: HoldingPart | false | null = null;
  stale = false;
  private index = 0;
  private proseStart: number | null = null;
  private proseEnd = 0;
  private fence: { kind: HistoryArchivePartType; contentStart: number } | null = null;
  private lastEnd = 0;

  constructor(
    private readonly record: MessageOffset,
    private readonly offset: number,
    private readonly end: number,
  ) {}

  get done(): boolean {
    return this.stale || this.verdict !== null;
  }

  line(line: ArchiveLine): void {
    if (this.done) return;
    const index = this.index++;
    this.lastEnd = line.contentEnd;
    if (index === 0) {
      if (!markerMatches(line, this.record)) this.stale = true;
      return;
    }
    if (line.kind === 'marker') {
      this.stale = true;
      return;
    }
    if (this.fence) {
      const start = this.fence.contentStart;
      if (line.kind === 'closer') {
        this.decide(this.fence.kind, start, line.start > start ? line.start - 1 : start);
        this.fence = null;
      } else if (start <= this.offset && line.start > this.end) {
        // Every line starting inside the range was content: no closer cut it.
        this.verdict = { type: this.fence.kind, offset: start };
      }
      return;
    }
    if (index === 1 && line.kind === 'text' && line.head?.startsWith('### ')) return;
    if (line.kind === 'text') {
      if (line.contentEnd <= line.start) return;
      if (this.proseStart === null) {
        if (line.start > this.offset) {
          this.verdict = false;
          return;
        }
        this.proseStart = line.start;
      }
      this.proseEnd = line.contentEnd;
      if (this.proseEnd >= this.end) this.verdict = { type: 'prose', offset: this.proseStart };
    } else if (line.kind === 'opener') {
      this.flushProse();
      if (this.done) return;
      if (line.end > this.offset) {
        this.verdict = false;
        return;
      }
      this.fence = { kind: line.info.kind, contentStart: line.end };
    }
  }

  /** After each chunk: a fence line longer than its closer, reaching past `end`, decides too. */
  pushed(lines: ArchiveLines): void {
    if (this.done || !this.fence || this.fence.contentStart > this.offset) return;
    if (lines.position <= this.end) return;
    const pending = lines.pendingStart;
    if (pending > this.end || lines.position - pending > lines.fenceTicks)
      this.verdict = { type: this.fence.kind, offset: this.fence.contentStart };
  }

  finish(): void {
    if (this.done) return;
    if (this.fence) {
      const start = this.fence.contentStart;
      this.decide(this.fence.kind, start, Math.max(start, this.lastEnd));
    } else {
      this.flushProse();
    }
    if (this.verdict === null) this.verdict = false;
  }

  private flushProse(): void {
    if (this.proseStart === null) return;
    this.decide('prose', this.proseStart, this.proseEnd);
    this.proseStart = null;
  }

  /** A part `[start, stop)` holds the range, refuses it, or lies before it. */
  private decide(type: HistoryArchivePartType, start: number, stop: number): void {
    if (stop <= this.offset) return;
    this.verdict = start <= this.offset && this.end <= stop ? { type, offset: start } : false;
  }
}

function markerMatches(line: ArchiveLine, record: MessageOffset): boolean {
  const fields = line.kind === 'marker' ? line.fields : null;
  return (
    fields !== null && fields.number === record.number && (fields.uuid ?? undefined) === record.uuid
  );
}

/**
 * The part of the message `record` describes that holds `[offset, offset +
 * length)`, false when none does, or null when the range does not hold
 * exactly that message (stale offsets).
 */
export async function partHolding(
  file: ArchiveTextFile,
  record: MessageOffset,
  offset: number,
  length: number,
): Promise<HoldingPart | false | null> {
  if (record.length <= 0 || record.offset + record.length > file.size) return null;
  const probe = new RangeProbe(record, offset, offset + length);
  const lines = new ArchiveLines((line) => probe.line(line), record.offset);
  const end = record.offset + record.length;
  for (let position = record.offset; position < end && !probe.done;) {
    const step = Math.min(TEXT_CALL_BYTES, end - position);
    for await (const chunk of file.chunks(position, step)) {
      lines.push(chunk);
      probe.pushed(lines);
      if (probe.done) break;
    }
    position += step;
  }
  if (!probe.done) {
    lines.end();
    probe.finish();
  }
  if (probe.stale) return null;
  return probe.verdict ?? false;
}
