/**
 * Removing a deleted profile's folder (memory and history X3). Since M5 the
 * folder can hold an archive of several hundred thousand files, so it is never
 * removed on the daemon's thread in one synchronous call, and the owner is
 * never told every file went when some remain.
 *
 * 1. `detachProfileFolder` moves `profiles/<id>` to
 *    `profiles/.deleting-<16 hex>/<id>` in one rename, before any row goes. It
 *    either works or changes nothing: a rename Windows refuses while something
 *    holds a file open is retried for about 1.5 s and then refused.
 * 2. The caller deletes the rows (or puts the folder back with
 *    `restoreProfileFolder` when a refusal comes after the move).
 * 3. `removeProfileLeftovers` removes the moved folder entry by entry off the
 *    daemon's thread with bounded retries (`tree-removal.ts`), then any leftover an earlier deletion could
 *    not remove. It reports whether files of this deletion remain.
 *
 * A leftover's name starts with a dot and is never a profile id, so it is
 * never listed, counted or adopted as a profile, and a new profile with the
 * same id gets a fresh folder. A leftover that still holds a profile whose row
 * exists (a putting back that failed) is never swept. The host purge removes
 * the whole profiles folder and counts what leftovers hold. Nothing runs at
 * daemon boot.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { removeTree } from './tree-removal.js';

/** A leftover's name in the profiles folder. */
export const LEFTOVER_NAME = /^\.deleting-[0-9a-f]{16}$/;
const PROFILE_ID = /^[0-9a-f]{10}$/;
/** Waits between refused Windows renames: about 1.5 s in all. */
export const MOVE_RETRY_DELAYS_MS: readonly number[] = [100, 200, 400, 800];
/** Codes Windows gives a rename while a handle is open inside the folder. */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** At most this many earlier leftovers are swept by one deletion. */
export const SWEEP_LEFTOVERS = 16;

export interface FolderOps {
  rename(from: string, to: string): Promise<void>;
  mkdir(path: string, options: { mode: number }): Promise<unknown>;
  rmdir(path: string): Promise<void>;
  /** Removes a whole tree off the daemon's thread (`tree-removal.ts`). */
  remove(path: string): Promise<void>;
  readdir(path: string): Promise<string[]>;
  sleep(ms: number): Promise<void>;
}

export const nodeFolderOps: FolderOps = {
  rename,
  mkdir,
  rmdir,
  remove: (path) => removeTree(path),
  readdir: (path) => readdir(path),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface DetachedFolder {
  /** `profiles/.deleting-<16 hex>`, the leftover removed as a whole. */
  leftover: string;
  /** The profile's folder inside it. */
  folder: string;
  /** Where the folder was. */
  original: string;
}

export type Detached = DetachedFolder | 'missing' | { refused: string };

function code(error: unknown): string {
  return typeof (error as NodeJS.ErrnoException)?.code === 'string'
    ? (error as NodeJS.ErrnoException).code!
    : 'unknown';
}

/**
 * Moves the profile's folder aside. `missing` when it has no folder, and
 * `{refused}` with the error code when the rename is refused, in both cases
 * with nothing left behind.
 */
export async function detachProfileFolder(
  profilesDir: string,
  profile: string,
  options: { ops?: FolderOps; platform?: NodeJS.Platform } = {},
): Promise<Detached> {
  if (!PROFILE_ID.test(profile)) throw new Error('Not a profile id');
  const ops = options.ops ?? nodeFolderOps;
  const platform = options.platform ?? process.platform;
  const leftover = join(profilesDir, `.deleting-${randomBytes(8).toString('hex')}`);
  const original = join(profilesDir, profile);
  const folder = join(leftover, profile);
  // Created exclusively: a name taken by chance fails here, before any move.
  await ops.mkdir(leftover, { mode: 0o700 });
  for (let attempt = 0; ; attempt++) {
    try {
      await ops.rename(original, folder);
      return { leftover, folder, original };
    } catch (error) {
      const failed = code(error);
      const wait =
        platform === 'win32' && BUSY.has(failed) ? MOVE_RETRY_DELAYS_MS[attempt] : undefined;
      if (wait !== undefined) {
        await ops.sleep(wait);
        continue;
      }
      await ops.rmdir(leftover).catch(() => undefined);
      return failed === 'ENOENT' ? 'missing' : { refused: failed };
    }
  }
}

/** Puts a moved folder back. True when it is back where it was. */
export async function restoreProfileFolder(
  detached: DetachedFolder,
  options: { ops?: FolderOps; platform?: NodeJS.Platform } = {},
): Promise<boolean> {
  const ops = options.ops ?? nodeFolderOps;
  const platform = options.platform ?? process.platform;
  for (let attempt = 0; ; attempt++) {
    try {
      await ops.rename(detached.folder, detached.original);
      await ops.rmdir(detached.leftover).catch(() => undefined);
      return true;
    } catch (error) {
      const wait =
        platform === 'win32' && BUSY.has(code(error)) ? MOVE_RETRY_DELAYS_MS[attempt] : undefined;
      if (wait === undefined) return false;
      await ops.sleep(wait);
    }
  }
}

/** Removes one leftover, with its bounded retries. True when it is gone. */
async function removeLeftover(ops: FolderOps, leftover: string): Promise<boolean> {
  try {
    await ops.remove(leftover);
    return true;
  } catch {
    return false;
  }
}

/**
 * Leftovers of earlier deletions in the profiles folder, except one that
 * holds a profile whose row still exists.
 */
async function earlierLeftovers(
  ops: FolderOps,
  profilesDir: string,
  isProfile: (id: string) => boolean,
  except: string | null,
): Promise<string[]> {
  let names: string[];
  try {
    names = await ops.readdir(profilesDir);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    if (found.length === SWEEP_LEFTOVERS) break;
    if (!LEFTOVER_NAME.test(name)) continue;
    const leftover = join(profilesDir, name);
    if (leftover === except) continue;
    let inside: string[];
    try {
      inside = await ops.readdir(leftover);
    } catch {
      continue;
    }
    if (inside.some((entry) => PROFILE_ID.test(entry) && isProfile(entry))) continue;
    found.push(leftover);
  }
  return found;
}

/**
 * Removes this deletion's moved folder (null when the profile had none), then
 * earlier leftovers. Never throws. `filesLeft` is about this deletion only.
 */
export async function removeProfileLeftovers(
  profilesDir: string,
  detached: DetachedFolder | null,
  isProfile: (id: string) => boolean,
  ops: FolderOps = nodeFolderOps,
): Promise<{ filesLeft: boolean }> {
  const filesLeft = detached ? !(await removeLeftover(ops, detached.leftover)) : false;
  for (const leftover of await earlierLeftovers(
    ops,
    profilesDir,
    isProfile,
    detached?.leftover ?? null,
  )) {
    await removeLeftover(ops, leftover);
  }
  return { filesLeft };
}
