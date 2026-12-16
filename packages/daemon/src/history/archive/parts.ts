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
 *   and `unescapeProse` removes it from the text a page shows.
 *
 * A layout reads the whole message, in calls of at most `TEXT_CALL_BYTES`,
 * and lists at most `HISTORY_ARCHIVE_LIMITS.parts` parts: the bytes of the
 * rest are reported as one range.
 */
import { HISTORY_ARCHIVE_LIMITS, type HistoryArchivePartType } from '@puddle/shared';
import { ArchiveLines, unescapeProse, type ArchiveLine, type FenceInfo } from './fences.js';
import type { MessageOffset } from './format.js';
import { TEXT_CALL_BYTES, utf8Boundary, type ArchiveTextFile } from './text-reader.js';

export interface PartSpan {
  type: HistoryArchivePartType;
  name: string | null;
  offset: number;
  length: number;
}

export interface MessageLayout {
  number: number;
  sender: string | null;
  time: string | null;
  uuid: string | null;
  parts: PartSpan[];
  /** The bytes of parts past the listing cap, else null. */
  rest: { offset: number; length: number } | null;
}

class Layout {
  readonly parts: PartSpan[] = [];
  rest: { offset: number; length: number } | null = null;
  stale = false;
  sender: string | null = null;
  time: string | null = null;
  uuid: string | null = null;
  private index = 0;
  private proseStart: number | null = null;
  private proseEnd = 0;
  private fence: { info: FenceInfo; contentStart: number } | null = null;
  private lastEnd = 0;

  constructor(
    private readonly record: MessageOffset,
    private readonly maxParts: number,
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
      const fields = line.kind === 'marker' ? line.fields : null;
      if (
        !fields ||
        fields.number !== this.record.number ||
        (fields.uuid ?? undefined) !== this.record.uuid
      ) {
        this.stale = true;
        return;
      }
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
        if (this.proseStart === null) this.proseStart = line.start;
        this.proseEnd = line.contentEnd;
      }
    } else if (line.kind === 'opener') {
      this.flushProse();
      if (this.done) return;
      if (this.parts.length >= this.maxParts) {
        this.rest = { offset: line.start, length: this.messageEnd - line.start };
        return;
      }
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

  private pushFence(offset: number, length: number): void {
    const info = this.fence!.info;
    this.fence = null;
    this.parts.push({ type: info.kind, name: info.name, offset, length });
  }

  private flushProse(): void {
    if (this.proseStart === null) return;
    const offset = this.proseStart;
    this.proseStart = null;
    if (this.parts.length >= this.maxParts) {
      this.rest = { offset, length: this.messageEnd - offset };
      return;
    }
    this.parts.push({ type: 'prose', name: null, offset, length: this.proseEnd - offset });
  }
}

/**
 * The layout of the message `record` describes, or null when its range does
 * not hold exactly that message (stale offsets).
 */
export async function layoutMessage(
  file: ArchiveTextFile,
  record: MessageOffset,
  maxParts: number = HISTORY_ARCHIVE_LIMITS.parts,
): Promise<MessageLayout | null> {
  if (record.length <= 0 || record.offset + record.length > file.size) return null;
  const layout = new Layout(record, maxParts);
  const lines = new ArchiveLines((line) => layout.line(line), record.offset);
  const end = record.offset + record.length;
  for (let position = record.offset; position < end && !layout.done;) {
    const step = Math.min(TEXT_CALL_BYTES, end - position);
    for await (const chunk of file.chunks(position, step)) {
      lines.push(chunk);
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
    number: record.number,
    sender: layout.sender,
    time: layout.time,
    uuid: layout.uuid,
    parts: layout.parts,
    rest: layout.rest,
  };
}

/**
 * The first `allowance` bytes of `span` as text, cut back to a character
 * boundary, with how many file bytes it shows. Prose loses its escape.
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
  const raw = bytes.toString('utf8', 0, shown);
  return { text: span.type === 'prose' ? unescapeProse(raw) : raw, shown };
}

/** Whether `[offset, offset + length)` lies inside one part of `layout`. */
export function insidePart(layout: MessageLayout, offset: number, length: number): boolean {
  return layout.parts.some(
    (part) => offset >= part.offset && offset + length <= part.offset + part.length,
  );
}
