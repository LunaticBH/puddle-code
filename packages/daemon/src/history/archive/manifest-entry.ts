/**
 * One chat's manifest record, read on the daemon's thread (memory and history
 * M16b) without reading the whole manifest into memory. `readManifest` reads
 * every line and runs only in the worker; this reads the header line, scans
 * for one entry's line start and parses that line alone.
 *
 * Why it may run on the daemon's thread: at the archive's cap of 100,000
 * chats (about 55 MB) a scan in 64 KiB reads took under 100 ms with the event
 * loop never held more than about 5 ms (measured in the M16b brief). Only one
 * line is parsed. The 500 ms deadline bounds a cold disk. It is checked before
 * each read, never armed: there is no timer.
 *
 * Why it should not fail an import: the caller opens the manifest only while
 * the profile has no import staged or running. A manifest rename that meets
 * this handle on Windows is retried for about 1.5 s by `renameRetrying`. No
 * read starts after 500 ms, but one read already in flight cannot be cut
 * short, so the handle is held for 500 ms plus that read: one 64 KiB read, or
 * at most one 1 MiB line. On a stalled disk that read can outlast the retry.
 * An import is busy from its upload's start, long before its first manifest
 * write, so the writers a stalled read can meet are the archive list's and
 * the index's reconcile (`archive/view.ts`), which are not gated: their
 * rename answers busy, the reconcile keeps what it read and writes again on
 * the next read, and only a rebuild answers a retryable `history_busy`. This
 * is a known limit, recorded in SPEC and the acceptance record. On POSIX a
 * rename over an open file always succeeds.
 *
 * It never throws a file fault. Every answer that opened the file closes it.
 * It logs nothing, and its messages never hold a path or a uuid.
 */
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { nodeArchiveFs, openRegular, type ArchiveFs } from '../files.js';
import {
  MANIFEST_FILE,
  MANIFEST_VERSION,
  manifestEntrySchema,
  manifestHeaderSchema,
  type ManifestEntry,
} from './manifest.js';

/** The lookup's deadline, checked before each read. */
export const MANIFEST_LOOKUP_MS = 500;
/** Bytes of one scan read. */
export const MANIFEST_LOOKUP_CHUNK_BYTES = 64 * 1024;
/** Bytes read for the header line. */
export const MANIFEST_HEADER_BYTES = 4 * 1024;
/** The longest entry line read. */
export const MANIFEST_ENTRY_LINE_BYTES = 1024 * 1024;
/** Lookups `HistoryArchive` keeps, by profile and chat. */
export const MANIFEST_LOOKUP_CACHE = 256;

export type ManifestLookupUnknown = 'manifest_unreadable' | 'manifest_slow' | 'archive_changed';

export type ManifestLookup =
  | { state: 'found'; entry: ManifestEntry }
  /** No manifest, or no line for this uuid. */
  | { state: 'absent' }
  | { state: 'unknown'; reason: ManifestLookupUnknown };

export interface ManifestLookupDeps {
  fs?: Pick<ArchiveFs, 'lstat' | 'open'>;
  /** `performance.now` by default. */
  clock?: () => number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NEWLINE = 0x0a;

/** A file's identity and size: `dev:ino:size:mtimeNs`. */
export function manifestSignature(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}`;
}

/** The manifest's current signature from one `lstat`, or null when it is not there or not a file. */
export async function currentManifestSignature(
  dir: string,
  fs: Pick<ArchiveFs, 'lstat'> = nodeArchiveFs,
): Promise<string | null> {
  try {
    const stats = (await fs.lstat(join(dir, MANIFEST_FILE), { bigint: true })) as BigIntStats;
    if (stats.isSymbolicLink() || !stats.isFile()) return null;
    return manifestSignature(stats);
  } catch {
    return null;
  }
}

const unknown = (reason: ManifestLookupUnknown): ManifestLookup => ({ state: 'unknown', reason });

/** Chat `uuid`'s record in `dir/manifest.jsonl`, with the signature of the file it read. */
export async function lookupManifestEntry(
  dir: string,
  uuid: string,
  deps: ManifestLookupDeps = {},
): Promise<{ lookup: ManifestLookup; signature: string | null }> {
  if (!UUID.test(uuid)) throw new Error('invalid uuid');
  const fs = deps.fs ?? nodeArchiveFs;
  const clock = deps.clock ?? (() => performance.now());
  const started = clock();
  const path = join(dir, MANIFEST_FILE);
  let seen: BigIntStats;
  try {
    seen = (await fs.lstat(path, { bigint: true })) as BigIntStats;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ENOENT')
      return { lookup: { state: 'absent' }, signature: null };
    return { lookup: unknown('manifest_unreadable'), signature: null };
  }
  if (seen.isSymbolicLink() || !seen.isFile())
    return { lookup: unknown('manifest_unreadable'), signature: null };
  const before = manifestSignature(seen);
  let opened;
  try {
    opened = await openRegular(fs, path);
  } catch {
    return { lookup: unknown('manifest_unreadable'), signature: null };
  }
  if (opened.state === 'missing') return { lookup: { state: 'absent' }, signature: null };
  if (opened.state === 'unsafe') return { lookup: unknown('manifest_unreadable'), signature: null };
  const handle = opened.handle;
  try {
    let after: BigIntStats;
    try {
      after = await handle.stat({ bigint: true });
    } catch {
      return { lookup: unknown('manifest_unreadable'), signature: null };
    }
    const signature = manifestSignature(after);
    if (signature !== before) return { lookup: unknown('archive_changed'), signature };
    const lookup = await scan(handle, Number(after.size), uuid, clock, started);
    return { lookup, signature };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Reads up to `length` bytes at `position` into `buffer` from `offset`, answering how many arrived. */
async function readInto(
  handle: FileHandle,
  buffer: Buffer,
  offset: number,
  position: number,
  length: number,
): Promise<number> {
  let got = 0;
  while (got < length) {
    const { bytesRead } = await handle.read(buffer, offset + got, length - got, position + got);
    if (bytesRead === 0) break;
    got += bytesRead;
  }
  return got;
}

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const got = await readInto(handle, buffer, 0, position, length);
  return got === length ? buffer : buffer.subarray(0, got);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function scan(
  handle: FileHandle,
  size: number,
  uuid: string,
  clock: () => number,
  started: number,
): Promise<ManifestLookup> {
  const late = () => clock() - started > MANIFEST_LOOKUP_MS;
  try {
    if (late()) return unknown('manifest_slow');
    const head = await readAt(handle, 0, Math.min(size, MANIFEST_HEADER_BYTES));
    const headerEnd = head.indexOf(NEWLINE);
    if (headerEnd < 0) return unknown('manifest_unreadable');
    const header = manifestHeaderSchema.safeParse(
      parseJson(head.subarray(0, headerEnd).toString('utf8')),
    );
    if (!header.success || header.data.version > MANIFEST_VERSION)
      return unknown('manifest_unreadable');
    // A JSON string holds no unescaped quote, so the needle cannot match inside
    // another entry's text, and its newline anchors it to a line start.
    const needle = Buffer.from(`\n{"uuid":"${uuid}"`, 'utf8');
    // One buffer for the whole scan: the carried tail of the last read, then the next read.
    const buffer = Buffer.allocUnsafe(needle.length - 1 + MANIFEST_LOOKUP_CHUNK_BYTES);
    let position = headerEnd;
    let carry = 0;
    while (position < size) {
      if (late()) return unknown('manifest_slow');
      const want = Math.min(MANIFEST_LOOKUP_CHUNK_BYTES, size - position);
      const got = await readInto(handle, buffer, carry, position, want);
      if (got === 0) return unknown('archive_changed');
      const window = buffer.subarray(0, carry + got);
      const at = window.indexOf(needle);
      if (at >= 0) return line(handle, size, position - carry + at + 1, clock, started);
      position += got;
      const keep = Math.min(needle.length - 1, window.length);
      window.copy(buffer, 0, window.length - keep);
      carry = keep;
    }
    return { state: 'absent' };
  } catch {
    return unknown('manifest_unreadable');
  }
}

/** The entry line starting at `start` (its `{`), parsed. */
async function line(
  handle: FileHandle,
  size: number,
  start: number,
  clock: () => number,
  started: number,
): Promise<ManifestLookup> {
  const parts: Buffer[] = [];
  let length = 0;
  let position = start;
  for (;;) {
    if (position >= size) return unknown('manifest_unreadable');
    if (clock() - started > MANIFEST_LOOKUP_MS) return unknown('manifest_slow');
    const want = Math.min(
      MANIFEST_LOOKUP_CHUNK_BYTES,
      size - position,
      MANIFEST_ENTRY_LINE_BYTES + 1 - length,
    );
    const chunk = await readAt(handle, position, want);
    if (chunk.length === 0) return unknown('archive_changed');
    const end = chunk.indexOf(NEWLINE);
    if (end >= 0) {
      if (length + end > MANIFEST_ENTRY_LINE_BYTES) return unknown('manifest_unreadable');
      parts.push(chunk.subarray(0, end));
      break;
    }
    parts.push(chunk);
    length += chunk.length;
    position += chunk.length;
    if (length > MANIFEST_ENTRY_LINE_BYTES) return unknown('manifest_unreadable');
  }
  const parsed = manifestEntrySchema.safeParse(parseJson(Buffer.concat(parts).toString('utf8')));
  return parsed.success ? { state: 'found', entry: parsed.data } : unknown('manifest_unreadable');
}
