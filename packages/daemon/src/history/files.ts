/**
 * File operations the archive store and the import service share (memory and
 * history M4). Every write goes to a temp name in the same folder and is
 * renamed into place, so a reader never sees half a file and a crash leaves
 * only a temp file behind. Temp names follow one fixed pattern, and an import
 * start removes files of that pattern and nothing else.
 *
 * The file system is a parameter, so tests inject failures at each step. On a
 * win32 platform parameter a rename refused by a sharing violation is retried
 * a few times, as `ConversationShare` treats `EPERM`, `EBUSY` and `EACCES` as
 * "busy, retry later" (`sessions/conversation-share.ts`, `BUSY`). The wait is
 * injected, so no test sleeps.
 */
import { randomBytes } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** The file system calls the archive uses, `node:fs/promises` by default. */
export type ArchiveFs = Pick<
  typeof fsp,
  'open' | 'rename' | 'link' | 'copyFile' | 'unlink' | 'rm' | 'mkdir' | 'lstat' | 'readdir'
>;

export const nodeArchiveFs: ArchiveFs = {
  open: fsp.open,
  rename: fsp.rename,
  link: fsp.link,
  copyFile: fsp.copyFile,
  unlink: fsp.unlink,
  rm: fsp.rm,
  mkdir: fsp.mkdir,
  lstat: fsp.lstat,
  readdir: fsp.readdir,
};

/** A file or folder being written. Removed at the next import start if a crash left it. */
export const TEMP_NAME = /^\.puddle-tmp-[0-9a-f]{16}$/;
/**
 * An artifact folder moved aside while its replacement is renamed in. Its name
 * ends with the chat's uuid, so a crash in between is undone at the next start.
 */
export const ASIDE_NAME =
  /^\.puddle-aside-[0-9a-f]{16}\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function tempName(): string {
  return `.puddle-tmp-${randomBytes(8).toString('hex')}`;
}

export function asideName(uuid: string): string {
  return `.puddle-aside-${randomBytes(8).toString('hex')}.${uuid}`;
}

/**
 * Flags for reading an archive file by name: no link at the last component
 * where `O_NOFOLLOW` exists, and `O_NONBLOCK`, so a FIFO swapped in after the
 * `lstat` cannot block the open (X1). Both are 0 on Windows, where `lstat`
 * stands in and no file system FIFO exists.
 */
export const READ_FLAGS =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export type RegularOpen =
  | { state: 'missing' }
  /** A link, a folder, a FIFO or another special file: its type, never a passing fault. */
  | { state: 'unsafe' }
  | { state: 'ok'; handle: fsp.FileHandle; size: number };

/**
 * Codes an open gives because of what stands at the path, not a passing
 * fault: a link refused by `O_NOFOLLOW`, a folder, a socket or a device.
 */
const TYPE_REFUSED = new Set(['ELOOP', 'EISDIR', 'ENXIO', 'ENODEV']);

/**
 * Opens `path` for reading only when it is a regular file: its type is
 * checked with `lstat` before the open and again on the opened handle, so a
 * FIFO or device in its place is never read and never blocks a thread.
 *
 * Only the type makes it `unsafe`. Any other failure of the `lstat`, the
 * open or the handle's `stat` (`EACCES`, `EMFILE`, a sharing violation on
 * Windows) is thrown, so a caller never takes a passing fault for a corrupt
 * or foreign file (X1 review).
 */
export async function openRegular(
  fs: Pick<ArchiveFs, 'lstat' | 'open'>,
  path: string,
): Promise<RegularOpen> {
  let stats;
  try {
    stats = await fs.lstat(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { state: 'missing' };
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) return { state: 'unsafe' };
  let handle: fsp.FileHandle;
  try {
    handle = await fs.open(path, READ_FLAGS);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT') return { state: 'missing' };
    if (TYPE_REFUSED.has(code)) return { state: 'unsafe' };
    throw error;
  }
  let opened;
  try {
    opened = await handle.stat();
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
  if (opened.isFile()) return { state: 'ok', handle, size: opened.size };
  await handle.close().catch(() => {});
  return { state: 'unsafe' };
}

/** Codes Windows gives a rename over a file another process holds open. */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);

export interface RenameRetry {
  platform: NodeJS.Platform;
  /** Waits between attempts. Tests inject one that does not sleep. */
  sleep(ms: number): Promise<void>;
}

/** Waits before each retry of a busy rename on win32: five attempts in about 1.5 s. */
export const RENAME_RETRY_DELAYS_MS: readonly number[] = [100, 200, 400, 800];

export const realRenameRetry = (platform: NodeJS.Platform = process.platform): RenameRetry => ({
  platform,
  sleep: (ms) => delay(ms),
});

export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

/**
 * Renames `from` to `to`. On win32 a busy refusal is retried, and still busy
 * after the last retry resolves `busy` with nothing changed. Any other failure
 * throws.
 */
export async function renameRetrying(
  fs: ArchiveFs,
  from: string,
  to: string,
  retry: RenameRetry,
): Promise<'done' | 'busy'> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to);
      return 'done';
    } catch (error) {
      if (retry.platform !== 'win32' || !BUSY.has(errorCode(error))) throw error;
      const wait = RENAME_RETRY_DELAYS_MS[attempt];
      if (wait === undefined) return 'busy';
      await retry.sleep(wait);
    }
  }
}

/** Where `writeNewFile` sends its bytes. */
export type ByteSink = (chunk: Uint8Array) => Promise<void>;

/**
 * Creates `path` exclusively (mode 0600), lets `produce` write it, flushes it
 * to disk and closes it. On any failure the file is closed and removed before
 * the error is rethrown, so nothing half written stays.
 */
export async function writeNewFile<T>(
  fs: ArchiveFs,
  path: string,
  produce: (write: ByteSink) => Promise<T>,
): Promise<T> {
  const handle = await fs.open(path, 'wx', 0o600);
  let closed = false;
  try {
    const result = await produce(async (chunk) => {
      let written = 0;
      while (written < chunk.length) {
        const { bytesWritten } = await handle.write(chunk, written, chunk.length - written);
        written += bytesWritten;
      }
    });
    await handle.sync();
    closed = true;
    await handle.close();
    return result;
  } catch (error) {
    if (!closed) await handle.close().catch(() => {});
    await fs.rm(path, { force: true }).catch(() => {});
    throw error;
  }
}

/** Writes `text` to a temp file in `dir` and renames it to `name`. */
export async function replaceFile(
  fs: ArchiveFs,
  dir: string,
  name: string,
  chunks: Iterable<string>,
  retry: RenameRetry,
): Promise<'done' | 'busy'> {
  const temp = join(dir, tempName());
  await writeNewFile(fs, temp, async (write) => {
    let batch = '';
    for (const chunk of chunks) {
      batch += chunk;
      if (batch.length >= 64 * 1024) {
        await write(Buffer.from(batch, 'utf8'));
        batch = '';
      }
    }
    if (batch !== '') await write(Buffer.from(batch, 'utf8'));
  });
  try {
    const outcome = await renameRetrying(fs, temp, join(dir, name), retry);
    if (outcome === 'busy') await fs.rm(temp, { force: true }).catch(() => {});
    return outcome;
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Keeps the file at `path` beside itself under the first free name
 * `nameFor(n)`, n from 1, without ever leaving it absent: a hard link, or a
 * copy where the volume refuses links. `taken(n)` skips a number another
 * entry already holds, so a kept file and its kept folder share one number.
 * Resolves to the name used and its number.
 */
export async function keepBeside(
  fs: ArchiveFs,
  dir: string,
  path: string,
  nameFor: (n: number) => string,
  options: { limit?: number; taken?: (n: number) => Promise<boolean> } = {},
): Promise<{ name: string; n: number }> {
  const limit = options.limit ?? 10_000;
  for (let n = 1; n <= limit; n++) {
    if (await options.taken?.(n)) continue;
    const name = nameFor(n);
    const target = join(dir, name);
    try {
      await fs.link(path, target);
      return { name, n };
    } catch (error) {
      if (errorCode(error) === 'EEXIST') continue;
    }
    try {
      await fs.copyFile(path, target, constants.COPYFILE_EXCL);
      return { name, n };
    } catch (error) {
      if (errorCode(error) === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('no free name');
}

/** Whether `path` exists. Only a missing entry reads as free: any other failure throws. */
export async function pathTaken(fs: ArchiveFs, path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/** The first `nameFor(n)` that does not exist in `dir`. */
export async function freeName(
  fs: ArchiveFs,
  dir: string,
  nameFor: (n: number) => string,
  limit = 10_000,
): Promise<string> {
  for (let n = 1; n <= limit; n++) {
    const name = nameFor(n);
    try {
      await fs.lstat(join(dir, name));
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return name;
      throw error;
    }
  }
  throw new Error('no free name');
}

/** `yyyymmdd` in UTC. */
export function utcDay(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
}

/** Entries of `dir`, or none when it does not exist. */
export async function listDir(fs: ArchiveFs, dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
}

/**
 * Removes the temp files and folders a crash left in `dir` (`TEMP_NAME`), and
 * puts back an artifact folder a crash left aside when its place is empty.
 * Every other entry is left alone. Never throws. Resolves to how many entries
 * could not be handled.
 */
export async function cleanTemporaries(fs: ArchiveFs, dir: string): Promise<number> {
  let failed = 0;
  let names: string[];
  try {
    names = await listDir(fs, dir);
  } catch {
    return 1;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      if (TEMP_NAME.test(name)) {
        await fs.rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        continue;
      }
      const aside = ASIDE_NAME.exec(name);
      if (!aside) continue;
      const home = join(dir, aside[1]!);
      try {
        await fs.lstat(home);
        await fs.rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
        await fs.rename(path, home);
      }
    } catch {
      failed++;
    }
  }
  return failed;
}
