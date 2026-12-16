import { HISTORY_ARCHIVE_LIMITS } from '@puddle/shared';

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

interface PartBytes {
  offset: number;
  length: number;
  shown: number;
}

/** Ranges covering a part from `offset + shown` up to `limit` bytes of it. */
export function planRanges(part: PartBytes, limit = Number.POSITIVE_INFINITY): Range[] {
  const end = part.offset + Math.min(part.length, limit);
  const ranges: Range[] = [];
  for (let start = part.offset + part.shown; start < end; start += RANGE_BYTES) {
    ranges.push({ offset: start, length: Math.min(RANGE_BYTES, end - start) });
  }
  return ranges;
}

export type RangeFetch = (range: Range, signal: AbortSignal) => Promise<Uint8Array>;

/** Reads ranges in order, one at a time, stopping at the first abort. */
export async function readRanges(
  ranges: readonly Range[],
  fetch: RangeFetch,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  for (const [index, range] of ranges.entries()) {
    signal.throwIfAborted();
    chunks.push(await fetch(range, signal));
    signal.throwIfAborted();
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
 * The whole of a cut part, or its first `PART_DOM_BYTES` when it is larger.
 * Cancelled by the signal: Show all is cancellable and aborted on unmount.
 */
export async function readPart(
  part: PartBytes & { text: string },
  fetch: RangeFetch,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<ReadPart> {
  const ranges = planRanges(part, PART_DOM_BYTES);
  const capped = part.length > PART_DOM_BYTES;
  const joined = join(await readRanges(ranges, fetch, signal, progress));
  const bytes = capped ? joined.subarray(0, boundary(joined)) : joined;
  return {
    text: part.text + new TextDecoder().decode(bytes),
    capped,
    read: Math.min(part.length, PART_DOM_BYTES),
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
  const chunks = await readRanges(planRanges({ ...part, shown: 0 }), fetch, signal, progress);
  return new Blob(chunks as BlobPart[], { type: 'text/plain;charset=utf-8' });
}
