import { closeSync, constants, fstatSync, lstatSync, openSync, type BigIntStats } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { digest, initialisePrivateHome, privateDirectory, privatePath } from '@puddle/shared/node';

export class HostClaimBusy extends Error {
  constructor() {
    super('Another live process owns this host claim');
    this.name = 'HostClaimBusy';
  }
}

/**
 * SQLite's OS file lock gives us process-lifetime exclusion on macOS and Linux
 * without pidfiles, heartbeat expiry or another native dependency. These empty
 * databases contain no application state and are never unlinked: replacing a
 * locked inode would let two owners hold different locks for the same claim.
 *
 * `testing.beforeOpen` (tests only) runs between the Windows observation of
 * the claim file and SQLite's open of it by path, where a swap is refused.
 */
export function acquireHostClaim(
  home: string,
  scope: string,
  testing: { beforeOpen?: (file: string) => void } = {},
): { release(): void } {
  initialisePrivateHome(home);
  // Preserve the historical namespace: already-running owners use these inodes.
  const directory = join(home, 'runtime-claims');
  privateDirectory(directory);
  const file = join(directory, `${digest(scope)}.sqlite`);
  try {
    closeSync(
      openSync(
        file,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  privatePath(file);
  // Windows: no O_NOFOLLOW, and SQLite opens by path. Observe the file
  // itself first and require the same file after the lock is held.
  const observed = process.platform === 'win32' ? windowsClaimFile(file) : null;
  testing.beforeOpen?.(file);
  const db = new Database(file, { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if ((error as { code?: string }).code === 'SQLITE_BUSY') throw new HostClaimBusy();
    throw error;
  }
  if (observed) {
    try {
      requireSameWindowsFile(file, observed);
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } finally {
        db.close();
      }
      throw error;
    }
  }
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      try {
        db.exec('ROLLBACK');
      } finally {
        db.close();
      }
    },
  };
}

/**
 * A Windows claim file as observed before SQLite opens it by path (stage 2
 * plan, S2-7): Node's lstat reports symbolic links and junctions as links,
 * which are refused, as privatePath refuses them; anything else that is not
 * a regular file is refused too.
 */
export function windowsClaimFile(file: string): BigIntStats {
  const observed = lstatSync(file, { bigint: true });
  if (observed.isSymbolicLink() || !observed.isFile())
    throw new Error('Puddle host claims must be regular files, never links or junctions');
  return observed;
}

/**
 * Windows: the path may be replaced by a reparse point between an lstat and
 * an open by path, and an open follows it. After opening, the file the path
 * names must still be the one observed (its volume serial and its exact
 * 64-bit file id, read with bigint stats), and a regular file.
 */
export function requireSameWindowsFile(file: string, observed: BigIntStats): void {
  const fd = openSync(file, constants.O_RDONLY);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== observed.dev || opened.ino !== observed.ino)
      throw new Error('Puddle host claim file changed while it was opened');
  } finally {
    closeSync(fd);
  }
}
