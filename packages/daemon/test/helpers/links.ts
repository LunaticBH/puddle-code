import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Links for test fixtures that must hold on any Windows machine, with or
 * without Developer Mode. A symbolic link on Windows needs that mode or an
 * administrator, so a gated test never relies on one (the daemon's Windows
 * gate list means "known to pass on Windows").
 */

type Link = (target: string, path: string, type: 'junction' | 'dir' | 'file') => void;

/**
 * A directory link: a junction on win32, which needs no extra rights and is
 * what Puddle itself makes there, and a directory symlink elsewhere. Node's
 * lstat reports both as a symbolic link. The target must be absolute.
 */
export function linkDirectory(
  target: string,
  path: string,
  options: { platform?: NodeJS.Platform; link?: Link } = {},
): void {
  const platform = options.platform ?? process.platform;
  const link = options.link ?? symlinkSync;
  link(target, path, platform === 'win32' ? 'junction' : 'dir');
}

/**
 * Whether this system lets the test make a file symlink. Always true off
 * Windows. On win32 it makes one in a fresh probe folder, which it removes:
 * EPERM means Developer Mode is off and the user is not an administrator.
 * Any other failure throws, so a broken machine is never read as a skip.
 */
export function fileLinksAvailable(
  options: {
    platform?: NodeJS.Platform;
    tryLink?: (target: string, path: string) => void;
    tempRoot?: string;
  } = {},
): boolean {
  if ((options.platform ?? process.platform) !== 'win32') return true;
  const tryLink = options.tryLink ?? ((target, path) => symlinkSync(target, path, 'file'));
  const probe = mkdtempSync(join(options.tempRoot ?? tmpdir(), 'puddle-link-probe-'));
  try {
    writeFileSync(join(probe, 'target'), '');
    tryLink(join(probe, 'target'), join(probe, 'link'));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw error;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}
