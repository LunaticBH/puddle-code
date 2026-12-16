/**
 * Spool files for the export reader (memory and history M3, roadmap section
 * 4.2). One file holds one conversation (or one project, or the memories),
 * written once and read back as often as the caller likes, until the reader
 * removes it. It is also M2's `Spool`, so the archive writer can spool what it
 * recovers into the same file.
 *
 * A file is a run of records: one kind byte, a 4-byte big-endian length, then
 * the data.
 *
 * - `T`, a piece of a spooled text, as UTF-16LE. UTF-16 keeps every code unit,
 *   lone surrogates included, so a text reads back exactly as the export held
 *   it (UTF-8 would turn a lone surrogate into U+FFFD). A text is a contiguous
 *   run of `T` records.
 * - `M`, one message, as tagged JSON (`record.ts`).
 * - `H`, the conversation's other fields, written last.
 *
 * Names come from the reader (a random token for each read and a counter),
 * never from the export. Files are created exclusively and private (0600 on
 * POSIX).
 */
import { open, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { BacktickMeasure, Utf8Measure } from '../archive/fences.js';
import { HistoryError } from '../errors.js';
import { isStorageFull } from '../../storage/errors.js';
import { SPOOLED, type Spool, type SpooledText, type SpoolWriter } from '../archive/model.js';

const KIND_TEXT = 0x54; // T
const KIND_MESSAGE = 0x4d; // M
const KIND_HEADER = 0x48; // H
const HEAD_BYTES = 5;
/** Writes are batched to about this many bytes. */
const FLUSH_BYTES = 256 * 1024;
/** Characters in one `T` record (64 KiB of UTF-16). */
const TEXT_RECORD_CHARS = 32 * 1024;
/** Bytes read ahead when walking records. */
const READ_AHEAD_BYTES = 64 * 1024;
/** The largest `M` or `H` record (a held value of 8 MiB, every character escaped). */
export const RECORD_BYTES = 64 * 1024 * 1024;
/** Retries of a removal that Windows refused for a moment, and the step between them. */
const REMOVE_RETRIES = 3;
const REMOVE_RETRY_MS = 50;

export type RecordKind = 'message' | 'header';

/** Where each spooled text of a spool file lies, so a record can point at it. */
const locations = new WeakMap<SpooledText, readonly [number, number]>();

/** The `[start, end)` byte range of a text spooled by a `SpoolFile`, or undefined. */
export function spoolLocation(text: SpooledText): readonly [number, number] | undefined {
  return locations.get(text);
}

/** Sets an own property, even one named `__proto__`, as `JSON.parse` does. */
export function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export class SpoolFile implements Spool {
  private handle: FileHandle | null;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private size = 0;
  private textOpen = false;
  private removed = false;

  private constructor(
    readonly path: string,
    handle: FileHandle,
    private readonly onRemoved?: () => void,
    private readonly onWritten?: (bytes: number) => void,
  ) {
    this.handle = handle;
  }

  /**
   * Creates `name` in `dir`, refusing a name that exists. `onRemoved` runs once it is deleted,
   * and `onWritten` sees the bytes of every write (M4's storage check counts them). A full
   * volume is `history_import_storage_full`, and any other failure `history_import_unreadable`
   * with reason `spool`: a file system message names a path, so it never crosses the thread.
   */
  static async create(
    dir: string,
    name: string,
    onRemoved?: () => void,
    onWritten?: (bytes: number) => void,
  ): Promise<SpoolFile> {
    const path = join(dir, name);
    let handle: FileHandle;
    try {
      handle = await open(path, 'wx', 0o600);
    } catch (error) {
      if (isStorageFull(error)) throw new HistoryError('history_import_storage_full');
      throw new HistoryError('history_import_unreadable', { reason: 'spool' });
    }
    return new SpoolFile(path, handle, onRemoved, onWritten);
  }

  /** Bytes written so far, buffered or not. */
  get offset(): number {
    return this.size;
  }

  get sealed(): boolean {
    return this.handle === null;
  }

  /** M2's `Spool`: a writer for one text. One at a time. */
  create(): SpoolWriter {
    if (this.handle === null) throw new Error('spool file already sealed');
    if (this.textOpen) throw new Error('a spooled text is already being written');
    this.textOpen = true;
    const start = this.size;
    const bytes = new Utf8Measure();
    const run = new BacktickMeasure();
    let finished = false;
    return {
      write: async (chunk: string): Promise<void> => {
        if (finished) throw new Error('spool already finished');
        if (chunk === '') return;
        bytes.push(chunk);
        run.push(chunk);
        for (let at = 0; at < chunk.length; at += TEXT_RECORD_CHARS) {
          await this.append(
            KIND_TEXT,
            Buffer.from(chunk.slice(at, at + TEXT_RECORD_CHARS), 'utf16le'),
          );
        }
      },
      finish: async (): Promise<SpooledText> => {
        finished = true;
        this.textOpen = false;
        return this.text(start, this.size, bytes.end(), run.longest);
      },
    };
  }

  /** Appends a message or the header. Resolves to the record's offset. */
  async appendRecord(kind: RecordKind, json: string): Promise<number> {
    const data = Buffer.from(json, 'utf8');
    if (data.length > RECORD_BYTES) throw new RangeError('spool record too large');
    const at = this.size;
    await this.append(kind === 'message' ? KIND_MESSAGE : KIND_HEADER, data);
    return at;
  }

  /** Writes what is buffered and closes the write handle. Reading needs a sealed file. */
  async seal(): Promise<void> {
    if (this.handle === null) return;
    const handle = this.handle;
    try {
      await this.flush();
    } finally {
      this.handle = null;
      await handle.close();
    }
  }

  /**
   * Closes and deletes the file. Never throws, so a cleanup failure never replaces what the
   * read returns or throws. Resolves to whether the file is gone. One that is not stays this
   * object's to remove, so a later call tries again. Node retries a Windows `EBUSY` or
   * `EPERM` (an indexer or a virus scanner holding the file) a few times first.
   */
  async remove(): Promise<boolean> {
    if (this.removed) return true;
    const handle = this.handle;
    this.handle = null;
    this.pending = [];
    this.pendingBytes = 0;
    if (handle) await handle.close().catch(() => {});
    try {
      await rm(this.path, { force: true, maxRetries: REMOVE_RETRIES, retryDelay: REMOVE_RETRY_MS });
    } catch {
      return false;
    }
    this.removed = true;
    this.onRemoved?.();
    return true;
  }

  /** The messages in order, as the raw JSON text of each `M` record, stopping at the header. */
  async *messageRecords(): AsyncIterable<string> {
    const reader = await this.reader();
    try {
      for (;;) {
        const head = await reader.read(HEAD_BYTES);
        if (head.length < HEAD_BYTES) throw new Error('spool file ended early');
        const kind = head[0]!;
        const length = head.readUInt32BE(1);
        if (kind === KIND_HEADER) return;
        if (kind === KIND_TEXT) {
          await reader.skip(length);
          continue;
        }
        if (kind !== KIND_MESSAGE || length > RECORD_BYTES) throw new Error('bad spool record');
        const data = await reader.read(length);
        if (data.length < length) throw new Error('spool file ended early');
        yield data.toString('utf8');
      }
    } finally {
      await reader.close();
    }
  }

  /** The `H` record at `offset`, as its raw JSON text. */
  async headerRecord(offset: number): Promise<string> {
    const reader = await this.reader(offset);
    try {
      const head = await reader.read(HEAD_BYTES);
      if (head.length < HEAD_BYTES || head[0] !== KIND_HEADER) throw new Error('bad spool record');
      const length = head.readUInt32BE(1);
      if (length > RECORD_BYTES) throw new Error('bad spool record');
      const data = await reader.read(length);
      if (data.length < length) throw new Error('spool file ended early');
      return data.toString('utf8');
    } finally {
      await reader.close();
    }
  }

  /** A spooled text whose records lie between `start` and `end`. */
  text(start: number, end: number, bytes: number, longestBacktickRun: number): SpooledText {
    const text: SpooledText = {
      [SPOOLED]: true,
      bytes,
      longestBacktickRun,
      chunks: () => this.textChunks(start, end),
    };
    locations.set(text, [start, end]);
    return text;
  }

  private async *textChunks(start: number, end: number): AsyncIterable<string> {
    const reader = await this.reader(start);
    try {
      let at = start;
      while (at < end) {
        const head = await reader.read(HEAD_BYTES);
        if (head.length < HEAD_BYTES || head[0] !== KIND_TEXT) throw new Error('bad spool record');
        const length = head.readUInt32BE(1);
        const data = await reader.read(length);
        if (data.length < length) throw new Error('spool file ended early');
        at += HEAD_BYTES + length;
        yield data.toString('utf16le');
      }
    } finally {
      await reader.close();
    }
  }

  private async reader(offset = 0): Promise<RecordReader> {
    if (this.handle !== null) throw new Error('spool file not sealed');
    if (this.removed) throw new Error('spool file removed');
    return new RecordReader(await open(this.path, 'r'), offset);
  }

  private async append(kind: number, data: Buffer): Promise<void> {
    if (this.handle === null) throw new Error('spool file already sealed');
    const head = Buffer.allocUnsafe(HEAD_BYTES);
    head[0] = kind;
    head.writeUInt32BE(data.length, 1);
    this.pending.push(head, data);
    this.pendingBytes += HEAD_BYTES + data.length;
    this.size += HEAD_BYTES + data.length;
    if (this.pendingBytes >= FLUSH_BYTES) await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.pendingBytes === 0 || this.handle === null) return;
    const buffer = this.pending.length === 1 ? this.pending[0]! : Buffer.concat(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    let written = 0;
    while (written < buffer.length) {
      const { bytesWritten } = await this.handle.write(buffer, written, buffer.length - written);
      written += bytesWritten;
    }
    this.onWritten?.(buffer.length);
  }
}

/** Sequential reads with a small read-ahead. */
class RecordReader {
  private buffer = Buffer.alloc(0);

  constructor(
    private readonly handle: FileHandle,
    private position: number,
  ) {}

  async read(length: number): Promise<Buffer> {
    if (this.buffer.length < length) await this.fill(length);
    const out = this.buffer.subarray(0, Math.min(length, this.buffer.length));
    this.buffer = this.buffer.subarray(out.length);
    return out;
  }

  async skip(length: number): Promise<void> {
    if (length <= this.buffer.length) {
      this.buffer = this.buffer.subarray(length);
      return;
    }
    this.position += length - this.buffer.length;
    this.buffer = Buffer.alloc(0);
  }

  close(): Promise<void> {
    return this.handle.close();
  }

  private async fill(length: number): Promise<void> {
    const want = Math.max(length, READ_AHEAD_BYTES) - this.buffer.length;
    const next = Buffer.allocUnsafe(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await this.handle.read(next, got, want - got, this.position);
      if (bytesRead === 0) break;
      got += bytesRead;
      this.position += bytesRead;
    }
    this.buffer = Buffer.concat([this.buffer, next.subarray(0, got)]);
  }
}
