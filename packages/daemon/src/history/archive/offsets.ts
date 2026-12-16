/**
 * The offsets file beside each archived chat, `<uuid>.offsets` (memory and
 * history M4, roadmap section 4.2). It records where each message starts and
 * how long it is, and the chat file's byte size, so a stale one is detected.
 *
 * Fixed-width text, not JSON: a header line and one line per message, each of
 * a known length, so a reader takes the range of messages it needs with one
 * positioned read and never parses the whole file. A chat of 100,000 messages
 * gives a file of about 7 MB, which M6's page read must not parse on the
 * daemon's thread.
 *
 * ```
 * puddle-offsets 1 <file bytes, 16 digits> <messages, 9 digits>\n
 * <offset, 16 digits> <length, 16 digits> <uuid, or 36 hyphens>\n   (one per message, in order)
 * ```
 *
 * M6 and M8a read it with `readOffsets`. A missing or stale file is rebuilt by
 * one marker scan (M6).
 */
import { join } from 'node:path';
import { openRegular, replaceFile, type ArchiveFs, type RenameRetry } from '../files.js';
import type { MessageOffset } from './format.js';

export const OFFSETS_VERSION = 1;
/** `puddle-offsets 1 ` + 16 + ` ` + 9 + `\n`. */
export const OFFSETS_HEADER_BYTES = 44;
/** 16 + ` ` + 16 + ` ` + 36 + `\n`. */
export const OFFSETS_RECORD_BYTES = 71;
const NO_UUID = '-'.repeat(36);
const HEADER = /^puddle-offsets 1 (\d{16}) (\d{9})\n$/;
const RECORD =
  /^(\d{16}) (\d{16}) ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|-{36})\n$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function offsetsName(uuid: string): string {
  return `${uuid}.offsets`;
}

const digits = (value: number, width: number) => {
  if (!Number.isSafeInteger(value) || value < 0 || String(value).length > width) {
    throw new RangeError('offset out of range');
  }
  return String(value).padStart(width, '0');
};

export function offsetsHeader(fileBytes: number, messages: number): string {
  return `puddle-offsets ${OFFSETS_VERSION} ${digits(fileBytes, 16)} ${digits(messages, 9)}\n`;
}

export function offsetsRecord(message: MessageOffset): string {
  const uuid = message.uuid !== undefined && UUID.test(message.uuid) ? message.uuid : NO_UUID;
  return `${digits(message.offset, 16)} ${digits(message.length, 16)} ${uuid}\n`;
}

/** Writes `dir/<uuid>.offsets` through a temp file and a rename. */
export function writeOffsets(
  fs: ArchiveFs,
  dir: string,
  uuid: string,
  fileBytes: number,
  messages: readonly MessageOffset[],
  retry: RenameRetry,
): Promise<'done' | 'busy'> {
  function* lines(): Iterable<string> {
    yield offsetsHeader(fileBytes, messages.length);
    for (const message of messages) yield offsetsRecord(message);
  }
  return replaceFile(fs, dir, offsetsName(uuid), lines(), retry);
}

export interface OffsetsHeader {
  fileBytes: number;
  messages: number;
}

export function parseOffsetsHeader(line: string): OffsetsHeader | null {
  const match = HEADER.exec(line);
  return match ? { fileBytes: Number(match[1]), messages: Number(match[2]) } : null;
}

/** Whether an offsets file of `offsetsBytes` with `header` describes a chat file of `chatBytes`. */
export function offsetsValid(
  header: OffsetsHeader,
  offsetsBytes: number,
  chatBytes: number,
): boolean {
  return (
    header.fileBytes === chatBytes &&
    offsetsBytes === OFFSETS_HEADER_BYTES + header.messages * OFFSETS_RECORD_BYTES
  );
}

export type OffsetsRead =
  | { state: 'missing' }
  /** Not a regular file, a header that does not parse, or a size that does not match. */
  | { state: 'stale' }
  | { state: 'ok'; total: number; messages: MessageOffset[] };

/**
 * Messages `from` to `to` (numbers from 1, inclusive) of the offsets file at
 * `path` for a chat file of `chatBytes`, reading only the header and those
 * lines. A range past the end is cut to it.
 */
export async function readOffsets(
  fs: ArchiveFs,
  path: string,
  chatBytes: number,
  range: { from: number; to: number },
): Promise<OffsetsRead> {
  // The type is checked before the open and on the handle, so a FIFO never blocks (X1).
  // Offsets are derived, so a passing fault on opening them reads as stale and they are rebuilt.
  let opened;
  try {
    opened = await openRegular(fs, path);
  } catch {
    return { state: 'stale' };
  }
  if (opened.state === 'missing') return { state: 'missing' };
  if (opened.state === 'unsafe') return { state: 'stale' };
  const handle = opened.handle;
  try {
    return await readOffsetsFrom(
      (buffer, offset, length, position) => handle.read(buffer, offset, length, position),
      opened.size,
      chatBytes,
      range,
    );
  } finally {
    await handle.close().catch(() => {});
  }
}

/** A positioned read of an offsets file another module opened. */
export type OffsetsReadFn = (
  buffer: Buffer,
  offset: number,
  length: number,
  position: number,
) => Promise<{ bytesRead: number }>;

/**
 * Messages `from` to `to` of an offsets file of `offsetsBytes` read through
 * `read`, for a chat file of `chatBytes`: the header and those lines only.
 * The archive reader (M6) passes its guarded handle.
 */
export async function readOffsetsFrom(
  read: OffsetsReadFn,
  offsetsBytes: number,
  chatBytes: number,
  range: { from: number; to: number },
): Promise<OffsetsRead> {
  const head = Buffer.alloc(OFFSETS_HEADER_BYTES);
  const { bytesRead } = await read(head, 0, head.length, 0);
  const header = parseOffsetsHeader(head.subarray(0, bytesRead).toString('latin1'));
  if (!header || !offsetsValid(header, offsetsBytes, chatBytes)) return { state: 'stale' };
  const from = Math.max(1, Math.floor(range.from));
  const to = Math.min(header.messages, Math.floor(range.to));
  const messages: MessageOffset[] = [];
  if (to < from) return { state: 'ok', total: header.messages, messages };
  const length = (to - from + 1) * OFFSETS_RECORD_BYTES;
  const body = Buffer.alloc(length);
  let got = 0;
  const start = OFFSETS_HEADER_BYTES + (from - 1) * OFFSETS_RECORD_BYTES;
  while (got < length) {
    const step = await read(body, got, length - got, start + got);
    if (step.bytesRead === 0) return { state: 'stale' };
    got += step.bytesRead;
  }
  for (let i = 0; i < to - from + 1; i++) {
    const line = body.toString('latin1', i * OFFSETS_RECORD_BYTES, (i + 1) * OFFSETS_RECORD_BYTES);
    const match = RECORD.exec(line);
    if (!match) return { state: 'stale' };
    const offset = Number(match[1]);
    const size = Number(match[2]);
    if (offset + size > chatBytes) return { state: 'stale' };
    const uuid = match[3]!;
    messages.push({
      number: from + i,
      offset,
      length: size,
      ...(uuid === NO_UUID ? {} : { uuid }),
    });
  }
  return { state: 'ok', total: header.messages, messages };
}

/** Reads the offsets file `<uuid>.offsets` in `dir` for messages `from` to `to`. */
export function readChatOffsets(
  fs: ArchiveFs,
  dir: string,
  uuid: string,
  chatBytes: number,
  range: { from: number; to: number },
): Promise<OffsetsRead> {
  return readOffsets(fs, join(dir, offsetsName(uuid)), chatBytes, range);
}
