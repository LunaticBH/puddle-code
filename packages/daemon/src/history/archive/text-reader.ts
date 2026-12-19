/**
 * A bounded raw-text reader for archive files (memory and history M6). The
 * transcript reader parses each line as JSON and its span reader stops at
 * 4 KiB, so the archive has its own: byte ranges of one file, read in
 * `TEXT_CHUNK_BYTES` pieces and at most `TEXT_CALL_BYTES` a call.
 *
 * It opens only a file that passes the same kind of guard as
 * `TranscriptService.guard`:
 *
 * - every folder from the profiles folder down to the file's own is checked
 *   with `lstat` and must be a real folder, never a link (a junction on
 *   Windows reads as a link too),
 * - the file itself is a regular file, never a link, under the name the
 *   archive gives it for that uuid,
 * - its real path is exactly that path under the real profiles folder, inside
 *   `history/claude-app/`, so nothing can lead elsewhere,
 * - the opened handle has the device and inode the checks saw, so every later
 *   read of the call is of that file.
 *
 * A link or anything else in the way is refused with `history_path_unsafe`, a
 * file that is not there with `history_archive_missing`. Neither carries a
 * path or a system message.
 *
 * UTF-8 rule, decided once: a byte range is a byte range. `read` and `chunks`
 * return raw bytes, and the `block` route serves them as they are, so a client
 * joins ranges before it decodes them and a character split across two ranges
 * reads back whole. Where text goes into JSON, the cut is moved back to a
 * character boundary with `utf8Boundary`, and the reply says how many bytes it
 * shows, so the rest starts exactly there.
 *
 * The file layer is a parameter, so tests count the bytes read and can serve a
 * file larger than the disk holds.
 */
import { constants as fsConstants, type BigIntStats } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { basename, join, relative, sep, win32 } from 'node:path';
import { isPathWithin, stripLongPathPrefix } from '../../agents/accounts/owned-dir.js';
import { HistoryError } from '../errors.js';
import { errorCode } from '../files.js';
import type { HistoryPaths } from '../paths.js';
import { ARTIFACT_SOURCE_FILE } from './artifact-source.js';
import { offsetsName } from './offsets.js';

/** Bytes of one read. */
export const TEXT_CHUNK_BYTES = 64 * 1024;
/** Bytes one call may read. */
export const TEXT_CALL_BYTES = 8 * 1024 * 1024;

/**
 * A file's stats. `dev` and `ino` are compared exactly: the node layer reads
 * them as bigints, because a Windows file index can pass 2^53, where indices
 * a few apart round to one double.
 */
export interface TextStats {
  size: number;
  dev: number | bigint;
  ino: number | bigint;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

export interface TextHandle {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
  stat(): Promise<TextStats>;
  close(): Promise<void>;
}

/** The file calls the reader makes. */
export interface TextReaderFs {
  lstat(path: string): Promise<TextStats>;
  realpath(path: string): Promise<string>;
  readdir(path: string): Promise<string[]>;
  open(path: string): Promise<TextHandle>;
}

// A link at the last component fails with ELOOP where O_NOFOLLOW exists. On
// win32 the guard's lstat stands in for it, and the inode check below catches
// a file swapped in after that lstat. O_NONBLOCK keeps a FIFO from blocking.
const OPEN_FLAGS =
  fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);

function exactStats(stats: BigIntStats): TextStats {
  return {
    size: Number(stats.size),
    dev: stats.dev,
    ino: stats.ino,
    isFile: () => stats.isFile(),
    isDirectory: () => stats.isDirectory(),
    isSymbolicLink: () => stats.isSymbolicLink(),
  };
}

export const nodeTextReaderFs: TextReaderFs = {
  lstat: async (path) => exactStats(await fsp.lstat(path, { bigint: true })),
  realpath: (path) => fsp.realpath(path),
  readdir: (path) => fsp.readdir(path),
  open: async (path) => {
    const handle = await fsp.open(path, OPEN_FLAGS);
    return {
      read: (buffer, offset, length, position) => handle.read(buffer, offset, length, position),
      stat: async () => exactStats(await handle.stat({ bigint: true })),
      close: () => handle.close(),
    };
  },
};

export type ArchiveTextTarget =
  | { kind: 'chat'; uuid: string }
  | { kind: 'offsets'; uuid: string }
  /** `name` must come from listing the chat's artifact folder, never from a caller. */
  | { kind: 'artifact'; uuid: string; name: string }
  /** The mark naming the chat version its artifacts folder belongs to (X1). */
  | { kind: 'artifact-source'; uuid: string };

export interface TextReaderOptions {
  fs?: TextReaderFs;
  platform?: NodeJS.Platform;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ARTIFACT_NAME = /^[1-9][0-9]{0,8}-[^\\/]{1,200}$/;

/** One opened, checked archive file. Close it when the call ends. */
export interface ArchiveTextFile {
  /** Its size when it was opened. Nothing past it is read. */
  readonly size: number;
  /** Bytes `position` to `position + length`, cut at the size. At most `TEXT_CALL_BYTES`. */
  read(position: number, length: number): Promise<Buffer>;
  /** The same bytes in pieces of at most `TEXT_CHUNK_BYTES`. */
  chunks(position: number, length: number): AsyncGenerator<Buffer>;
  close(): Promise<void>;
}

function unsafe(): HistoryError {
  return new HistoryError('history_path_unsafe');
}

function missing(): HistoryError {
  return new HistoryError('history_archive_missing');
}

/** The folders from the profile down to the target's own folder, and its name. */
function locate(paths: HistoryPaths, target: ArchiveTextTarget): { dir: string; name: string } {
  if (!UUID.test(target.uuid)) throw unsafe();
  if (target.kind === 'chat') return { dir: paths.conversations, name: `${target.uuid}.md` };
  if (target.kind === 'offsets')
    return { dir: paths.conversations, name: offsetsName(target.uuid) };
  if (target.kind === 'artifact-source')
    return { dir: join(paths.artifacts, target.uuid), name: ARTIFACT_SOURCE_FILE };
  if (!ARTIFACT_NAME.test(target.name) || target.name === '.' || target.name === '..')
    throw unsafe();
  return { dir: join(paths.artifacts, target.uuid), name: target.name };
}

/** Checks every folder from `paths.profilesDir` down to `dir`, refusing a missing one as missing. */
async function foldersSafe(fs: TextReaderFs, paths: HistoryPaths, dir: string): Promise<void> {
  const rel = relative(paths.profilesDir, dir);
  const inside = relative(paths.claudeApp, dir);
  if (rel === '' || rel.startsWith('..') || inside.startsWith('..')) throw unsafe();
  let current = paths.profilesDir;
  const levels = [current];
  for (const segment of rel.split(sep)) {
    current = join(current, segment);
    levels.push(current);
  }
  for (const level of levels) {
    let stats: TextStats;
    try {
      stats = await fs.lstat(level);
    } catch (error) {
      if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') throw missing();
      throw unsafe();
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) throw unsafe();
  }
}

/** Whether two real paths name the same file, as `platform` compares them. */
export function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return a === b;
  const norm = (value: string) => win32.resolve(stripLongPathPrefix(value)).toLowerCase();
  return norm(a) === norm(b);
}

/** Opens `target` of the profile's archive after the guard above. */
export async function openArchiveText(
  paths: HistoryPaths,
  target: ArchiveTextTarget,
  options: TextReaderOptions = {},
): Promise<ArchiveTextFile> {
  const fs = options.fs ?? nodeTextReaderFs;
  const platform = options.platform ?? process.platform;
  const { dir, name } = locate(paths, target);
  await foldersSafe(fs, paths, dir);
  const path = join(dir, name);
  let seen: TextStats;
  try {
    seen = await fs.lstat(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') throw missing();
    throw unsafe();
  }
  if (seen.isSymbolicLink() || !seen.isFile()) throw unsafe();
  try {
    const root = await fs.realpath(paths.profilesDir);
    const real = await fs.realpath(path);
    const expected = join(root, relative(paths.profilesDir, path));
    const named =
      platform === 'win32'
        ? basename(real).toLowerCase() === name.toLowerCase()
        : basename(real) === name;
    if (!named || !samePath(real, expected, platform) || !isPathWithin(root, real, platform))
      throw unsafe();
  } catch {
    throw unsafe();
  }
  let handle: TextHandle;
  try {
    handle = await fs.open(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') throw missing();
    throw unsafe();
  }
  let info: TextStats;
  try {
    info = await handle.stat();
  } catch {
    await handle.close().catch(() => undefined);
    throw unsafe();
  }
  if (!info.isFile() || info.dev !== seen.dev || info.ino !== seen.ino) {
    await handle.close().catch(() => undefined);
    throw unsafe();
  }
  return textFile(handle, info.size);
}

function textFile(handle: TextHandle, size: number): ArchiveTextFile {
  let closed = false;
  const bounds = (position: number, length: number): number => {
    if (!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || position < 0)
      throw new RangeError('archive read out of range');
    if (length < 0 || length > TEXT_CALL_BYTES) throw new RangeError('archive read too large');
    return Math.max(0, Math.min(length, size - position));
  };
  const readInto = async (buffer: Buffer, start: number, position: number, length: number) => {
    let got = 0;
    while (got < length) {
      let bytesRead: number;
      try {
        ({ bytesRead } = await handle.read(buffer, start + got, length - got, position + got));
      } catch {
        throw new HistoryError('history_archive_changed');
      }
      // A file cut shorter since it was opened: the rest is gone.
      if (bytesRead === 0) throw new HistoryError('history_archive_changed');
      got += bytesRead;
    }
  };
  return {
    size,
    async read(position, length) {
      const wanted = bounds(position, length);
      const buffer = Buffer.alloc(wanted);
      for (let done = 0; done < wanted; done += TEXT_CHUNK_BYTES) {
        const step = Math.min(TEXT_CHUNK_BYTES, wanted - done);
        await readInto(buffer, done, position + done, step);
      }
      return buffer;
    },
    async *chunks(position, length) {
      const wanted = bounds(position, length);
      for (let done = 0; done < wanted; done += TEXT_CHUNK_BYTES) {
        const step = Math.min(TEXT_CHUNK_BYTES, wanted - done);
        const buffer = Buffer.alloc(step);
        await readInto(buffer, 0, position + done, step);
        yield buffer;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      await handle.close().catch(() => undefined);
    },
  };
}

/** Opens `target`, runs `work` and closes it whatever happens. */
export async function withArchiveText<T>(
  paths: HistoryPaths,
  target: ArchiveTextTarget,
  options: TextReaderOptions,
  work: (file: ArchiveTextFile) => Promise<T>,
): Promise<T> {
  const file = await openArchiveText(paths, target, options);
  try {
    return await work(file);
  } finally {
    await file.close();
  }
}

/**
 * The names in a chat's artifact folder, after the same folder checks.
 * Resolves to none when the folder is not there.
 */
export async function listArtifactFolder(
  paths: HistoryPaths,
  uuid: string,
  options: TextReaderOptions = {},
): Promise<string[]> {
  if (!UUID.test(uuid)) throw unsafe();
  const fs = options.fs ?? nodeTextReaderFs;
  const dir = join(paths.artifacts, uuid);
  try {
    await foldersSafe(fs, paths, dir);
  } catch (error) {
    if (error instanceof HistoryError && error.code === 'history_archive_missing') return [];
    throw error;
  }
  try {
    return await fs.readdir(dir);
  } catch {
    throw unsafe();
  }
}

/**
 * The largest index at most `cut` that starts a UTF-8 character in `bytes`,
 * so `bytes.subarray(0, index)` never ends inside one. A cut at or past the
 * end is the end. Invalid bytes count as characters of their own.
 */
export function utf8Boundary(bytes: Uint8Array, cut: number): number {
  if (cut >= bytes.length) return bytes.length;
  if (cut <= 0) return 0;
  let index = cut;
  // Step back over at most three continuation bytes (10xxxxxx) to a lead byte.
  for (let back = 0; back < 3 && index > 0 && (bytes[index]! & 0xc0) === 0x80; back++) index--;
  if ((bytes[index]! & 0xc0) === 0x80) return cut;
  return index;
}
