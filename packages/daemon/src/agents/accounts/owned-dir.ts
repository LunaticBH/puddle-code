import { lstatSync, realpathSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import type { PuddlePaths } from '../../paths.js';

/**
 * Puddle never touches a config directory it did not create (SPEC §2). Account
 * rows carry their `config_dir`, so a corrupted or hand-edited row could aim a
 * writer at `~/.claude` or anywhere else. Every new account writer passes its
 * directory through `assertPuddleOwnedConfigDir` first, and refuses to write
 * through an existing symlink inside it with `assertNotSymlink`. A planted link
 * is reported, never followed.
 *
 * This extends the resolved-path check of `removeDirWithin` to real paths, so a
 * symlinked parent cannot smuggle a foreign directory under the profiles tree.
 */
export class ForeignPathError extends Error {
  readonly code = 'foreign_path';
  constructor(
    readonly path: string,
    reason: string,
  ) {
    super(`refusing ${path}: ${reason}`);
    this.name = 'ForeignPathError';
  }
}

/**
 * Whether `target` is a strict descendant of `root`. Both should already be
 * real paths. On win32 the comparison ignores case and the `\\?\` long-path
 * prefix, since the same directory can be spelt either way.
 */
export function isPathWithin(
  root: string,
  target: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'win32') {
    const norm = (value: string) => win32.resolve(stripLongPathPrefix(value)).toLowerCase();
    return descends(win32, norm(root), norm(target));
  }
  return descends(posix, posix.resolve(root), posix.resolve(target));
}

/** Drops the win32 `\\?\` long-path prefix, which spells the same path another way. */
export function stripLongPathPrefix(value: string): string {
  if (value.startsWith('\\\\?\\UNC\\')) return `\\\\${value.slice(8)}`;
  if (value.startsWith('\\\\?\\')) return value.slice(4);
  return value;
}

function descends(path: typeof posix, root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * Requires `dir` to be a real directory (not itself a symlink) whose real path
 * lies strictly under the real profiles directory. Returns that real path.
 */
export function assertPuddleOwnedConfigDir(
  paths: Pick<PuddlePaths, 'profilesDir'>,
  dir: string,
): string {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch {
    throw new ForeignPathError(dir, 'not found');
  }
  if (stat.isSymbolicLink()) throw new ForeignPathError(dir, 'is a symlink');
  if (!stat.isDirectory()) throw new ForeignPathError(dir, 'not a directory');
  let real: string;
  let root: string;
  try {
    real = realpathSync(dir);
    root = realpathSync(paths.profilesDir);
  } catch {
    throw new ForeignPathError(dir, 'cannot be resolved');
  }
  if (!isPathWithin(root, real)) {
    throw new ForeignPathError(dir, 'outside the Puddle profiles directory');
  }
  return real;
}

/** Refuses an existing symlink at `path`. A missing entry or a real file passes. */
export function assertNotSymlink(path: string): void {
  let isLink: boolean;
  try {
    isLink = lstatSync(path).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new ForeignPathError(path, 'cannot be inspected');
  }
  if (isLink) throw new ForeignPathError(path, 'is a symlink Puddle did not create');
}
