import { constants as fsConstants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { BoundedJson } from './bounded-json.js';

/**
 * Bounded reading of a JSON Lines transcript by byte offset. Agent neutral.
 *
 * Every call opens the file, reads at most `rawBytes` in 64 KiB chunks and
 * closes it again, so truncation and replacement show at the next call and no
 * handle pins a file the agent deletes. The open refuses a symbolic link, and a
 * caller that checked the path can pass its device and inode so a swap is
 * refused too. Only lines ending in `\n` are emitted, at most 4096 per call.
 * An unfinished last line leaves `next` at its start. Lines up to 64 KiB go
 * through JSON.parse. Longer lines stream through bounded JSON, which can skip
 * a record once its top-level type is known. Lines over 8 MiB are reported as
 * `oversized` by exact size without being held. Nothing here quotes file
 * content in an error.
 */
export const LINE_LIMITS = Object.freeze({
  chunkBytes: 64 * 1024,
  /** Lines up to this size are held whole and parsed with JSON.parse. */
  parseBytes: 64 * 1024,
  /** Lines over this size are `oversized`. */
  maxLineBytes: 8 * 1024 * 1024,
  /** Raw bytes one call reads, see `readLines` for the one exception. */
  rawBytes: 8 * 1024 * 1024,
  /** Most lines one call returns, and most starts one backward scan finds. */
  maxLines: 4096,
  yieldLines: 64,
  yieldBytes: 1024 * 1024,
});

export interface LineFile {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
  stat(): Promise<{ size: number; isFile(): boolean; dev?: number; ino?: number }>;
  close(): Promise<void>;
}

/** How files are opened. Tests inject one that counts reads. */
export interface LineFiles {
  open(path: string): Promise<LineFile>;
}

/** The file a caller checked, compared with the opened handle before any read. */
export interface LineFileIdentity {
  dev: number;
  ino: number;
}

// A link at the final component fails with ELOOP. O_NONBLOCK keeps a FIFO from
// blocking the open, and the regular-file check then refuses it.
const OPEN_FLAGS =
  fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);

const nodeFiles: LineFiles = {
  open: async (path) => {
    // win32 has no O_NOFOLLOW, so check the entry itself. A swap between this
    // check and the open is not caught there, which the roadmap accepts.
    if (fsConstants.O_NOFOLLOW === undefined && (await lstat(path)).isSymbolicLink()) {
      throw Object.assign(new Error('symbolic link'), { code: 'ELOOP' });
    }
    return open(path, OPEN_FLAGS);
  },
};

interface LineSpan {
  /** Byte offset of the line's first byte. */
  offset: number;
  /** Byte offset just after its `\n`. */
  end: number;
  /** Bytes of the line without its `\n` or `\r\n`. */
  bytes: number;
  /**
   * With `boundaryHash`: the hash of the bytes just before `offset` and just
   * before `end`, taken from the same reads as the line itself. Absent where
   * those bytes were not read in this call.
   */
  hashBefore?: string;
  hashAfter?: string;
}

export type TranscriptLine =
  | (LineSpan & {
      kind: 'record';
      /** `json` for JSON.parse, `bounded` when strings or arrays may be cut. */
      parse: 'json' | 'bounded';
      /** Top-level `type` when it is a string of at most 128 characters. */
      type: string | null;
      truncated: boolean;
      /** Something was left out with no `Cut` in its place (bounded JSON `omitted`). */
      omitted: boolean;
      value: unknown;
    })
  /** A line over 64 KiB whose type the caller asked to skip, never built. */
  | (LineSpan & { kind: 'skipped'; type: string })
  | (LineSpan & { kind: 'invalid' })
  | (LineSpan & { kind: 'oversized' });

export type TranscriptLinesErrorCode =
  'missing' | 'not_file' | 'replaced' | 'unreadable' | 'beyond_end' | 'invalid_range';

const ERROR_TEXT: Record<TranscriptLinesErrorCode, string> = {
  missing: 'The transcript file does not exist.',
  not_file: 'The transcript path is not a regular file.',
  replaced: 'The transcript file is not the one that was checked.',
  unreadable: 'The transcript file could not be read.',
  beyond_end: 'The read position is beyond the end of the transcript.',
  invalid_range: 'The read range is not valid.',
};

/** Fixed wording only: never a path, a system message or file content. */
export class TranscriptLinesError extends Error {
  constructor(readonly code: TranscriptLinesErrorCode) {
    super(ERROR_TEXT[code]);
    this.name = 'TranscriptLinesError';
  }
}

export interface ReadLinesOptions {
  /** A line start, or a position inside the oversized line starting at `inside`. Default 0. */
  from?: number;
  /** Set to a previous result's `inside` to resume within an oversized line. */
  inside?: number;
  /** Stop before this byte offset, a line start. Default: the size at open. */
  end?: number;
  /**
   * Stop after this many emitted lines. Blank lines do not count. Clamped to
   * `LINE_LIMITS.maxLines`, which is also the default.
   */
  maxLines?: number;
  maxRawBytes?: number;
  /** For lines over 64 KiB: return true to skip the record once its type is known. */
  skipType?: (type: string) => boolean;
  /** Refuse with `replaced` unless the opened file has this device and inode. */
  identity?: LineFileIdentity;
  files?: LineFiles;
  /** Yields to the event loop. Default: one `setImmediate` turn. */
  pause?: () => Promise<void>;
  /**
   * Hash the up to `bytes` bytes before each line's start and end with
   * `hash`, as the reads see them, so a caller can tell whether a later read
   * saw the same bytes. Costs one extra read of at most `bytes` before `from`.
   */
  boundaryHash?: { bytes: number; hash: (before: Buffer) => string };
}

export interface ReadLinesResult {
  lines: TranscriptLine[];
  /** Where the next call starts. A line start unless `inside` is set. */
  next: number;
  /** Start of the oversized line `next` lies inside, or null. A resume reads one extra byte. */
  inside: number | null;
  /** True when there are no more complete lines before the end of this observation. */
  done: boolean;
  /** File size when it was opened. */
  size: number;
  stats: {
    rawBytes: number;
    /** Largest number of bytes held for one line awaiting JSON.parse. */
    heldBytes: number;
  };
}

const defaultPause = () => new Promise<void>((resolve) => setImmediate(resolve));

const isOffset = (value: number) => Number.isSafeInteger(value) && value >= 0;

async function openFile(
  files: LineFiles,
  path: string,
  identity: LineFileIdentity | undefined,
): Promise<{ file: LineFile; size: number }> {
  let file: LineFile;
  try {
    file = await files.open(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new TranscriptLinesError('missing');
    if (code === 'EISDIR' || code === 'ELOOP') throw new TranscriptLinesError('not_file');
    throw new TranscriptLinesError('unreadable');
  }
  try {
    const info = await file.stat().catch(() => {
      throw new TranscriptLinesError('unreadable');
    });
    if (!info.isFile()) throw new TranscriptLinesError('not_file');
    // Bound to the handle, so a swap after the caller's check is refused.
    if (identity && (info.dev !== identity.dev || info.ino !== identity.ino))
      throw new TranscriptLinesError('replaced');
    return { file, size: info.size };
  } catch (error) {
    await file.close().catch(() => undefined);
    throw error;
  }
}

async function readChunk(file: LineFile, buffer: Buffer, length: number, position: number) {
  try {
    return (await file.read(buffer, 0, length, position)).bytesRead;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'EISDIR')
      throw new TranscriptLinesError('not_file');
    throw new TranscriptLinesError('unreadable');
  }
}

function topLevelType(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' && type.length <= 128 ? type : null;
}

/**
 * Read complete lines forward from `from`.
 *
 * A call stops once it has read `maxRawBytes`, at a line start, with `done`
 * false. A partly read line is read again by the next call, except the first
 * line of a call, which may run on until it ends or turns oversized, so every
 * call makes progress. A call therefore reads at most
 * `max(maxRawBytes, maxLineBytes)` plus one chunk. An oversized line still
 * open at the budget is left mid-way with `inside` set to its start.
 */
export async function readLines(
  path: string,
  options: ReadLinesOptions = {},
): Promise<ReadLinesResult> {
  const from = options.from ?? 0;
  const inside = options.inside;
  const budget = options.maxRawBytes ?? LINE_LIMITS.rawBytes;
  const asked = options.maxLines ?? LINE_LIMITS.maxLines;
  const pause = options.pause ?? defaultPause;
  const boundary = options.boundaryHash;
  if (
    (boundary !== undefined &&
      (!Number.isSafeInteger(boundary.bytes) ||
        boundary.bytes < 1 ||
        boundary.bytes > SPAN_MAX_BYTES)) ||
    !isOffset(from) ||
    (inside !== undefined && (!isOffset(inside) || inside >= from)) ||
    (options.end !== undefined && (!isOffset(options.end) || options.end < from)) ||
    !(asked >= 1) ||
    !(budget >= 1)
  )
    throw new TranscriptLinesError('invalid_range');
  const maxLines = Math.min(asked, LINE_LIMITS.maxLines);

  const { file, size } = await openFile(options.files ?? nodeFiles, path, options.identity);
  const lines: TranscriptLine[] = [];
  const stats = { rawBytes: 0, heldBytes: 0 };
  let builder: BoundedJson | null = null;
  try {
    if (from > size) throw new TranscriptLinesError('beyond_end');
    const limit = Math.min(options.end ?? size, size);
    const buffer = Buffer.allocUnsafe(LINE_LIMITS.chunkBytes);

    // The line in progress.
    let lineStart = inside ?? from;
    let mode: 'small' | 'bounded' | 'oversized' = inside === undefined ? 'small' : 'oversized';
    let lineBytes = inside === undefined ? 0 : from - inside;
    let lastByte = -1;
    if (inside !== undefined) {
      // The byte before `from` may be the `\r` of a `\r\n` the previous call split.
      // This one byte is left out of the budget, so a resume always makes progress.
      const one = Buffer.alloc(1);
      if ((await readChunk(file, one, 1, from - 1)) === 1) lastByte = one[0]!;
    }
    let held: Buffer[] = [];
    let heldLength = 0;
    let decoder: StringDecoder | null = null;

    // With `boundaryHash`: the bytes before the chunk being read, at most
    // `boundary.bytes`, and the hash at the start of the line in progress.
    let window = Buffer.alloc(0);
    let hashing = false;
    let startHash: string | undefined;
    if (boundary) {
      const length = Math.min(boundary.bytes, from);
      const before = Buffer.alloc(length);
      const got = length ? await readChunk(file, before, length, from - length) : 0;
      // A file that shrank under the read gets no hashes, never a short window.
      hashing = got === length;
      window = before;
      if (hashing && inside === undefined) startHash = boundary.hash(window);
    }
    const hashAt = (view: Buffer, upto: number): string => {
      const want = boundary!.bytes;
      const bytes =
        upto >= want
          ? view.subarray(upto - want, upto)
          : Buffer.concat([
              window.subarray(Math.max(0, window.length - (want - upto))),
              view.subarray(0, upto),
            ]);
      return boundary!.hash(bytes);
    };

    let position = from;
    let sinceLines = 0;
    let sinceBytes = 0;
    let stop: 'budget' | 'lines' | null = null;

    const reset = (start: number) => {
      lineStart = start;
      mode = 'small';
      lineBytes = 0;
      lastByte = -1;
      held = [];
      heldLength = 0;
      decoder = null;
      builder?.dispose();
      builder = null;
    };

    const feed = async (piece: Buffer) => {
      if (!piece.length) return;
      lineBytes += piece.length;
      lastByte = piece[piece.length - 1]!;
      if (mode === 'small') {
        if (heldLength + piece.length <= LINE_LIMITS.parseBytes) {
          held.push(Buffer.from(piece));
          heldLength += piece.length;
          stats.heldBytes = Math.max(stats.heldBytes, heldLength);
          return;
        }
        mode = 'bounded';
        builder = new BoundedJson({ skipType: options.skipType });
        decoder = new StringDecoder('utf8');
        const start = Buffer.concat(held, heldLength);
        held = [];
        heldLength = 0;
        await builder.write(decoder.write(start));
      }
      if (mode === 'bounded') {
        if (lineBytes > LINE_LIMITS.maxLineBytes) {
          mode = 'oversized';
          builder?.dispose();
          builder = null;
          decoder = null;
          return;
        }
        if (builder && !builder.skipped && !builder.invalid)
          await builder.write(decoder!.write(piece));
      }
    };

    const complete = async (end: number): Promise<TranscriptLine | null> => {
      const bytes = lineBytes - (lastByte === 0x0d ? 1 : 0);
      const span = { offset: lineStart, end, bytes };
      if (mode === 'oversized') return { kind: 'oversized', ...span };
      if (mode === 'small') {
        if (!bytes) return null;
        let value: unknown;
        try {
          value = JSON.parse(Buffer.concat(held, heldLength).toString('utf8', 0, bytes));
        } catch {
          return { kind: 'invalid', ...span };
        }
        return {
          kind: 'record',
          ...span,
          parse: 'json',
          type: topLevelType(value),
          truncated: false,
          omitted: false,
          value,
        };
      }
      const current = builder!;
      if (!current.skipped && !current.invalid) await current.write(decoder!.end());
      const result = await current.finish();
      if (result.status === 'skipped' && result.type !== null)
        return { kind: 'skipped', ...span, type: result.type };
      if (result.status !== 'ok') return { kind: 'invalid', ...span };
      return {
        kind: 'record',
        ...span,
        parse: 'bounded',
        type: result.type,
        truncated: result.truncated,
        omitted: result.omitted,
        value: result.value,
      };
    };

    reading: while (position < limit) {
      if (stats.rawBytes >= budget) {
        const inProgress = lineBytes > 0;
        // The first line of a call may run on, so a long line cannot stall the reader.
        if (!inProgress || mode === 'oversized' || lineStart !== from) {
          stop = 'budget';
          break;
        }
      }
      const bytesRead = await readChunk(
        file,
        buffer,
        Math.min(buffer.length, limit - position),
        position,
      );
      if (!bytesRead) break; // the file shrank after it was opened
      stats.rawBytes += bytesRead;
      const view = buffer.subarray(0, bytesRead);
      let segment = 0;
      while (segment < bytesRead) {
        const newline = view.indexOf(0x0a, segment);
        const segmentEnd = newline === -1 ? bytesRead : newline;
        await feed(view.subarray(segment, segmentEnd));
        if (segmentEnd === bytesRead) break;
        const end = position + newline + 1;
        const done = await complete(end);
        const endHash = hashing ? hashAt(view, newline + 1) : undefined;
        if (done) {
          if (startHash !== undefined) done.hashBefore = startHash;
          if (endHash !== undefined) done.hashAfter = endHash;
          lines.push(done);
          sinceLines += 1;
        }
        startHash = endHash;
        sinceBytes += end - lineStart;
        reset(end);
        segment = newline + 1;
        if (lines.length >= maxLines) {
          stop = 'lines';
          break reading;
        }
        if (sinceLines >= LINE_LIMITS.yieldLines || sinceBytes >= LINE_LIMITS.yieldBytes) {
          sinceLines = 0;
          sinceBytes = 0;
          await pause();
        }
      }
      if (hashing) {
        const want = boundary!.bytes;
        window =
          bytesRead >= want
            ? Buffer.from(view.subarray(bytesRead - want))
            : Buffer.concat([window, view]).subarray(-want);
      }
      position += bytesRead;
    }

    // An oversized line left open, at the budget or at the end, resumes from inside it.
    if (mode === 'oversized' && lineBytes > 0 && stop !== 'lines')
      return {
        lines,
        next: lineStart + lineBytes,
        inside: lineStart,
        done: stop === null,
        size,
        stats,
      };
    return { lines, next: lineStart, inside: null, done: stop === null, size, stats };
  } finally {
    (builder as BoundedJson | null)?.dispose();
    await file.close().catch(() => undefined);
  }
}

export interface ReadSpansOptions {
  /** Refuse with `replaced` unless the opened file has this device and inode. */
  identity?: LineFileIdentity;
  files?: LineFiles;
}

/** At most this many bytes per span, so a caller cannot ask for a whole file. */
export const SPAN_MAX_BYTES = 4 * 1024;

/**
 * Read a few short byte ranges through one open handle, such as the bytes a
 * page cursor hashes. A range past the end comes back shorter. At most 4096
 * spans of at most 4 KiB each.
 */
export async function readSpans(
  path: string,
  spans: readonly { position: number; length: number }[],
  options: ReadSpansOptions = {},
): Promise<{ size: number; buffers: Buffer[] }> {
  if (
    spans.length > LINE_LIMITS.maxLines ||
    spans.some(
      (span) =>
        !isOffset(span.position) ||
        !Number.isSafeInteger(span.length) ||
        span.length < 0 ||
        span.length > SPAN_MAX_BYTES,
    )
  )
    throw new TranscriptLinesError('invalid_range');
  const { file, size } = await openFile(options.files ?? nodeFiles, path, options.identity);
  try {
    const buffers: Buffer[] = [];
    for (const span of spans) {
      const length = Math.max(0, Math.min(span.length, size - span.position));
      const buffer = Buffer.alloc(length);
      const bytesRead = length ? await readChunk(file, buffer, length, span.position) : 0;
      buffers.push(buffer.subarray(0, bytesRead));
    }
    return { size, buffers };
  } finally {
    await file.close().catch(() => undefined);
  }
}

export interface FindLineStartsOptions {
  /** A line start or the end of the complete lines. Only starts below it are returned. */
  before: number;
  /** Resume a call that ran out of budget: scan only below this offset. */
  scannedFrom?: number;
  /** Clamped to `LINE_LIMITS.maxLines`. */
  count: number;
  maxRawBytes?: number;
  /** Refuse with `replaced` unless the opened file has this device and inode. */
  identity?: LineFileIdentity;
  files?: LineFiles;
}

export interface FindLineStartsResult {
  /** Line starts below `before`, oldest first, at most `count`. */
  starts: number[];
  /** True when the scan reached the start of the file. */
  reachedStart: boolean;
  /** The lowest byte offset examined. Pass it back as `scannedFrom` to continue. */
  scannedFrom: number;
}

/**
 * Find the starts of up to `count` lines before `before`, reading backwards in
 * 64 KiB steps, at most `maxRawBytes` per call.
 */
export async function findLineStarts(
  path: string,
  options: FindLineStartsOptions,
): Promise<FindLineStartsResult> {
  const { before } = options;
  const budget = options.maxRawBytes ?? LINE_LIMITS.rawBytes;
  if (
    !isOffset(before) ||
    !Number.isSafeInteger(options.count) ||
    options.count < 0 ||
    !(budget >= 1) ||
    (options.scannedFrom !== undefined &&
      (!isOffset(options.scannedFrom) || options.scannedFrom > before))
  )
    throw new TranscriptLinesError('invalid_range');
  const count = Math.min(options.count, LINE_LIMITS.maxLines);
  const { file, size } = await openFile(options.files ?? nodeFiles, path, options.identity);
  try {
    if (before > size) throw new TranscriptLinesError('beyond_end');
    const buffer = Buffer.allocUnsafe(LINE_LIMITS.chunkBytes);
    const found: number[] = [];
    // The byte at before - 1 ends the line before `before`, so it starts no line itself.
    let high = options.scannedFrom ?? Math.max(0, before - 1);
    let raw = 0;
    let scannedFrom = high;
    while (high > 0 && found.length < count && raw < budget) {
      const low = Math.max(0, high - buffer.length);
      const bytesRead = await readChunk(file, buffer, high - low, low);
      if (bytesRead !== high - low) throw new TranscriptLinesError('unreadable');
      raw += bytesRead;
      scannedFrom = low;
      for (let index = bytesRead - 1; index >= 0 && found.length < count; index -= 1) {
        if (buffer[index] !== 0x0a) continue;
        const start = low + index + 1;
        if (start < before) found.push(start);
        if (found.length === count) scannedFrom = low + index;
      }
      high = low;
    }
    const reachedStart = high === 0 && found.length < count;
    if (reachedStart && before > 0 && count > 0) found.push(0);
    if (reachedStart) scannedFrom = 0;
    return { starts: found.reverse(), reachedStart, scannedFrom };
  } finally {
    await file.close().catch(() => undefined);
  }
}
