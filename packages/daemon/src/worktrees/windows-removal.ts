import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rename as renameAsync, rm as rmAsync } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { ApiError } from '../http/errors.js';

/** How Windows reports a directory that another process holds a handle inside. */
const IN_USE = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Waits between attempts to rename the probe back: about ten seconds in all,
 * far longer than an indexer or scanner glancing at a new directory name.
 */
const RESTORE_DELAYS_MS = [
  10, 20, 40, 80, 160, 320, 500, 750, 1000, 1000, 1000, 1000, 1000, 1000, 2000,
];

/** Filesystem operations, injectable for tests only. */
export interface RemovalOps {
  rename(from: string, to: string): Promise<void>;
  exists(path: string): boolean;
  sleep(ms: number): Promise<void>;
  rm(
    path: string,
    options: { recursive: true; force: true; maxRetries: number; retryDelay: number },
  ): Promise<void>;
}

const defaultOps: RemovalOps = {
  rename: renameAsync,
  exists: existsSync,
  sleep: (ms) => delay(ms),
  rm: rmAsync,
};

/**
 * 409 `worktree_busy` for a worktree another programme holds open on Windows.
 * `details.cause: 'open_handle'` tells it apart from the running-session
 * refusal, which carries no details (application 28.59).
 */
export function worktreeBusy(path: string): ApiError {
  return ApiError.conflict(
    'worktree_busy',
    `files in ${path} are open in another program (a terminal, agent, editor or dev server); ` +
      'close them and try again',
    { cause: 'open_handle' },
  );
}

/**
 * A worktree left under its probe name because renaming it back kept failing.
 * Its message names both paths and is logged, so the user can rename it back.
 */
export class WorktreeStrandedError extends Error {
  constructor(
    readonly worktreePath: string,
    readonly probePath: string,
    cause: unknown,
  ) {
    super(
      `worktree ${worktreePath} is left at ${probePath}: renaming it back failed ` +
        `(${(cause as Error)?.message ?? String(cause)}); rename it back by hand`,
    );
    this.name = 'WorktreeStrandedError';
  }
}

/** A sibling name nothing else uses, so a stale probe is never mistaken for a held tree. */
function probeName(dir: string, exists: RemovalOps['exists']): string {
  for (;;) {
    const probe = `${dir}.puddle-removal-${randomBytes(6).toString('hex')}`;
    if (!exists(probe)) return probe;
  }
}

/**
 * Throws 409 `worktree_busy` while any process holds a handle inside `dir`.
 *
 * Windows cannot delete a directory that something has open: a terminal or
 * agent whose working directory is inside it, an open file, a watcher. `git
 * worktree remove` would then fail part-way, after deleting its own admin
 * directory, and leave a half-deleted orphan behind. Renaming a directory
 * fails for exactly those handles, so a rename to a sibling and straight back
 * proves the tree can go before anything is deleted (verified on Windows 11:
 * an open file, an `fs.watch` and a child's cwd each make it fail with EPERM).
 * Should renaming it back keep failing, the error names the probe path and is
 * logged rather than leaving the tree under a name nothing tracks silently.
 */
export async function assertNotHeldOpen(dir: string, ops: Partial<RemovalOps> = {}): Promise<void> {
  const { rename, exists, sleep } = { ...defaultOps, ...ops };
  const probe = probeName(dir, exists);
  try {
    await rename(dir, probe);
  } catch (error) {
    if (IN_USE.has((error as NodeJS.ErrnoException).code ?? '')) throw worktreeBusy(dir);
    throw error;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(probe, dir);
      return;
    } catch (error) {
      const wait = IN_USE.has((error as NodeJS.ErrnoException).code ?? '')
        ? RESTORE_DELAYS_MS[attempt]
        : undefined;
      if (wait === undefined) {
        const stranded = new WorktreeStrandedError(dir, probe, error);
        console.error(stranded.message);
        throw stranded;
      }
      await sleep(wait);
    }
  }
}

/**
 * Deletes a worktree tree git has already unregistered, off the event loop
 * (a tree may hold tens of thousands of files). 409 `worktree_busy` when a
 * handle still keeps part of it after the retries.
 */
export async function removeLeftoverTree(
  dir: string,
  ops: Partial<RemovalOps> = {},
): Promise<void> {
  const { rm } = { ...defaultOps, ...ops };
  try {
    // Linear backoff: about 1.5 s in all before the tree is reported busy.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    throw worktreeBusy(dir);
  }
}
