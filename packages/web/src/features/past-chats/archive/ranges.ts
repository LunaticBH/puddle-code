import { HISTORY_ARCHIVE_LIMITS, type HistoryArchivePart } from '@puddle/shared';

/**
 * Reading the rest of a part the page cut (`shown < length`) through the
 * `block` route. Ranges are byte ranges of the chat file, at most 256 KiB
 * each. Their bytes are joined and decoded as UTF-8 once, so a range cut
 * inside a character is harmless. A prose range comes back with the
 * archive's escapes removed and so can be shorter than asked: the next range
 * still starts where the last one was asked to end.
 */

export interface Range {
  offset: number;
  length: number;
}

export const RANGE_BYTES = HISTORY_ARCHIVE_LIMITS.rangeBytes;

/**
 * The most of one part's file bytes the viewer puts in the page. Past it the
 * part says how much it shows of how much and offers the whole part as a
 * download built from the same ranges, so a 200 MiB tool result never becomes
 * 200 MiB of DOM.
 */
export const PART_DOM_BYTES = 8 * 1024 * 1024;

/**
 * The cap for a prose part, which renders through Markdown on the main thread
 * in one pass, far slower than plain text. Past it the part says so and
 * offers the whole part as a download, as above.
 */
export const PROSE_DOM_BYTES = 1024 * 1024;

type PartType = HistoryArchivePart['type'];

/** How much of a part of this kind may go into the page. */
export function domCap(type: PartType): number {
  return type === 'prose' ? PROSE_DOM_BYTES : PART_DOM_BYTES;
}

interface PartBytes {
  type: PartType;
  offset: number;
  length: number;
  shown: number;
}

/**
 * A range came from another kind of part than the one asked for: the chat
 * file was rewritten (an import replaced or rendered the chat again) since
 * the page with these offsets was read. Its bytes are never joined.
 */
export class PartChangedError extends Error {
  constructor() {
    super('The chat changed since this page was read.');
    this.name = 'PartChangedError';
  }
}

/** Ranges covering a part from `offset + shown` up to `limit` bytes of it. */
export function planRanges(
  part: Omit<PartBytes, 'type'>,
  limit = Number.POSITIVE_INFINITY,
): Range[] {
  const end = part.offset + Math.min(part.length, limit);
  const ranges: Range[] = [];
  for (let start = part.offset + part.shown; start < end; start += RANGE_BYTES) {
    ranges.push({ offset: start, length: Math.min(RANGE_BYTES, end - start) });
  }
  return ranges;
}

/** A range's bytes, and the kind of part the host says the range lies in. */
export interface RangeReply {
  bytes: Uint8Array;
  /** The `x-puddle-part` header, null when the reply had none. */
  part: string | null;
}

export type RangeFetch = (range: Range, signal: AbortSignal) => Promise<RangeReply>;

/**
 * Reads ranges in order, one at a time, stopping at the first abort. Every
 * range must lie in a part of the kind asked for, or the read stops with
 * `PartChangedError`.
 */
export async function readRanges(
  ranges: readonly Range[],
  type: PartType,
  fetch: RangeFetch,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  for (const [index, range] of ranges.entries()) {
    signal.throwIfAborted();
    const reply = await fetch(range, signal);
    signal.throwIfAborted();
    if (reply.part !== type) throw new PartChangedError();
    chunks.push(reply.bytes);
    progress?.(index + 1, ranges.length);
  }
  return chunks;
}

function join(chunks: readonly Uint8Array[]): Uint8Array {
  const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const joined = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.length;
  }
  return joined;
}

/** The length of `bytes` without a trailing, incomplete UTF-8 character. */
function boundary(bytes: Uint8Array): number {
  let end = bytes.length;
  let back = 0;
  // Step back over continuation bytes to the character's lead byte.
  while (back < 3 && end - back - 1 >= 0 && (bytes[end - back - 1]! & 0xc0) === 0x80) back += 1;
  const leadAt = end - back - 1;
  if (leadAt < 0) return end;
  const lead = bytes[leadAt]!;
  const needed = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  if (needed > back + 1) end = leadAt;
  return end;
}

export interface ReadPart {
  /** The part's text: what the page showed, then the rest as read. */
  text: string;
  /** True when the cap stopped the read before the part's end. */
  capped: boolean;
  /** File bytes of the part now shown, from its start. */
  read: number;
}

/**
 * The whole of a cut part, or its first `domCap` bytes when it is larger.
 * Cancelled by the signal: Show all is cancellable and aborted on unmount.
 */
export async function readPart(
  part: PartBytes & { text: string },
  fetch: RangeFetch,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<ReadPart> {
  const cap = domCap(part.type);
  const ranges = planRanges(part, cap);
  const capped = part.length > cap;
  const joined = join(await readRanges(ranges, part.type, fetch, signal, progress));
  const bytes = capped ? joined.subarray(0, boundary(joined)) : joined;
  return {
    text: part.text + new TextDecoder().decode(bytes),
    capped,
    read: Math.min(part.length, cap),
  };
}

/**
 * The whole part as a file, from its first byte, built from ranges without
 * decoding: the download a capped part offers.
 */
export async function partBlob(
  part: PartBytes,
  fetch: RangeFetch,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<Blob> {
  const chunks = await readRanges(
    planRanges({ ...part, shown: 0 }),
    part.type,
    fetch,
    signal,
    progress,
  );
  return new Blob(chunks as BlobPart[], { type: 'text/plain;charset=utf-8' });
}
