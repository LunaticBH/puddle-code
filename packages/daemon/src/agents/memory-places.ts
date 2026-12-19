import * as fsp from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { isPathWithin } from './accounts/owned-dir.js';

/**
 * The guard every project memory place passes (memory and history M18a),
 * shared by the core and every adapter's `memoryPlaces` hook. Stricter than
 * `assertPuddleOwnedConfigDir`: every level below the profiles folder must be
 * a real folder, not only the last, and every call is asynchronous.
 *
 * The profiles folder itself, and the folders above it, may be reached
 * through a link (a home moved to another disk, macOS `/var`): the walk starts
 * below it, and both sides are resolved before they are compared. Node reports
 * a Windows junction as a symbolic link to `lstat`, so a junction is refused
 * like a link. The guard creates nothing.
 */

export type MemoryGuardFs = Pick<typeof fsp, 'lstat' | 'realpath'>;

export type MemoryFolderCheck =
  { state: 'ok'; real: string } | { state: 'missing' } | { state: 'refused' };

const MISSING = { state: 'missing' } as const;
const REFUSED = { state: 'refused' } as const;

export async function realMemoryFolder(
  profilesDir: string,
  dir: string,
  platform: NodeJS.Platform = process.platform,
  fs: MemoryGuardFs = fsp,
): Promise<MemoryFolderCheck> {
  const path = platform === 'win32' ? win32 : posix;
  const rel = path.relative(profilesDir, dir);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return REFUSED;
  let current = profilesDir;
  for (const segment of rel.split(path.sep)) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return MISSING;
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return REFUSED;
  }
  let root: string;
  let real: string;
  try {
    root = await fs.realpath(profilesDir);
    real = await fs.realpath(dir);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return MISSING;
    throw error;
  }
  return isPathWithin(root, real, platform) ? { state: 'ok', real } : REFUSED;
}

/**
 * Logs a folder Puddle could not look in (`EPERM`, `EACCES`, a delete-pending
 * folder on Windows), once per error code per request, by its code only: a
 * file system error message holds its path. The caller counts that folder as
 * refused, never as absent.
 */
export function unreadableLog(): (error: unknown) => void {
  const logged = new Set<string>();
  return (error) => {
    const code = codeOf(error) || (error instanceof Error ? error.name : typeof error);
    if (logged.has(code)) return;
    logged.add(code);
    console.warn(`project memory: folder not checked (${code})`);
  };
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}
