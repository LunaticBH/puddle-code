import { randomBytes } from 'node:crypto';
import { constants, type Dir, type Stats } from 'node:fs';
import { lstat, mkdir, open, opendir, rename, rm, rmdir, type FileHandle } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Every file action of the history skill installer (SPEC §5, "History
 * skill"). Tests wrap it to count calls, inject errors and stop a run at any
 * mutating call, as if the process died. Nothing here is synchronous, so the
 * installer never blocks the daemon's thread.
 */
export interface HistorySkillIo {
  readonly platform: NodeJS.Platform;
  lstat(path: string): Promise<Stats>;
  opendir(path: string): Promise<Dir>;
  open(path: string, flags: string | number, mode?: number): Promise<FileHandle>;
  /** Never recursive: an existing entry fails with EEXIST. */
  mkdir(path: string, mode: number): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options: { recursive: boolean; force: boolean }): Promise<void>;
  rmdir(path: string): Promise<void>;
  /** An awaited wait inside one run, never a scheduled retry. */
  pause(ms: number): Promise<void>;
  /** Twelve lower-case hex characters for a fresh staging or aside name. */
  random(): string;
}

export const nodeHistorySkillIo: HistorySkillIo = {
  platform: process.platform,
  lstat: (path) => lstat(path),
  opendir: (path) => opendir(path),
  open: (path, flags, mode) => open(path, flags, mode),
  mkdir: async (path, mode) => {
    await mkdir(path, { mode });
  },
  rename: (from, to) => rename(from, to),
  rm: (path, options) => rm(path, options),
  rmdir: (path) => rmdir(path),
  pause: async (ms) => {
    await sleep(ms);
  },
  random: () => randomBytes(6).toString('hex'),
};

/** The error code of a failed file call, or undefined. */
export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** Codes a Windows rename gives while another process holds the entry. */
export function windowsBusy(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

/**
 * Read-only flags that refuse a link on POSIX. Windows has no O_NOFOLLOW: the
 * lstat just before the open is the check there, and the gap is accepted,
 * since only the owner's own user can swap a link in.
 */
function readFlags(platform: NodeJS.Platform): number {
  return platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW;
}

/** What an entry is, by lstat. Never follows a link or junction. */
export type EntryKind = 'absent' | 'link' | 'dir' | 'file' | 'other';

export async function entryKind(io: HistorySkillIo, path: string): Promise<EntryKind> {
  let stats: Stats;
  try {
    stats = await io.lstat(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return 'absent';
    throw error;
  }
  if (stats.isSymbolicLink()) return 'link';
  if (stats.isDirectory()) return 'dir';
  if (stats.isFile()) return 'file';
  return 'other';
}

/** A bounded read's result: the bytes, a missing file, or a refused entry. */
export type BoundedRead =
  | { readonly kind: 'bytes'; readonly bytes: Buffer }
  | { readonly kind: 'missing' }
  | { readonly kind: 'refused' };

/**
 * Reads a regular file of at most `max` bytes: lstat, open, fstat, read until
 * a read returns 0, close. A link, a non-file or a larger file is refused.
 * ENOENT anywhere is missing. Any other error is thrown.
 */
export async function readBounded(
  io: HistorySkillIo,
  path: string,
  max: number,
): Promise<BoundedRead> {
  let stats: Stats;
  try {
    stats = await io.lstat(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { kind: 'missing' };
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile() || stats.size > max) return { kind: 'refused' };
  let handle: FileHandle;
  try {
    handle = await io.open(path, readFlags(io.platform));
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT') return { kind: 'missing' };
    if (code === 'ELOOP') return { kind: 'refused' };
    throw error;
  }
  let result: BoundedRead;
  try {
    result = await readOpen(handle, max);
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
  await handle.close();
  return result;
}

async function readOpen(handle: FileHandle, max: number): Promise<BoundedRead> {
  const stats = await handle.stat();
  if (!stats.isFile() || stats.size > max) return { kind: 'refused' };
  const buffer = Buffer.alloc(max + 1);
  let length = 0;
  for (;;) {
    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
    if (bytesRead === 0) break;
    length += bytesRead;
    if (length > max) return { kind: 'refused' };
  }
  return { kind: 'bytes', bytes: buffer.subarray(0, length) };
}

/**
 * Creates a file exclusively with `mode` (private by default) and writes all
 * of `bytes`, synced. On POSIX a mode with an execute bit is set again after
 * the write, so no umask can take the bit away (F3's launcher). Windows has
 * no execute bit and gets no mode change.
 */
export async function writeNewFile(
  io: HistorySkillIo,
  path: string,
  bytes: Buffer,
  mode = 0o600,
): Promise<void> {
  const handle = await io.open(path, 'wx', mode);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, offset);
      offset += bytesWritten;
    }
    if (io.platform !== 'win32' && (mode & 0o111) !== 0) await handle.chmod(mode);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
  await handle.close();
}

/**
 * POSIX only: syncs a folder so a rename or a new entry in it is durable.
 * An error from the sync itself is ignored, since some file systems refuse it.
 * Windows has no folder sync.
 */
export async function syncFolder(io: HistorySkillIo, path: string): Promise<void> {
  if (io.platform === 'win32') return;
  const handle = await io.open(path, constants.O_RDONLY);
  try {
    await handle.sync().catch(() => undefined);
  } finally {
    await handle.close();
  }
}
