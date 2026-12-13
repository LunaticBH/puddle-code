import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { PuddlePaths } from '../../paths.js';
import { ForeignPathError, assertNotSymlink, assertPuddleOwnedConfigDir } from './owned-dir.js';

/** One plain path segment: no separator, no dot-only name. */
const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

/**
 * The folder a login terminal runs in (K22): `name` inside the account's
 * config dir, which must be Puddle's. Created empty, mode 0700 on POSIX, and
 * tightened again when it exists. A symlink, a file or anything else in its
 * place is refused, never followed or replaced, and there is no fallback to
 * another folder. Returns its path under the dir's real path.
 */
export function prepareLoginFolder(
  paths: Pick<PuddlePaths, 'profilesDir'>,
  configDir: string,
  name: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!SEGMENT.test(name)) throw new ForeignPathError(name, 'not a plain folder name');
  const root = assertPuddleOwnedConfigDir(paths, configDir);
  const dir = join(root, name);
  assertNotSymlink(dir);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
      throw new ForeignPathError(dir, 'cannot be created');
  }
  const info = lstatSync(dir);
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new ForeignPathError(dir, 'is not a folder Puddle made');
  // An existing folder keeps its mode through mkdir: set it, on POSIX only.
  if (platform !== 'win32' && (info.mode & 0o077) !== 0) chmodSync(dir, 0o700);
  return dir;
}
