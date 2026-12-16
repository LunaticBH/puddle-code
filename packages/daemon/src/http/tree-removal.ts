/**
 * Removes a folder tree without holding the daemon's thread (memory and
 * history X3). `fs.promises.rm` with `recursive` is not enough: measured on
 * 20,000 files it held the thread for about 300 ms on Linux (Node 20) and
 * 200 ms on Windows (Node 24) in one stretch. Here every directory is read
 * through `opendir` in small batches and every entry is removed by its own
 * asynchronous call, so the thread is free between them. Files of one folder
 * go at most `PARALLEL` at once, and folders one at a time, so open handles
 * stay bounded.
 *
 * Links are removed, never followed: a directory entry's type comes from the
 * directory itself, as `lstat` sees it. A call refused with a code that a
 * moment can clear (a Windows sharing violation, an emptied directory not yet
 * reaped, too many open files) is retried `RETRIES` times, 100 ms more each
 * time, about 1.5 s in all, as `rm`'s `maxRetries` does. On Windows a file
 * refused with `EPERM` is made writable once, for a read-only file. Any other
 * failure is thrown, and the caller reports what is left. A folder still not
 * empty after its entries went is listed again, up to `PASSES` times, since
 * some file systems skip entries of a folder that changes while it is read.
 * When `signal` fires (shutdown or a host update pause) no new entry is
 * started: the calls in flight settle and the signal's reason is thrown.
 */
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';

/** Entries removed at once in one directory. */
export const PARALLEL = 16;
export const RETRIES = 5;
/** Listings of one folder before its removal falls back to waiting. */
export const PASSES = 3;
const RETRY_STEP_MS = 100;
const PASSING = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

/** The file system calls the walk makes. Tests inject them. */
export type TreeFs = Pick<typeof fsp, 'chmod' | 'lstat' | 'opendir' | 'rmdir' | 'unlink'>;

export interface TreeRemovalOptions {
  platform?: NodeJS.Platform;
  fs?: TreeFs;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? '';

async function retrying(
  act: () => Promise<void>,
  sleep: (ms: number) => Promise<void>,
  onEperm?: () => Promise<void>,
): Promise<void> {
  let fixed = false;
  for (let attempt = 0; ; attempt++) {
    try {
      await act();
      return;
    } catch (error) {
      const failed = code(error);
      if (failed === 'ENOENT') return;
      if (failed === 'EPERM' && onEperm && !fixed) {
        fixed = true;
        await onEperm().catch(() => undefined);
        continue;
      }
      if (!PASSING.has(failed) || attempt >= RETRIES) throw error;
      await sleep(RETRY_STEP_MS * (attempt + 1));
    }
  }
}

/** Removes `path` and everything under it. A missing path is already removed. */
export async function removeTree(path: string, options: TreeRemovalOptions = {}): Promise<void> {
  const platform = options.platform ?? process.platform;
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const { signal } = options;
  const { chmod, lstat, opendir, rmdir, unlink } = options.fs ?? fsp;
  const removeFile = (file: string) =>
    retrying(
      () => unlink(file),
      sleep,
      platform === 'win32' ? () => chmod(file, 0o666) : undefined,
    );
  /** Removes every entry `dir` lists now. */
  const emptyDir = async (dir: string): Promise<void> => {
    let handle;
    try {
      handle = await opendir(dir, { bufferSize: 32 });
    } catch (error) {
      if (code(error) === 'ENOENT') return;
      throw error;
    }
    const running = new Set<Promise<void>>();
    let failure: unknown = null;
    try {
      for await (const entry of handle) {
        if (signal?.aborted) {
          failure ??= signal.reason;
          break;
        }
        const target = join(dir, entry.name);
        if (entry.isDirectory()) {
          // One folder at a time, so open handles stay bounded by the depth.
          await removeDir(target).catch((error: unknown) => {
            failure ??= error;
          });
          if (failure) break;
          continue;
        }
        const work = removeFile(target).catch((error: unknown) => {
          failure ??= error;
        });
        running.add(work);
        void work.finally(() => running.delete(work));
        if (running.size >= PARALLEL) await Promise.race(running);
        if (failure) break;
      }
    } finally {
      await Promise.all(running);
      await handle.close().catch(() => undefined);
    }
    if (failure) throw failure;
  };
  const removeDir = async (dir: string): Promise<void> => {
    for (let pass = 1; ; pass++) {
      await emptyDir(dir);
      signal?.throwIfAborted();
      try {
        await rmdir(dir);
        return;
      } catch (error) {
        const failed = code(error);
        if (failed === 'ENOENT') return;
        // A listing that skipped an entry while the folder changed under it:
        // read it again, as Go's RemoveAll does, before waiting on it.
        if (failed === 'ENOTEMPTY' && pass < PASSES) continue;
        if (!PASSING.has(failed)) throw error;
      }
      await retrying(() => rmdir(dir), sleep);
      return;
    }
  };
  signal?.throwIfAborted();
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (code(error) === 'ENOENT') return;
    throw error;
  }
  if (info.isDirectory()) await removeDir(path);
  else await removeFile(path);
}
