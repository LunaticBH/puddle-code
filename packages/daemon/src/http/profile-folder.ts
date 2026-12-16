/**
 * Removing a deleted profile's folder (memory and history X3). Since M5 the
 * folder can hold an archive of several hundred thousand files, so it is never
 * removed on the daemon's thread in one synchronous call, and the owner is
 * never told every file went when some remain.
 *
 * 1. `restoreStrandedFolders` first puts back any leftover that still holds a
 *    profile whose row exists (a refused deletion whose putting back failed),
 *    so that profile's chats and accounts are seen again and counted.
 * 2. `detachProfileFolder` renames `profiles/<id>` to its sibling
 *    `profiles/.deleting-<16 hex>-<id>`, before any row goes. It makes no new
 *    folder, so a full disk does not stop it. It either works or changes
 *    nothing: a rename Windows refuses while something holds a file open is
 *    retried for about 1.5 s and then refused.
 * 3. The caller deletes the rows (or puts the folder back with
 *    `restoreProfileFolder` when a refusal comes after the move).
 * 4. `removeProfileLeftovers` removes the moved folder entry by entry off the
 *    daemon's thread with bounded retries (`tree-removal.ts`), then any
 *    leftover an earlier deletion could not remove. It stops when its signal
 *    fires (shutdown or a maintenance pause) and reports whether files of
 *    this deletion remain.
 *
 * A leftover's name starts with a dot and is never a profile id, so it is
 * never listed, counted or adopted as a profile, and a new profile with the
 * same id gets a fresh folder. A leftover of a profile whose row exists is
 * never swept. The host purge removes the whole profiles folder and counts what
 * leftovers hold. Nothing runs at daemon boot.
 */
import { randomBytes } from 'node:crypto';
import { lstat, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { removeTree } from './tree-removal.js';

/** A leftover's name in the profiles folder. Its group is the profile id. */
export const LEFTOVER_NAME = /^\.deleting-[0-9a-f]{16}-([0-9a-f]{10})$/;
const PROFILE_ID = /^[0-9a-f]{10}$/;
/** Waits between refused Windows renames: about 1.5 s in all. */
export const MOVE_RETRY_DELAYS_MS: readonly number[] = [100, 200, 400, 800];
/** Codes Windows gives a rename while a handle is open inside the folder. */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** At most this many earlier leftovers are swept, or put back, by one deletion. */
export const SWEEP_LEFTOVERS = 16;

export interface FolderOps {
  rename(from: string, to: string): Promise<void>;
  /** Whether anything stands at `path`, never following a link. */
  exists(path: string): Promise<boolean>;
  /** Removes a whole tree off the daemon's thread (`tree-removal.ts`). */
  remove(path: string, signal?: AbortSignal): Promise<void>;
  readdir(path: string): Promise<string[]>;
  sleep(ms: number): Promise<void>;
}

export const nodeFolderOps: FolderOps = {
  rename,
  exists: (path) =>
    lstat(path).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
    ),
  remove: (path, signal) => removeTree(path, signal ? { signal } : {}),
  readdir: (path) => readdir(path),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface DetachedFolder {
  /** `profiles/.deleting-<16 hex>-<id>`, where the folder now is. */
  leftover: string;
  /** Where the folder was. */
  original: string;
}

export type Detached = DetachedFolder | 'missing' | { refused: string };

interface Options {
  ops?: FolderOps;
  platform?: NodeJS.Platform;
}

function code(error: unknown): string {
  return typeof (error as NodeJS.ErrnoException)?.code === 'string'
    ? (error as NodeJS.ErrnoException).code!
    : 'unknown';
}

/** The profile id a leftover's name holds, or null for any other name. */
export function leftoverProfile(name: string): string | null {
  return LEFTOVER_NAME.exec(name)?.[1] ?? null;
}

/** Renames `from` to `to`, retrying a busy Windows rename. The refusal's code, or null. */
async function renameRetrying(
  from: string,
  to: string,
  ops: FolderOps,
  platform: NodeJS.Platform,
): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      await ops.rename(from, to);
      return null;
    } catch (error) {
      const failed = code(error);
      const wait =
        platform === 'win32' && BUSY.has(failed) ? MOVE_RETRY_DELAYS_MS[attempt] : undefined;
      if (wait === undefined) return failed;
      await ops.sleep(wait);
    }
  }
}

/**
 * Moves the profile's folder aside. `missing` when it has no folder, and
 * `{refused}` with the error code when the rename is refused, in both cases
 * with nothing changed.
 */
export async function detachProfileFolder(
  profilesDir: string,
  profile: string,
  options: Options = {},
): Promise<Detached> {
  if (!PROFILE_ID.test(profile)) throw new Error('Not a profile id');
  const ops = options.ops ?? nodeFolderOps;
  const platform = options.platform ?? process.platform;
  // A sibling, so the move needs no new folder. The random part keeps a name
  // taken by chance, or a leftover of the same id, from being replaced.
  const leftover = join(profilesDir, `.deleting-${randomBytes(8).toString('hex')}-${profile}`);
  const original = join(profilesDir, profile);
  const refused = await renameRetrying(original, leftover, ops, platform);
  if (refused === null) return { leftover, original };
  return refused === 'ENOENT' ? 'missing' : { refused };
}

/** Puts a moved folder back. True when it is back where it was. */
export async function restoreProfileFolder(
  detached: DetachedFolder,
  options: Options = {},
): Promise<boolean> {
  const ops = options.ops ?? nodeFolderOps;
  const platform = options.platform ?? process.platform;
  if (await ops.exists(detached.original).catch(() => true)) return false;
  return (await renameRetrying(detached.leftover, detached.original, ops, platform)) === null;
}

/** Leftover names in the profiles folder, at most `SWEEP_LEFTOVERS` that `wanted` keeps. */
async function leftoverNames(
  ops: FolderOps,
  profilesDir: string,
  wanted: (name: string, profile: string) => boolean,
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
    const profile = leftoverProfile(name);
    if (profile !== null && wanted(name, profile)) found.push(name);
  }
  return found;
}

/**
 * Puts back each leftover that holds a profile whose row still exists, when
 * nothing stands at `profiles/<id>`. One listing of the profiles folder when
 * there is nothing to put back. The ids still left aside, for the caller to
 * report, are returned.
 */
export async function restoreStrandedFolders(
  profilesDir: string,
  isProfile: (id: string) => boolean,
  options: Options = {},
): Promise<string[]> {
  const ops = options.ops ?? nodeFolderOps;
  const stranded = await leftoverNames(ops, profilesDir, (_name, profile) => isProfile(profile));
  const left: string[] = [];
  for (const name of stranded) {
    const profile = leftoverProfile(name)!;
    const back = await restoreProfileFolder(
      { leftover: join(profilesDir, name), original: join(profilesDir, profile) },
      options,
    );
    if (!back) left.push(profile);
  }
  return left;
}

/**
 * Removes this deletion's moved folder (null when the profile had none), then
 * earlier leftovers, skipping a leftover of a profile whose row exists and any
 * in `busy` (another deletion's, still being removed). Never throws, and stops
 * once `signal` fires. `filesLeft` is about this deletion only.
 */
export async function removeProfileLeftovers(
  profilesDir: string,
  detached: DetachedFolder | null,
  isProfile: (id: string) => boolean,
  options: { ops?: FolderOps; signal?: AbortSignal; busy?: ReadonlySet<string> } = {},
): Promise<{ filesLeft: boolean }> {
  const ops = options.ops ?? nodeFolderOps;
  const { signal } = options;
  const removed = async (path: string) => {
    if (signal?.aborted) return false;
    try {
      await ops.remove(path, signal);
      return true;
    } catch {
      return false;
    }
  };
  const filesLeft = detached ? !(await removed(detached.leftover)) : false;
  const earlier = await leftoverNames(ops, profilesDir, (name, profile) => {
    const path = join(profilesDir, name);
    return path !== detached?.leftover && !options.busy?.has(path) && !isProfile(profile);
  });
  for (const name of earlier) {
    if (signal?.aborted) break;
    await removed(join(profilesDir, name));
  }
  return { filesLeft };
}
