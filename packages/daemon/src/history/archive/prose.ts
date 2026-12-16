/**
 * Prose bytes read back as the owner wrote them (memory and history M6). The
 * archive's one prose escape (`fences.ts`) adds a backslash at the start of a
 * line that could read as a marker or a Puddle opener. A page and a block
 * range can each start or stop anywhere in a line, so the escape is decided
 * per line from the file, never from the piece in hand:
 *
 * - a line start inside the bytes is one at the prose part's first byte or
 *   right after a newline (a range's first byte is checked against the byte
 *   before it),
 * - a line that starts with a backslash is read from the file only as far as
 *   its backslashes, backticks and the dozen characters after them, and
 *   `isEscapedProseLine` decides, so a cut inside the line's start never
 *   changes the verdict,
 * - only that first backslash is removed, an ASCII byte, so a cut inside a
 *   UTF-8 character stays where it was.
 *
 * The result can be shorter than the bytes read. Callers still count file
 * bytes (`shown`, the next range's offset).
 */
import { isEscapedProseLine } from './fences.js';
import { TEXT_CHUNK_BYTES, type ArchiveTextFile } from './text-reader.js';

const NEWLINE = 0x0a;
const BACKSLASH = 0x5c;
const BACKTICK = 0x60;
/** What follows a line's backslashes and backticks that the escape rule looks at. */
const TAIL_BYTES = 16;

/** Whether the line starting at `position` (before `limit`) carries the escape. */
export async function escapedLineAt(
  file: ArchiveTextFile,
  position: number,
  limit: number,
): Promise<boolean> {
  let at = position;
  let backslashes = 0;
  let ticks = 0;
  // Counts the leading runs chunk by chunk: a line of many backslashes is still decided.
  for (;;) {
    if (at >= limit) break;
    const chunk = await file.read(at, Math.min(TEXT_CHUNK_BYTES, limit - at));
    let i = 0;
    while (i < chunk.length && ticks === 0 && chunk[i] === BACKSLASH) {
      backslashes++;
      i++;
    }
    while (i < chunk.length && backslashes > 0 && chunk[i] === BACKTICK) {
      ticks++;
      i++;
    }
    at += i;
    if (i < chunk.length) break;
  }
  if (backslashes === 0) return false;
  const tail = at < limit ? await file.read(at, Math.min(TAIL_BYTES, limit - at)) : Buffer.alloc(0);
  const newline = tail.indexOf(NEWLINE);
  const rest = tail.toString('latin1', 0, newline === -1 ? tail.length : newline);
  return isEscapedProseLine(`\\${'`'.repeat(Math.min(ticks, 3))}${rest}`);
}

/**
 * `bytes`, read from `start` inside a prose part that begins at `partStart`,
 * with the escape removed from every line that starts inside them. `limit`
 * bounds the look at a line's start (the message's end).
 */
export async function unescapeProseBytes(
  file: ArchiveTextFile,
  bytes: Buffer,
  start: number,
  partStart: number,
  limit: number,
): Promise<Buffer> {
  const lineStart =
    start === partStart || (start > 0 && (await file.read(start - 1, 1))[0] === NEWLINE);
  let at = lineStart ? 0 : bytes.indexOf(NEWLINE) + 1;
  if (!lineStart && at === 0) return bytes;
  const drop: number[] = [];
  while (at < bytes.length) {
    if (bytes[at] === BACKSLASH && (await escapedLineAt(file, start + at, limit))) drop.push(at);
    const newline = bytes.indexOf(NEWLINE, at);
    if (newline === -1) break;
    at = newline + 1;
  }
  return without(bytes, drop);
}

function without(bytes: Buffer, drop: number[]): Buffer {
  if (drop.length === 0) return bytes;
  const pieces: Buffer[] = [];
  let from = 0;
  for (const index of drop) {
    pieces.push(bytes.subarray(from, index));
    from = index + 1;
  }
  pieces.push(bytes.subarray(from));
  return Buffer.concat(pieces);
}
